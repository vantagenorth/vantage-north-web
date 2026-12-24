// Run: node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.SUPABASE_URL = 'https://db.example';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-secret';
process.env.ZIINA_API_KEY = 'test';

const calls = [];
let existingUnit = null;
let failParking = false;
global.fetch = async (url, opts = {}) => {
  const u = String(url);
  const body = opts.body ? JSON.parse(opts.body) : null;
  const method = opts.method || 'GET';
  calls.push({ url: u, method, body });
  const reply = (data, ok = true) => ({ ok, status: ok ? 200 : 400, json: async () => data, text: async () => JSON.stringify(data), headers: new Map() });
  if (/ziina/.test(u)) return reply({ id: 'pi_1', redirect_url: 'https://pay.example' });
  if (/\/units\?id=/.test(u) && failParking && body.parking) return reply({ message: 'down' }, false);
  if (/\/units\?unit_no=/.test(u)) return reply(existingUnit ? [existingUnit] : []);
  if (method === 'POST') return reply([{ id: 'new-1', ...body }]);
  if (method === 'PATCH') return reply([{ id: 'new-1', ...body }]);   // also grants the lock on the checkout hold
  return reply([]);
};
require.cache[require.resolve('../api/_lib/availability')] = { exports: { isSlotOpen: async () => ({ ok: true, open: true }) } };
require.cache[require.resolve('../api/_lib/google-calendar')] = { exports: { createBookingEvent: async (e) => { calls.push({ calendar: e }); return 'g1'; } } };
require.cache[require.resolve('../api/_lib/email-domain')] = { exports: { domainAcceptsEmail: async () => true } };   // no real DNS
const checkout = require('../api/checkout');
const { finalizeBooking } = require('../api/_lib/confirm-core');

// Checkout, then what happens once it is paid. Returns the merged writes to the units row.
async function book(extra) {
  calls.length = 0;
  const res = { setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await checkout({
    method: 'POST', query: {}, headers: { host: 'x' },
    body: {
      propertyType: 'Villa', bedrooms: 5, bathrooms: 4, packageType: 'initial', recheck: false,
      scheduledStart: '2027-01-05T06:00:00Z', fullName: 'Sam Client', email: 'client@gmail.com', phone: '+971 50 111 2222',
      projectName: 'P', areaCommunity: 'A', unitNumber: '24', accessInstructions: 'Key', termsAccepted: true, ...extra,
    },
  }, res);
  if (res.code !== 200) return { res };
  const hold = calls.find((c) => /checkout_holds/.test(c.url) && c.method === 'POST').body.payload;
  calls.length = 0;
  const done = await finalizeBooking({ bookingReference: hold.bookingReference, paymentIntentId: 'pi_1', tokenData: hold, ziinaData: { status: 'completed' } });
  const unit = Object.assign({}, ...calls.filter((c) => c.url && /\/units/.test(c.url) && c.body).map((c) => c.body));
  return { res, done, unit, calendar: calls.find((c) => c.calendar)?.calendar };
}

const flat = { propertyType: 'Apartment', bedrooms: 1, bathrooms: 1, parkingNumber: ' P45 ' };

test('an apartment booking saves the parking number on the unit and calendar', async () => {
  existingUnit = null;
  const { unit, calendar } = await book(flat);
  assert.equal(unit.parking, 'P45');
  assert.match(calendar.details, /Parking: P45/);
});

test('villas have no parking number, and a blank one writes nothing', async () => {
  existingUnit = null;
  assert.equal('parking' in (await book({ parkingNumber: 'P45' })).unit, false);
  assert.equal('parking' in (await book({ ...flat, parkingNumber: '' })).unit, false);
});

test('a parking number the team recorded is kept', async () => {
  existingUnit = { id: 'u1', parking: 'B2-118' };
  assert.equal('parking' in (await book(flat)).unit, false);
});

test('a failed parking save never stops the booking', async () => {
  existingUnit = null;
  failParking = true;
  const { done } = await book(flat);
  failParking = false;
  assert.equal(done.confirmed, true);
});
