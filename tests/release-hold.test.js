// Run: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.SUPABASE_URL = 'https://db.example';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-secret';
process.env.ZIINA_API_KEY = 'test';

let hold;
let ziinaStatus;
let patches;
global.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  const reply = (data, ok = true) => ({
    ok, status: ok ? 200 : 500,
    json: async () => data, text: async () => JSON.stringify(data),
  });
  if (u.hostname === 'api-v2.ziina.com') return reply({ status: ziinaStatus }, ziinaStatus !== null);
  if (u.pathname.endsWith('/checkout_holds')) {
    if (opts.method === 'PATCH') {
      patches.push({ query: u.search, body: JSON.parse(opts.body) });
      return reply([hold]);
    }
    return reply([hold]);
  }
  return reply([]); // payment_events
};

const handler = require('../api/checkout');
const { signBookingToken } = require('../api/_lib/supabase');

const REF = 'VN-AAAA-1111';
async function release({ status = 'requires_payment_instrument', holdStatus = 'pending', token = signBookingToken({ bookingReference: REF }) } = {}) {
  ziinaStatus = status;
  patches = [];
  hold = {
    booking_reference: REF, ziina_payment_intent_id: 'pi_1', status: holdStatus,
    expires_at: new Date(Date.now() + 600000).toISOString(),
  };
  const res = { setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await handler({ method: 'POST', query: { release: '1' }, body: { bookingReference: REF, token } }, res);
  return res;
}

test('an unpaid checkout gives its time back, and the hold can still be claimed', async () => {
  for (const status of ['requires_payment_instrument', 'requires_user_action', 'failed', 'canceled']) {
    const res = await release({ status });
    assert.equal(res.body.released, true, status);
    assert.equal(patches.length, 1);
    assert.match(patches[0].query, /status=eq\.pending/);
    assert.deepEqual(Object.keys(patches[0].body), ['expires_at']);
    assert.ok(new Date(patches[0].body.expires_at).getTime() <= Date.now());
  }
});

test('the time stays held while money may be on its way or Ziina cannot say', async () => {
  for (const status of ['pending', 'completed', null]) {
    const res = await release({ status });
    assert.equal(res.body.released, false, String(status));
    assert.equal(res.body.paid, status === 'completed');
    assert.equal(patches.length, 0);
  }
});

test('a hold the webhook already marked failed reports nothing paid', async () => {
  const res = await release({ status: 'failed', holdStatus: 'expired' });
  assert.deepEqual(res.body, { released: true, paid: false });
  assert.equal(patches.length, 0);
});

test('a hold already being confirmed is left alone', async () => {
  const res = await release({ holdStatus: 'processing' });
  assert.equal(res.body.released, false);
  assert.equal(patches.length, 0);
});

test('only the browser that started the checkout can release it', async () => {
  for (const token of ['nonsense', signBookingToken({ bookingReference: 'VN-OTHER-2222' })]) {
    const res = await release({ token });
    assert.equal(res.code, 403);
    assert.equal(patches.length, 0);
  }
});

test('a declined card keeps its hold for the retry; a cancelled payment drops it', async () => {
  const webhook = require('../api/ziina-webhook');
  for (const [status, expected] of [['failed', 0], ['canceled', 1]]) {
    ziinaStatus = status;
    patches = [];
    hold = { booking_reference: REF, ziina_payment_intent_id: 'pi_1', status: 'pending' };
    const res = { status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
    await webhook({ method: 'POST', headers: {}, body: { data: { id: 'pi_1' } } }, res);
    assert.equal(res.code, 200);
    assert.equal(patches.length, expected, status);
  }
});
