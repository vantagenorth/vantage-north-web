// Partner booking links: book.vantagenorth.ae/{booking_code}
//
//   GET  /api/partner?code=aly-haus
//     What the booking page shows: agency name and logo, the agent's first name, and which days
//     can be picked. Unknown, switched-off and suspended links all answer { active: false }.
//
//   POST /api/partner  { code, turnstileToken, projectId?, projectName, unitNumber, propertyType,
//                        bedrooms, bathrooms?, sqFt?, date, accessMethod, accessNotes?,
//                        clientName?, clientPhone?, clientEmail?, sendReportToClient?, recheck? }
//     Checks the Cloudflare Turnstile token, then saves the booking through the database function
//     create_partner_booking (service role only; it also rate-limits per IP and per link and checks
//     the day still has room). Then an all-day event goes on Andy's Google Calendar, the agent gets
//     "Inspection booked" and Andy gets "New partner job". No prices or times are ever returned.
//
// Vercel environment variables:
//   TURNSTILE_SECRET_KEY                      Cloudflare Turnstile secret (required in production)
//   TURNSTILE_SITE_KEY                        optional; defaults to the public site key below
//   PARTNER_IP_SALT                           optional; salts the IP hash used for rate limiting
//   APP_URL                                   optional; the internal app (default https://app.vantagenorth.ae)
const crypto = require('crypto');
const { supabaseFetch, isSupabaseConfigured } = require('./_lib/supabase');
const { sendResendEmail } = require('./_lib/confirm-core');
const { createAllDayEvent, isGoogleConfigured } = require('./_lib/google-calendar');
const { logPaymentEvent, errorMessageOf } = require('./_lib/payment-log');

const CODE_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const WHATSAPP = '+971 58 556 5311';

const ACCESS_LABELS = {
  agent_keys: 'Agent has the keys',
  developer_handover: 'Developer handover',
  owner_on_site: 'Owner on site',
  other: 'Other',
};

const ERROR_MESSAGES = {
  inactive: "This link isn't active. Please contact Vantage North.",
  rate_limited: 'Too many requests. Please wait a while and try again, or contact Vantage North.',
  day_full: 'That day has just filled up. Please pick another day.',
  duplicate: 'This unit is already booked for that day.',
  date: 'Please pick a day from the calendar.',
  unit: 'Please enter the unit number.',
  project: 'Please enter the project.',
  property_type: 'Please choose the property type.',
  bedrooms: 'Please enter the number of bedrooms.',
  bathrooms: 'Please check the number of bathrooms.',
  access: 'Please choose how we get access.',
  client_email: "Please enter your client's email to send them the report.",
  captcha: "We couldn't confirm you're not a robot. Please refresh the page and try again.",
};

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function cleanCode(raw) {
  const code = String(raw || '').trim().toLowerCase();
  return code.length >= 3 && code.length <= 40 && CODE_RE.test(code) ? code : null;
}

function clientIp(req) {
  const fwd = String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.headers?.['x-real-ip'] || req.socket?.remoteAddress || '';
}

function ipHash(ip) {
  if (!ip) return null;
  const salt = process.env.PARTNER_IP_SALT || 'vn-partner-ip';
  return crypto.createHash('sha256').update(`${salt}:${ip}`).digest('hex').slice(0, 32);
}

function formatDay(day) {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'UTC',
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }).format(new Date(`${day}T00:00:00Z`));
  } catch {
    return day;
  }
}

async function verifyTurnstile(token, ip) {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) {
    // Not set up yet: allowed only outside production, so a preview can be tried.
    return process.env.VERCEL_ENV !== 'production';
  }
  if (!token) return false;
  const body = new URLSearchParams({ secret, response: String(token) });
  if (ip) body.set('remoteip', ip);
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body });
    const json = await res.json();
    return Boolean(json.success);
  } catch {
    return false;
  }
}

async function rpc(name, args) {
  const res = await supabaseFetch(`rpc/${name}`, { method: 'POST', body: JSON.stringify(args) });
  return res.data;
}

