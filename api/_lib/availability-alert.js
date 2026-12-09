// Emails Andy the moment the booking page cannot show open times, so he hears about it
// before clients do. Called from fetchSlots (availability.js) on every failure.
//
// At most one email an hour: the last one sent is recorded in payment_events
// (event calendar.alert_sent) and also remembered in memory, in case Supabase itself
// is what is down. Never throws: a failed alert must not change what the client sees.
//
// Recipient: CALENDAR_ALERT_EMAIL, else PAYMENT_ALERT_EMAIL, else ADMIN_NOTIFICATION_EMAIL.
const { logPaymentEvent, errorMessageOf } = require('./payment-log');
const { listPaymentEvents } = require('./supabase');

const ALERT_EVENT = 'calendar.alert_sent';
const QUIET_MS = 60 * 60 * 1000;

let lastSentAt = 0; // this instance only; payment_events covers the others

function recipient() {
  return process.env.CALENDAR_ALERT_EMAIL || process.env.PAYMENT_ALERT_EMAIL || process.env.ADMIN_NOTIFICATION_EMAIL || '';
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

async function sentRecently(nowMs) {
  if (nowMs - lastSentAt < QUIET_MS) return true;
  try {
    const since = new Date(nowMs - QUIET_MS).toISOString();
    const rows = await listPaymentEvents(
      new URLSearchParams({ select: 'created_at', event: `eq.${ALERT_EVENT}`, created_at: `gte.${since}`, limit: '1' }).toString()
    );
    return Array.isArray(rows) && rows.length > 0;
  } catch {
    // Supabase unreachable: rely on the in-memory guard only.
    return false;
  }
}

function fixFor(reason) {
  if (/google calendar/i.test(reason)) {
    return 'Open <a href="https://vantagenorth.ae/google-calendar/connect">vantagenorth.ae/google-calendar/connect</a> and sign in with your Vantage North Google account. That usually fixes it straight away.';
  }
  if (/supabase/i.test(reason)) {
    return 'The booking database (Supabase) did not answer. Check the Supabase dashboard for an outage or a paused project.';
  }
  return 'Check the Vercel logs for /api/slots.';
}

async function alertAvailabilityDown({ reason, nowMs = Date.now() }) {
  try {
    const to = recipient();
    if (!to) return { sent: false, reason: 'no recipient configured' };
    if (await sentRecently(nowMs)) return { sent: false, reason: 'already alerted this hour' };
    lastSentAt = nowMs;

    // Required lazily: confirm-core pulls in a lot that slot lookups do not otherwise need.
    const { sendResendEmail } = require('./confirm-core');
    const text = String(reason || 'unknown error');
    const result = await sendResendEmail({
      to,
      subject: '[URGENT] Booking page cannot show open times',
      html: `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.6;color:#2B2B2B;">
<p><strong>Clients cannot book right now.</strong> The booking page shows "Could not load availability".</p>
<p>Error: ${escapeHtml(text)}</p>
<p>Fix: ${fixFor(text)}</p>
<p style="color:#646464;">You get at most one of these emails an hour while the problem lasts.</p>
</div>`,
    });
    await logPaymentEvent({
      source: 'calendar',
      event: result.sent ? ALERT_EVENT : 'calendar.alert_failed',
      level: 'error',
      message: result.sent ? text : result.reason,
      details: result.sent ? { resend_id: result.id } : null,
    });
    return result;
  } catch (err) {
    console.error(`availability alert failed: ${errorMessageOf(err)}`);
    return { sent: false, reason: errorMessageOf(err) };
  }
}

module.exports = { alertAvailabilityDown, ALERT_EVENT, QUIET_MS };
