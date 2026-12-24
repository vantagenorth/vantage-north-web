// Run: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.SUPABASE_URL = 'https://db.example';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-secret';
process.env.ZIINA_API_KEY = 'test';

const AGENT_ID = '11111111-1111-1111-1111-111111111111';
const calls = [];
global.fetch = async (url, opts = {}) => {
  const u = String(url);
  calls.push({ url: u, body: opts.body ? JSON.parse(opts.body) : null });
  let data = [];
  if (/discounts\?code=ilike\.NEIL/.test(u)) data = [{ id: 1, code: 'NEIL', type: 'partner', agent_id: AGENT_ID, active: true }];
  else if (/\/agents\?id=eq/.test(u)) data = [{ name: 'Neil Agent', agency_name: 'Agency' }];
  else if (/ziina/.test(u)) data = { id: 'pi_1', redirect_url: 'https://pay.example' };
  return { ok: true, status: 200, json: async () => data, text: async () => JSON.stringify(data), headers: new Map() };
};

require.cache[require.resolve('../api/_lib/availability')] = { exports: { isSlotOpen: async () => ({ ok: true, open: true }) } };
require.cache[require.resolve('../api/_lib/email-domain')] = { exports: { domainAcceptsEmail: async () => true } };   // no real DNS
const handler = require('../api/checkout');

const call = async (req) => {
  calls.length = 0;
  const res = { headers: {}, setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await handler(req, res);
  return res;
};
const book = (extra) => call({
  method: 'POST', headers: { host: 'example.com' },
  body: {
    propertyType: 'Apartment', bedrooms: 1, bathrooms: 2, packageType: 'initial', scheduledStart: '2030-01-10T06:00:00.000Z',
    fullName: 'Sam Client', email: 'client@gmail.com', phone: '+971 50 111 2222', projectName: 'P', areaCommunity: 'A',
    unitNumber: '1', accessInstructions: 'Concierge', termsAccepted: true, ...extra,
  },
});
const hold = () => calls.find((c) => /checkout_holds/.test(c.url) && c.body)?.body.payload;

test('an agent code links the agent and the client pays the full rate', async () => {
  const full = (await book({})).body.priceAed;
  for (const extra of [{ agentCode: 'neil' }, { discountCode: 'NEIL' }]) {
    const res = await book(extra);
    assert.equal(res.code, 200);
    assert.equal(res.body.priceAed, full);
    assert.equal(res.body.discountAed, 0);
    assert.equal(hold().agentId, AGENT_ID);
    assert.equal(hold().agentName, 'Neil Agent');
  }
});

test('an unknown agent code never blocks payment and is kept on the booking', async () => {
  const res = await book({ agentCode: 'OLDCODE' });
  assert.equal(res.code, 200);
  assert.equal(hold().agentCode, 'OLDCODE');
  assert.equal(hold().agentId, null);
});

test('the browser cannot attach an agent by id', async () => {
  await book({ agentId: AGENT_ID, agentName: 'Someone' });
  assert.equal(hold().agentId, null);
});

test('checking an agent code gives no price or agent details away', async () => {
  const res = await call({ method: 'GET', query: { discount: 'NEIL' } });
  assert.deepEqual(res.body, { valid: true, code: 'NEIL', type: 'agent' });
});

test('a wrong name, email or phone is refused before anything is held or charged', async () => {
  const post = async (over) => {
    const out = {};
    const res = { setHeader() {}, status(c) { out.code = c; return this; }, json(b) { out.body = b; return this; } };
    await handler({ method: 'POST', query: {}, headers: {}, body: { termsAccepted: true, fullName: 'Sam Client', email: 'client@gmail.com', phone: '0501112222', projectName: 'P', areaCommunity: 'A', unitNumber: '1', accessInstructions: 'Key', scheduledStart: '2027-01-05T06:00:00Z', ...over } }, res);
    return out;
  };
  for (const [field, value] of [['fullName', 'Sam'], ['email', 'client@gmail'], ['email', 'test@gmail.com'], ['phone', '0500000000']]) {
    const { code, body } = await post({ [field]: value });
    assert.equal(code, 400, value);
    assert.equal(body.field, field);
    assert.equal(body.checkoutUrl, undefined);
  }
});