function detailRows(rows) {
  return rows
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(
      ([k, v]) =>
        `<tr><td style="padding:6px 12px 6px 0; color:#646464; vertical-align:top; white-space:nowrap;">${escapeHtml(k)}</td><td style="padding:6px 0; color:#000000;">${escapeHtml(v)}</td></tr>`
    )
    .join('');
}

function emailShell(inner) {
  return `
  <div style="font-family:'Helvetica Neue', Arial, sans-serif; background:#FAFAFA; padding:32px 16px; color:#000000;">
    <div style="max-width:600px; margin:0 auto; background:#FFFFFF; border:1px solid #E5E5E5; border-radius:12px; padding:32px;">
      ${inner}
      <p style="font-size:11px; color:#888888; margin:24px 0 0;">
        Inspected by <strong>Vantage North</strong> · Al Marsad Property Observer L.L.C S.O.C · Dubai, UAE
      </p>
    </div>
  </div>`;
}

function agentEmailHtml(saved, input) {
  const agencyLogo = saved.agencyLogo
    ? `<img src="${escapeHtml(saved.agencyLogo)}" alt="${escapeHtml(saved.agencyName)}" style="height:36px; width:auto; display:block; margin-bottom:8px;">`
    : '';
  const title = saved.quoteRequested ? 'Quote request received' : 'Inspection booked';
  const lead = saved.quoteRequested
    ? "This property needs a custom quote. We'll be in touch shortly to confirm it before we book the day."
    : 'Your inspection is booked. No action needed. We will contact you before the visit if we need anything.';
  const property = [input.propertyType, input.bedrooms !== undefined && input.propertyType !== 'Studio' ? `${input.bedrooms} bed` : null]
    .filter(Boolean)
    .join(', ');
  return emailShell(`
      ${agencyLogo}
      <p style="font-size:12px; letter-spacing:0.08em; text-transform:uppercase; color:#646464; margin:0 0 8px;">${escapeHtml(saved.agencyName || '')} · Inspected by Vantage North</p>
      <h1 style="font-size:22px; margin:0 0 12px; font-weight:600;">${title}</h1>
      <p style="font-size:15px; line-height:1.6; color:#2B2B2B; margin:0 0 20px;">${lead}</p>
      <div style="background:#FAFAFA; border:1px solid #E5E5E5; border-radius:8px; padding:16px 20px; margin-bottom:20px;">
        <table style="width:100%; border-collapse:collapse; font-size:14px;">
          ${detailRows([
            ['Reference', saved.reference],
            ['Property', `${saved.unitNumber}, ${saved.projectName}`],
            ['Type', property],
            [saved.quoteRequested ? 'Preferred day' : 'Day', formatDay(saved.day)],
            ['Access', ACCESS_LABELS[input.accessMethod] || input.accessMethod],
            ['Access notes', input.accessNotes || null],
            ['Re-check', input.recheck ? 'Yes, arranged after the developer fixes' : null],
            ['Client', input.clientName || null],
            ['Report also sent to client', input.sendReportToClient ? input.clientEmail : null],
          ])}
        </table>
      </div>
      <p style="font-size:13px; color:#646464; margin:0;">Questions? Reply to this email or WhatsApp ${WHATSAPP}.</p>`);
}

