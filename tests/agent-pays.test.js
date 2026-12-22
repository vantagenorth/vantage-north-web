// Run: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.RESEND_API_KEY = 'test';
delete process.env.SUPABASE_URL;
delete process.env.NEXT_PUBLIC_SUPABASE_URL;
delete process.env.ADMIN_NOTIFICATION_EMAIL;
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-secret';

const sent = [];
global.fetch = async (url, opts) => {
  assert.match(String(url), /api\.resend\.com/);
  sent.push(JSON.parse(opts.body));
  return { ok: true, json: async () => ({ id: 'x' }) };
};

const { finalizeBooking } = require('../api/_lib/confirm-core');
const { publicBookingView, cancelEmailHtml, payerNoticeHtml } = require('../api/_lib/manage');

const tokenData = {
  bookingReference: 'VN-AAAA-1111', fullName: 'Sam Client', email: 'client@example.com',
  propertyType: 'Apartment', bedroomTier: '1 bed', priceAed: 700, amountFils: 70000,
  pricingBreakdown: { baseRateAed: 700 }, scheduledStart: '2030-01-10T06:00:00.000Z',
  scheduledEnd: '2030-01-10T08:00:00.000Z', projectName: 'P', areaCommunity: 'A', unitNumber: '1',
  agentName: 'Alex Agent', agentEmail: 'agent@example.com',
};
const run = async (paidBy) => {
  sent.length = 0;
  await finalizeBooking({ bookingReference: tokenData.bookingReference, paymentIntentId: 'pi_1', tokenData: { ...tokenData, paidBy } });
  return sent.map((m) => ({ to: m.to[0], subject: m.subject, html: m.html }));
};

test('the client gets the receipt by default', async () => {
  const mail = await run(undefined);
  assert.equal(mail.length, 1);
  assert.equal(mail[0].to, 'client@example.com');
  assert.match(mail[0].html, /Total Paid/);
});

test('paying=agent sends the receipt to the agent and no amounts to the client', async () => {
  const mail = await run('agent');
  assert.deepEqual(mail.map((m) => m.to), ['client@example.com', 'agent@example.com']);
  assert.doesNotMatch(mail[0].html + mail[0].subject, /AED|Receipt|Payment ID/);
  assert.match(mail[0].html, /Reschedule/);
  assert.match(mail[1].html, /700 AED/);
  assert.doesNotMatch(mail[1].html, /Reschedule|\/cancel\//);
});

test('after an agent pays, the client sees no amounts when managing or cancelling', () => {
  const booking = {
    booking_reference: 'VN-AAAA-1111', status: 'confirmed', scheduled_start: '2030-01-10T06:00:00.000Z',
    clients: { name: 'Sam Client', email: 'client@example.com' },
    payments: [{ status: 'paid', amount_aed: 700, pricing_breakdown: { paidBy: 'agent', payerName: 'Alex', payerEmail: 'agent@example.com' } }],
  };
  const view = publicBookingView(booking);
  assert.equal(view.amountPaidAed, null);
  assert.equal(view.refundAmountAed, null);
  assert.doesNotMatch(cancelEmailHtml({ booking, refundAmountAed: 700, refundStatus: 'refunded' }), /AED|refund of/i);
  assert.match(payerNoticeHtml({ booking, payer: { name: 'Alex' }, cancelled: true, refundAmountAed: 700 }), /700 AED/);
});
