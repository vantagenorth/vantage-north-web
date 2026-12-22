// Run: node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.SUPABASE_URL = 'https://db.example';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-secret';
process.env.ZIINA_API_KEY = 'test';

let bookings; // One answer per lookup; the last one repeats.
let completed;
let ziinaCalls;
global.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  const reply = (data) => ({ ok: true, status: 200, json: async () => data, text: async () => JSON.stringify(data) });
  if (u.hostname === 'api-v2.ziina.com') { ziinaCalls += 1; return reply({ status: 'requires_payment_instrument' }); }
  if (u.pathname.endsWith('/bookings')) {
    const row = bookings.length > 1 ? bookings.shift() : bookings[0];
    return reply(row ? [row] : []);
  }
  if (u.pathname.endsWith('/payment_events') && (opts.method || 'GET') === 'GET') {
    if (completed === 'error') throw new Error('down');
    return reply(completed ? [{ id: 1 }] : []);
  }
  return reply([]);
};
const handler = require('../api/confirm-booking');
const { signBookingToken } = require('../api/_lib/supabase');

const REF = 'VN-AAAA-1111';
const row = (status) => ({ booking_reference: REF, status, scheduled_start: '2030-01-01T06:00:00Z', payments: [], clients: {} });
async function open(rows, done) {
  bookings = rows;
  completed = done;
  ziinaCalls = 0;
  const res = { setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await handler({ method: 'POST', body: { bookingReference: REF, paymentIntentId: 'pi_1', token: signBookingToken({ bookingReference: REF }) } }, res);
  return res;
}

test('reopening the page of a deleted or cancelled booking does not book it again', async () => {
  for (const rows of [[null], [row('cancelled')]]) {
    const res = await open(rows, true);
    assert.equal(res.code, 410);
    assert.equal(ziinaCalls, 0);
  }
});

test('a booking the webhook saved between the two lookups is shown as confirmed', async () => {
  const res = await open([null, row('confirmed')], true);
  assert.equal(res.code, 200);
  assert.equal(res.body.alreadyConfirmed, true);
});

test('a first visit still goes on to check the payment, even if the log is down', async () => {
  for (const done of [false, 'error']) {
    const res = await open([null], done);
    assert.equal(res.code, 402);
    assert.equal(ziinaCalls, 1);
  }
});