function andyEmailHtml(saved, input, appUrl, calendarNote) {
  const price = saved.quoteRequested
    ? 'Quote needed'
    : `${Number(saved.priceAed).toLocaleString()} AED${saved.recheckAed ? ` (+ re-check ${Number(saved.recheckAed).toLocaleString()} AED when scheduled)` : ''}`;
  return emailShell(`
      <h1 style="font-size:22px; margin:0 0 12px; font-weight:600;">${saved.quoteRequested ? 'Partner quote request' : 'New partner job'}</h1>
      <table style="width:100%; border-collapse:collapse; font-size:14px; margin-bottom:20px;">
        ${detailRows([
          ['Reference', saved.reference],
          ['Agency', saved.agencyName],
          ['Agent', [saved.agent?.name, saved.agent?.phone, saved.agent?.email].filter(Boolean).join(' · ')],
          ['Property', `${saved.unitNumber}, ${saved.projectName}`],
          ['Type', [input.propertyType, `${input.bedrooms} bed`, input.bathrooms ? `${input.bathrooms} bath` : null, input.sqFt ? `${input.sqFt} sq ft` : null].filter(Boolean).join(', ')],
          ['Day', formatDay(saved.day)],
          ['Access', ACCESS_LABELS[input.accessMethod] || input.accessMethod],
          ['Access notes', input.accessNotes || null],
          ['Client', [input.clientName, input.clientPhone, input.clientEmail].filter(Boolean).join(' · ') || null],
          ['Report to client', input.sendReportToClient ? 'Yes' : 'No, agent only'],
          ['Re-check', input.recheck ? 'Requested' : 'No'],
          ['Partner price', price],
          ['Calendar', calendarNote],
        ])}
      </table>
      <a href="${escapeHtml(appUrl)}" style="display:inline-block; background:#000000; color:#FFFFFF; text-decoration:none; padding:12px 20px; border-radius:999px; font-weight:600; font-size:14px;">Open in the app</a>`);
}

