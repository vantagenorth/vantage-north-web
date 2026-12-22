// Run: node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.SUPABASE_URL = 'https://db.example';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-secret';
process.env.ZIINA_API_KEY = 'test';

let slotOpen;
const availability = require('../api/_lib/availability');
availability.isSlotOpen = async () => ({ ok: true, open: slotOpen });

let hold;
let patches;
let ziinaStatus;
global.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  const reply = (data) => ({ ok: true, status: 200, json: async () => data, text: async () => JSON.stringify(data) });
  if (u.hostname === 'api-v2.ziina.com') return reply({ status: ziinaStatus });
  if (opts.method === 'PATCH') patches.push({ query: u.search, body: JSON.parse(opts.body) });
  return reply(u.pathname.endsWith('/checkout_holds') ? [hold] : []);
};
const handler = require('../api/checkout');
const { signBookingToken } = require('../api/_lib/supabase');

const REF = 'VN-AAAA-1111';
const MIN = 60000;
async function keep({ status = 'pending', left = 1, age = 2, open = true, ziina = 'requires_payment_instrument', hosted = false, ref = REF } = {}) {
  slotOpen = open;
  ziinaStatus = ziina;
  patches = [];
  const now = Date.now();
  hold = {
    booking_reference: REF, ziina_payment_intent_id: 'pi_1', status,
    created_at: new Date(now - age * MIN).toISOString(), expires_at: new Date(now + left * MIN).toISOString(),
    scheduled_start: '2030-01-01T06:00:00Z', scheduled_end: '2030-01-01T08:00:00Z',
  };
  const res = { setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await handler({ method: 'POST', query: { hold: '1' }, body: { bookingReference: REF, token: signBookingToken({ bookingReference: ref }), hosted } }, res);
  res.minutes = patches[0] && (new Date(patches[0].body.expires_at) - now) / MIN;
  return res;
}

test('an open payment page keeps the time for 3 more minutes, Ziina\'s own page for 15', async () => {
  let res = await keep();
  assert.deepEqual(res.body, { held: true, taken: false });
  assert.ok(Math.abs(res.minutes - 3) < 0.1);
  res = await keep({ hosted: true });
  assert.ok(Math.abs(res.minutes - 15) < 0.1);
});

test('a page left open cannot hold a time for more than 30 minutes', async () => {
  assert.ok((await keep({ age: 29 })).minutes <= 1.01);
  const res = await keep({ age: 31 });
  assert.deepEqual(res.body, { held: false, taken: false });
  assert.equal(patches.length, 0);
});

test('a hold that ran out is taken back only while the time is free', async () => {
  for (const status of ['pending', 'abandoned']) {
    const res = await keep({ status, left: -1 });
    assert.equal(res.body.held, true);
    assert.equal(patches[0].body.status, 'pending');
  }
  const res = await keep({ left: -1, open: false });
  assert.deepEqual(res.body, { held: false, taken: true });
  assert.equal(patches.length, 0);
});

test('nobody is told to start again while their payment may be going through', async () => {
  for (const ziina of ['pending', 'completed', 'requires_user_action']) {
    assert.equal((await keep({ left: -1, open: false, ziina })).body.taken, false, ziina);
  }
});

test('a booking being confirmed is left alone, and the token must match', async () => {
  assert.equal((await keep({ status: 'processing' })).body.held, true);
  assert.equal(patches.length, 0);
  assert.equal((await keep({ ref: 'VN-OTHER' })).code, 403);
  assert.equal(patches.length, 0);
});