function pickInput(body) {
  const str = (v, max = 200) => (v === undefined || v === null ? '' : String(v).trim().slice(0, max));
  const int = (v) => (v === '' || v === undefined || v === null || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
  return {
    projectId: /^[0-9a-f-]{36}$/i.test(str(body.projectId, 36)) ? str(body.projectId, 36) : '',
    projectName: str(body.projectName, 120),
    unitNumber: str(body.unitNumber, 40),
    propertyType: str(body.propertyType, 20),
    bedrooms: int(body.bedrooms),
    bathrooms: int(body.bathrooms),
    sqFt: int(body.sqFt),
    date: /^\d{4}-\d{2}-\d{2}$/.test(str(body.date, 10)) ? str(body.date, 10) : '',
    accessMethod: str(body.accessMethod, 30),
    accessNotes: str(body.accessNotes, 500),
    clientName: str(body.clientName, 120),
    clientPhone: str(body.clientPhone, 40),
    clientEmail: str(body.clientEmail, 160).toLowerCase(),
    sendReportToClient: body.sendReportToClient === true || body.sendReportToClient === 'true',
    recheck: body.recheck === true || body.recheck === 'true',
    notes: str(body.notes, 1000),
  };
}

async function handleGet(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  const code = cleanCode(req.query?.code);
  if (!code || !isSupabaseConfigured()) return res.status(200).json({ active: false });
  try {
    const link = await rpc('partner_link', { _code: code });
    if (!link?.active) return res.status(200).json({ active: false });
    return res.status(200).json({
      active: true,
      agencyName: link.agencyName || '',
      agencyLogo: link.agencyLogo || null,
      agentFirstName: link.agentFirstName || null,
      days: Array.isArray(link.days) ? link.days : [],
      turnstileSiteKey: process.env.TURNSTILE_SITE_KEY || '0x4AAAAAAGj8bmgthEfmgOw0',
    });
  } catch (err) {
    console.warn('partner link failed:', err.message);
    return res.status(503).json({ active: false, error: 'Something went wrong. Please try again shortly.' });
  }
}

async function handlePost(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  const code = cleanCode(body.code);
  if (!code || !isSupabaseConfigured()) {
    return res.status(400).json({ ok: false, error: ERROR_MESSAGES.inactive });
  }
  const ip = clientIp(req);
  if (!(await verifyTurnstile(body.turnstileToken, ip))) {
    return res.status(400).json({ ok: false, error: ERROR_MESSAGES.captcha });
  }

  const input = pickInput(body);
  let saved;
  try {
    saved = await rpc('create_partner_booking', { _code: code, _ip_hash: ipHash(ip), _p: input });
  } catch (err) {
    console.error('create_partner_booking failed:', err.message);
    await logPaymentEvent({ source: 'partner', event: 'partner.save_failed', level: 'error', message: errorMessageOf(err), details: { code } }).catch(() => {});
    return res.status(500).json({ ok: false, error: `Something went wrong. Please try again, or WhatsApp ${WHATSAPP}.` });
  }
  if (!saved?.ok) {
    const status = saved?.error === 'rate_limited' ? 429 : 400;
    return res.status(status).json({ ok: false, error: ERROR_MESSAGES[saved?.error] || ERROR_MESSAGES.inactive, code: saved?.error || null });
  }

  // All-day calendar event. A failure here never loses the booking: Andy's email says so.
  let calendarNote = 'Not added (Google Calendar not connected)';
  if (isGoogleConfigured()) {
    try {
      const title = `${saved.quoteRequested ? 'Partner quote' : 'Partner'}: ${saved.agencyName}, ${saved.projectName} ${saved.unitNumber}`;
      const details = [
        `Ref: ${saved.reference}`,
        `Agent: ${[saved.agent?.name, saved.agent?.phone].filter(Boolean).join(', ')}`,
        `Property: ${input.propertyType}, ${input.bedrooms} bed${input.bathrooms ? `, ${input.bathrooms} bath` : ''}`,
        `Access: ${ACCESS_LABELS[input.accessMethod] || input.accessMethod}${input.accessNotes ? `: ${input.accessNotes}` : ''}`,
        input.recheck ? 'Re-check requested' : null,
        'Booked through a partner link. Manage it in the app.',
      ].filter(Boolean).join('\n');
      const eventId = await createAllDayEvent({ ref: saved.reference, day: saved.day, title, details, location: `${saved.projectName}, Dubai` });
      await rpc('set_partner_booking_event', { _booking_id: saved.bookingId, _event_id: eventId });
      calendarNote = 'Added as an all-day event';
    } catch (err) {
      console.warn('partner calendar event failed:', err.message);
      calendarNote = `Not added: ${errorMessageOf(err)}`;
    }
  }

  const appUrl = `${(process.env.APP_URL || 'https://app.vantagenorth.ae').replace(/\/+$/, '')}/bookings/${saved.bookingId}`;
  const sends = [];
  if (saved.agent?.email) {
    sends.push(
      sendResendEmail({
        to: saved.agent.email,
        subject: `${saved.quoteRequested ? 'Quote request received' : 'Inspection booked'}: ${saved.projectName} ${saved.unitNumber}, ${formatDay(saved.day)}`,
        html: agentEmailHtml(saved, input),
      })
    );
  }
  if (saved.notifyEmail) {
    sends.push(
      sendResendEmail({
        to: saved.notifyEmail,
        subject: `${saved.quoteRequested ? 'Partner quote request' : 'New partner job'}: ${saved.agencyName}, ${saved.projectName} ${saved.unitNumber}, ${formatDay(saved.day)}`,
        html: andyEmailHtml(saved, input, appUrl, calendarNote),
      })
    );
  }
  const results = await Promise.allSettled(sends);
  results.forEach((r) => {
    if (r.status === 'rejected' || r.value?.sent === false) {
      console.warn('partner email not sent:', r.reason?.message || r.value?.reason);
    }
  });

  return res.status(200).json({
    ok: true,
    reference: saved.reference,
    quoteRequested: Boolean(saved.quoteRequested),
    day: saved.day,
    agentEmail: saved.agent?.email || null,
  });
}

module.exports = async function handler(req, res) {
  // Partner booking links are taken down (book.vantagenorth.ae/{code}). Remove this line to restore.
  return res.status(410).json({ active: false, error: 'Partner booking links are no longer available.' });
  if (req.method === 'GET') return handleGet(req, res);
  if (req.method === 'POST') {
    try {
      return await handlePost(req, res);
    } catch (err) {
      console.error('partner booking failed:', err);
      return res.status(500).json({ ok: false, error: `Something went wrong. Please try again, or WhatsApp ${WHATSAPP}.` });
    }
  }
  return res.status(405).json({ error: 'Method not allowed' });
};
