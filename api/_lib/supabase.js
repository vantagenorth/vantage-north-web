const crypto = require('crypto');

function getSupabaseUrl() {
  return process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '';
}

function isSupabaseConfigured() {
  return Boolean(getSupabaseUrl() && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

function getHeaders(extra = {}) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    ...extra,
  };
}

async function supabaseFetch(path, options = {}) {
  if (!isSupabaseConfigured()) {
    return { skipped: true, data: null };
  }
  const baseUrl = getSupabaseUrl().replace(/\/+$/, '');
  const res = await fetch(`${baseUrl}/rest/v1/${path}`, {
    ...options,
    headers: getHeaders(options.headers),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    throw new Error(`Supabase error (${res.status}): ${JSON.stringify(json)}`);
  }
  return { skipped: false, data: json };
}

async function upsertClient(client) {
  if (!isSupabaseConfigured()) return { skipped: true, data: null };
  const cleanEmail = client.email.trim().toLowerCase();
  const cleanPhone = client.phone ? client.phone.trim() : '';

  // 1. Case-insensitive email lookup
  let existingRes = await supabaseFetch(
    `clients?email=ilike.${encodeURIComponent(cleanEmail)}&limit=1`,
    { method: 'GET' }
  );

  // 2. Fallback lookup by phone number if email didn't match
  if ((!Array.isArray(existingRes.data) || !existingRes.data[0]?.id) && cleanPhone) {
    existingRes = await supabaseFetch(
      `clients?phone=eq.${encodeURIComponent(cleanPhone)}&limit=1`,
      { method: 'GET' }
    );
  }

  if (Array.isArray(existingRes.data) && existingRes.data[0]?.id) {
    const existing = existingRes.data[0];
    const updated = await supabaseFetch(`clients?id=eq.${encodeURIComponent(existing.id)}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({
        name: client.fullName || existing.name,
        email: cleanEmail || existing.email,
        phone: cleanPhone || existing.phone || null,
      }),
    });
    return { skipped: false, data: Array.isArray(updated.data) ? updated.data[0] : existing };
  }

  const created = await supabaseFetch('clients', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({
      id: crypto.randomUUID(),
      name: client.fullName,
      email: cleanEmail,
      phone: cleanPhone || null,
    }),
  });
  return { skipped: false, data: Array.isArray(created.data) ? created.data[0] : created.data };
}

async function insertBooking(booking) {
  if (!isSupabaseConfigured()) return { skipped: true, data: null };
  const res = await supabaseFetch('bookings', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ id: crypto.randomUUID(), ...booking }),
  });
  return { skipped: false, data: Array.isArray(res.data) ? res.data[0] : res.data };
}

async function getBookingByReference(bookingReference) {
  if (!isSupabaseConfigured()) return { skipped: true, data: null };
  const encoded = encodeURIComponent(bookingReference);
  const res = await supabaseFetch(
    `bookings?booking_reference=eq.${encoded}&select=*,clients(*),payments(*)&limit=1`,
    { method: 'GET' }
  );
  return { skipped: false, data: Array.isArray(res.data) ? res.data[0] || null : null };
}

async function updateBookingByReference(bookingReference, patch) {
  if (!isSupabaseConfigured()) return { skipped: true, data: null };
  const encoded = encodeURIComponent(bookingReference);
  const res = await supabaseFetch(`bookings?booking_reference=eq.${encoded}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() }),
  });
  return { skipped: false, data: Array.isArray(res.data) ? res.data[0] : res.data };
}

// Booking with everything the reschedule/cancel pages need.
async function getBookingForManage(bookingReference) {
  if (!isSupabaseConfigured()) return null;
  const encoded = encodeURIComponent(bookingReference);
  const res = await supabaseFetch(
    `bookings?booking_reference=eq.${encoded}&select=*,clients(*),payments(*),units(*,projects(*))&limit=1`,
    { method: 'GET' }
  );
  return Array.isArray(res.data) ? res.data[0] || null : null;
}

// Atomically move a booking from one of `fromStatuses` to a new status. Returns the
// updated row, or null if another request changed it first (e.g. a double click).
async function claimBookingStatus(bookingReference, fromStatuses, patch) {
  if (!isSupabaseConfigured()) return null;
  const params = new URLSearchParams({
    booking_reference: `eq.${bookingReference}`,
    status: `in.(${fromStatuses.join(',')})`,
  });
  const res = await supabaseFetch(`bookings?${params.toString()}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() }),
  });
  return Array.isArray(res.data) ? res.data[0] || null : null;
}

async function insertPayment(payment) {
  if (!isSupabaseConfigured()) return { skipped: true, data: null };
  const id = crypto.randomUUID();
  const post = (row) => supabaseFetch('payments', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ id, ...row }),
  });
  let res;
  try {
    res = await post(payment);
  } catch (err) {
    // If the package columns are missing (migration 20261205060000 not applied), save the
    // payment without them rather than lose it.
    // Same for the discount columns (migration 20261209120000): the code stays in pricing_breakdown.
    if (!/package_label|pricing_breakdown|discount_/.test(err.message)) throw err;
    console.warn('payments optional columns missing; saving payment without them:', err.message);
    const { discount_code, discount_id, discount_percent, discount_aed, ...noDiscount } = payment;
    try {
      res = await post(noDiscount);
    } catch (err2) {
      if (!/package_label|pricing_breakdown/.test(err2.message)) throw err2;
      const { package_label, pricing_breakdown, ...rest } = noDiscount;
      res = await post(rest);
    }
  }
  return { skipped: false, data: Array.isArray(res.data) ? res.data[0] : res.data };
}

async function updatePaymentByIntentId(intentId, patch) {
  if (!isSupabaseConfigured()) return { skipped: true, data: null };
  const encoded = encodeURIComponent(intentId);
  const res = await supabaseFetch(`payments?ziina_payment_intent_id=eq.${encoded}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() }),
  });
  return { skipped: false, data: Array.isArray(res.data) ? res.data[0] : res.data };
}

async function getActiveBookingsInRange(startIso, endIso) {
  if (!isSupabaseConfigured()) return { skipped: true, data: [] };
  const params = new URLSearchParams({
    select: 'scheduled_start,scheduled_end,status,created_at',
    status: 'in.(pending_payment,confirmed)',
    scheduled_start: `gte.${startIso}`,
    scheduled_end: `lte.${endIso}`,
  });
  const res = await supabaseFetch(`bookings?${params.toString()}`, { method: 'GET' });
  return { skipped: false, data: Array.isArray(res.data) ? res.data : [] };
}

async function getPaymentByIntentId(intentId) {
  if (!isSupabaseConfigured() || !intentId) return null;
  const res = await supabaseFetch(
    `payments?ziina_payment_intent_id=eq.${encodeURIComponent(intentId)}&select=*,bookings(*)&limit=1`,
    { method: 'GET' }
  );
  return Array.isArray(res.data) ? res.data[0] || null : null;
}

async function upsertDeveloper(name) {
  if (!isSupabaseConfigured() || !name) return null;
  const clean = name.trim();
  if (!clean || clean === 'Not specified') return null;
  const existing = await supabaseFetch(`developers?name=eq.${encodeURIComponent(clean)}&limit=1`, {
    method: 'GET',
  });
  if (Array.isArray(existing.data) && existing.data[0]?.id) {
    return existing.data[0];
  }
  const created = await supabaseFetch('developers', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ id: crypto.randomUUID(), name: clean }),
  });
  return Array.isArray(created.data) ? created.data[0] : created.data;
}

async function findOrCreateProject({ name, area, developerId }) {
  if (!isSupabaseConfigured() || !name) return null;
  const clean = name.trim();
  const areaFilter = area ? `&area=eq.${encodeURIComponent(area.trim())}` : '';
  const existing = await supabaseFetch(`projects?name=eq.${encodeURIComponent(clean)}${areaFilter}&limit=1`, {
    method: 'GET',
  });
  if (Array.isArray(existing.data) && existing.data[0]?.id) {
    return existing.data[0];
  }
  const created = await supabaseFetch('projects', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({
      id: crypto.randomUUID(),
      name: clean,
      area: area ? area.trim() : null,
      developer_id: developerId || null,
    }),
  });
  return Array.isArray(created.data) ? created.data[0] : created.data;
}

function parseBedsToInt(beds) {
  if (typeof beds === 'number' && Number.isFinite(beds)) return beds;
  if (!beds) return null;
  const s = String(beds).toLowerCase();
  if (s.includes('studio')) return 0;
  const match = s.match(/\d+/);
  return match ? Number(match[0]) : null;
}

async function insertUnit(unit) {
  if (!isSupabaseConfigured()) return null;
  if (unit.unitNo && unit.project) {
    const existing = await supabaseFetch(
      `units?unit_no=eq.${encodeURIComponent(unit.unitNo)}&project=eq.${encodeURIComponent(unit.project)}&limit=1`,
      { method: 'GET' }
    );
    if (Array.isArray(existing.data) && existing.data[0]?.id) {
      return existing.data[0];
    }
  }
  const created = await supabaseFetch('units', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({
      id: crypto.randomUUID(),
      unit_no: unit.unitNo,
      type: unit.type || null,
      beds: parseBedsToInt(unit.beds),
      developer: unit.developer || null,
      project: unit.project || null,
      dewa_active: Boolean(unit.dewaActive),
      access_notes: unit.accessNotes || null,
    }),
  });
  return Array.isArray(created.data) ? created.data[0] : created.data;
}

function parseRoomCount(n) {
  if (n === null || n === undefined || n === '') return null;
  const v = Number(n);
  return Number.isInteger(v) && v >= 0 && v <= 50 ? v : null;
}

// Save the bedrooms and bathrooms the client picked onto the unit row (new or existing unit).
// Best effort: never throws, so a problem here can't stop a booking.
async function updateUnitRooms(unitId, { bedrooms, bathrooms } = {}) {
  if (!isSupabaseConfigured() || !unitId) return { ok: false, skipped: true };
  const patch = {};
  const beds = parseRoomCount(bedrooms);
  const baths = parseRoomCount(bathrooms);
  if (beds !== null) patch.beds = beds;
  if (baths !== null) patch.bathrooms = baths;
  if (!Object.keys(patch).length) return { ok: false, skipped: true };
  try {
    await supabaseFetch(`units?id=eq.${encodeURIComponent(unitId)}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify(patch),
    });
    return { ok: true };
  } catch (err) {
    console.warn('Unit bedrooms/bathrooms update warning:', err.message);
    return { ok: false, error: err.message };
  }
}

// A suggestion picked on the booking form: only accept it if that agent exists and hasn't opted out
async function getAgentById(id) {
  if (!isSupabaseConfigured() || !id) return null;
  if (!/^[0-9a-f-]{36}$/i.test(String(id))) return null;
  try {
    const res = await supabaseFetch(
      `agents?id=eq.${encodeURIComponent(id)}&opted_out=eq.false&select=id,name&limit=1`,
      { method: 'GET' }
    );
    return Array.isArray(res.data) && res.data[0]?.id ? res.data[0] : null;
  } catch (err) {
    // e.g. referral migration not applied yet: fall back to matching by details
    console.warn('getAgentById failed:', err.message);
    return null;
  }
}

// Name and email of the agent who is paying, for their receipt and refund emails.
async function getAgentContact(id) {
  if (!isSupabaseConfigured() || !/^[0-9a-f-]{36}$/i.test(String(id || ''))) return null;
  const res = await supabaseFetch(`agents?id=eq.${encodeURIComponent(id)}&select=name,email&limit=1`, { method: 'GET' });
  return Array.isArray(res.data) ? res.data[0] || null : null;
}

async function getProjectById(id) {
  if (!isSupabaseConfigured() || !id) return null;
  if (!/^[0-9a-f-]{36}$/i.test(String(id))) return null;
  try {
    const res = await supabaseFetch(
      `projects?id=eq.${encodeURIComponent(id)}&select=id,name,area,developer_id&limit=1`,
      { method: 'GET' }
    );
    return Array.isArray(res.data) && res.data[0]?.id ? res.data[0] : null;
  } catch (err) {
    console.warn('getProjectById failed:', err.message);
    return null;
  }
}

async function findOrCreateAgent(agent) {
  if (!isSupabaseConfigured() || !agent?.fullName) return null;
  const name = agent.fullName.trim();
  const email = agent.email ? agent.email.trim().toLowerCase() : null;
  const phone = agent.phone ? agent.phone.trim() : null;

  const firstMatch = async (query) => {
    const res = await supabaseFetch(`agents?${query}&limit=1`, { method: 'GET' });
    return Array.isArray(res.data) && res.data[0]?.id ? res.data[0] : null;
  };

  // Match an existing agent before creating a new one: email, then phone, then exact name (+ agency)
  if (email) {
    const byEmail = await firstMatch(`email=eq.${encodeURIComponent(email)}`);
    if (byEmail) return byEmail;
  }
  if (phone) {
    const byPhone = await firstMatch(`phone=eq.${encodeURIComponent(phone)}`);
    if (byPhone) return byPhone;
  }
  const nameQuery = `name=ilike.${encodeURIComponent(name)}` +
    (agent.agency ? `&agency_name=ilike.${encodeURIComponent(agent.agency.trim())}` : '');
  const byName = await firstMatch(nameQuery);
  if (byName) return byName;

  const created = await supabaseFetch('agents', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({
      id: crypto.randomUUID(),
      name,
      agency_name: agent.agency ? agent.agency.trim() : null,
      email,
      phone,
    }),
  });
  return Array.isArray(created.data) ? created.data[0] : created.data;
}

async function insertReport(report) {
  if (!isSupabaseConfigured()) return null;
  const basePayload = {
    id: crypto.randomUUID(),
    client_id: report.clientId || null,
    unit_id: report.unitId || null,
    agent_id: report.agentId || null,
  };

  const attempts = [
    { ...basePayload, report_type: report.reportType || 'Initial inspection', status: report.status || 'draft' },
    { ...basePayload, report_type: 'Initial inspection', status: 'draft' },
    { ...basePayload, report_type: report.reportType || 'Handover' },
    basePayload,
  ];

  let lastErr = null;
  for (const payload of attempts) {
    try {
      const created = await supabaseFetch('reports', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify(payload),
      });
      return Array.isArray(created.data) ? created.data[0] : created.data;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

function getSigningSecret() {
  return process.env.BOOKING_TOKEN_SECRET || process.env.ZIINA_API_KEY || 'vn-dev-fallback-secret';
}

function signBookingToken(payload) {
  const data = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSigningSecret()).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifyBookingToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [data, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', getSigningSecret()).update(data).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    return JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

async function createCheckoutHold(hold) {
  if (!isSupabaseConfigured()) return { available: false, data: null };
  try {
    const res = await supabaseFetch('checkout_holds', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ id: crypto.randomUUID(), ...hold }),
    });
    return { available: true, data: Array.isArray(res.data) ? res.data[0] : res.data };
  } catch (err) {
    console.warn('checkout_holds unavailable (createCheckoutHold):', err.message);
    return { available: false, data: null, error: err.message };
  }
}

async function getActiveCheckoutHolds(startIso, endIso) {
  if (!isSupabaseConfigured()) return { available: false, data: [] };
  try {
    const nowIso = new Date().toISOString();
    const params = new URLSearchParams({
      select: 'booking_reference,scheduled_start,scheduled_end,expires_at,status',
      status: 'eq.pending',
      expires_at: `gt.${nowIso}`,
      scheduled_start: `lt.${endIso}`,
      scheduled_end: `gt.${startIso}`,
    });
    const res = await supabaseFetch(`checkout_holds?${params.toString()}`, { method: 'GET' });
    return { available: true, data: Array.isArray(res.data) ? res.data : [] };
  } catch (err) {
    return { available: false, data: [] };
  }
}

async function getCheckoutHoldByRef(bookingReference) {
  if (!isSupabaseConfigured() || !bookingReference) return null;
  try {
    const res = await supabaseFetch(
      `checkout_holds?booking_reference=eq.${encodeURIComponent(bookingReference)}&limit=1`,
      { method: 'GET' }
    );
    return Array.isArray(res.data) ? res.data[0] || null : null;
  } catch {
    return null;
  }
}

async function getCheckoutHoldByIntentId(intentId) {
  if (!isSupabaseConfigured() || !intentId) return null;
  try {
    const res = await supabaseFetch(
      `checkout_holds?ziina_payment_intent_id=eq.${encodeURIComponent(intentId)}&limit=1`,
      { method: 'GET' }
    );
    return Array.isArray(res.data) ? res.data[0] || null : null;
  } catch {
    return null;
  }
}

async function updateCheckoutHoldStatus(bookingReference, status) {
  if (!isSupabaseConfigured() || !bookingReference) return;
  try {
    await supabaseFetch(`checkout_holds?booking_reference=eq.${encodeURIComponent(bookingReference)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
  } catch {}
}

// Frees a held time straight away. The status stays 'pending' on purpose: a late
// payment can still claim the hold, and the health job still checks it with Ziina.
async function expireCheckoutHold(bookingReference) {
  if (!isSupabaseConfigured() || !bookingReference) return false;
  const res = await supabaseFetch(
    `checkout_holds?booking_reference=eq.${encodeURIComponent(bookingReference)}&status=eq.pending`,
    {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ expires_at: new Date().toISOString() }),
    }
  );
  return Array.isArray(res.data) && res.data.length > 0;
}

async function claimCheckoutHold(bookingReference) {
  if (!isSupabaseConfigured() || !bookingReference) return { available: false, claimed: true };
  try {
    const res = await supabaseFetch(
      // 'abandoned' holds were checked by the health job and found unpaid; a
      // late payment on one must still be able to claim it.
      `checkout_holds?booking_reference=eq.${encodeURIComponent(bookingReference)}&status=in.(pending,abandoned)`,
      {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({ status: 'processing' }),
      }
    );
    const rows = Array.isArray(res.data) ? res.data : [];
    return { available: true, claimed: rows.length > 0 };
  } catch {
    return { available: false, claimed: true };
  }
}

async function deleteCheckoutHold(bookingReference) {
  if (!isSupabaseConfigured() || !bookingReference) return;
  try {
    await supabaseFetch(`checkout_holds?booking_reference=eq.${encodeURIComponent(bookingReference)}`, {
      method: 'DELETE',
    });
  } catch {}
}

async function listCheckoutHolds(query) {
  if (!isSupabaseConfigured()) return [];
  const res = await supabaseFetch(`checkout_holds?${query}`, { method: 'GET' });
  return Array.isArray(res.data) ? res.data : [];
}

async function deleteCheckoutHoldsWhere(query) {
  if (!isSupabaseConfigured()) return [];
  const res = await supabaseFetch(`checkout_holds?${query}`, {
    method: 'DELETE',
    headers: { Prefer: 'return=representation' },
  });
  return Array.isArray(res.data) ? res.data : [];
}

async function insertPaymentEvent(row) {
  if (!isSupabaseConfigured()) return { skipped: true };
  await supabaseFetch('payment_events', {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify(row),
  });
  return { skipped: false };
}

async function listPaymentEvents(query) {
  if (!isSupabaseConfigured()) return [];
  const res = await supabaseFetch(`payment_events?${query}`, { method: 'GET' });
  return Array.isArray(res.data) ? res.data : [];
}

// Bookings that hold their time slot (anything overlapping startIso..endIso).
// needs_reschedule bookings are left out: their original time went to someone else.
const SLOT_HOLDING_STATUSES = ['confirmed', 'cancelling'];
async function getSlotHoldingBookings(startIso, endIso) {
  if (!isSupabaseConfigured()) return { available: false, data: [] };
  const params = new URLSearchParams({
    select: 'booking_reference,scheduled_start,scheduled_end,status',
    status: `in.(${SLOT_HOLDING_STATUSES.join(',')})`,
    scheduled_start: `lt.${endIso}`,
    scheduled_end: `gt.${startIso}`,
  });
  const res = await supabaseFetch(`bookings?${params.toString()}`, { method: 'GET' });
  return { available: true, data: Array.isArray(res.data) ? res.data : [] };
}

// Days that are full or closed (partner_open_days counts jobs of both channels). A failure here
// never stops direct booking: it logs and returns no closed days.
async function getClosedPartnerDays() {
  if (!isSupabaseConfigured()) return new Set();
  try {
    const res = await supabaseFetch('rpc/partner_open_days', { method: 'POST', body: '{}' });
    const rows = Array.isArray(res.data) ? res.data : [];
    return new Set(rows.filter((r) => r && r.open === false).map((r) => String(r.day).slice(0, 10)));
  } catch (err) {
    console.warn('partner_open_days failed:', err.message);
    return new Set();
  }
}

// Postgres exclusion-constraint error (bookings_no_overlap): two bookings at the same time.
function isOverlapError(err) {
  const msg = String(err?.message || err || '');
  return msg.includes('23P01') || msg.includes('bookings_no_overlap');
}

// Google Calendar sign-in for the booking calendar.
// It lives in its own table, website_google_calendar_auth, that no other app uses.
// (On 1 Dec 2026 another app overwrote the old shared google_calendar_auth row and the
// booking page went down.) A database trigger rejects writes that do not carry the
// x-vn-app header below, so only this website can change it.
const GOOGLE_AUTH_TABLE = 'website_google_calendar_auth';
const GOOGLE_AUTH_ROW = 'website';
const WEBSITE_APP_HEADER = { 'x-vn-app': 'vantage-north-web' };

// True when the error says the table does not exist (migration not applied yet).
function isMissingTableError(err) {
  const msg = String(err?.message || err || '');
  return msg.includes('PGRST205') || msg.includes('42P01');
}

async function getGoogleCalendarAuth() {
  if (!isSupabaseConfigured()) return null;
  let res;
  try {
    res = await supabaseFetch(`${GOOGLE_AUTH_TABLE}?id=eq.${GOOGLE_AUTH_ROW}&limit=1`, {
      method: 'GET',
      headers: WEBSITE_APP_HEADER,
    });
  } catch (err) {
    // Safety net only: if this code goes live before migration
    // 20261201160000_website_google_calendar_auth.sql, keep reading the old shared row
    // instead of taking the booking page down. Remove once the migration is in.
    if (!isMissingTableError(err)) throw err;
    console.warn(`${GOOGLE_AUTH_TABLE} is missing; using the old google_calendar_auth row. Apply the migration.`);
    res = await supabaseFetch('google_calendar_auth?id=eq.default&limit=1', { method: 'GET' });
  }
  return Array.isArray(res.data) ? res.data[0] || null : null;
}

async function saveGoogleCalendarAuth({ accountEmail, refreshToken, scope }) {
  const res = await supabaseFetch(`${GOOGLE_AUTH_TABLE}?on_conflict=id`, {
    method: 'POST',
    headers: { ...WEBSITE_APP_HEADER, Prefer: 'resolution=merge-duplicates,return=representation' },
    body: JSON.stringify({
      id: GOOGLE_AUTH_ROW,
      account_email: accountEmail,
      refresh_token: refreshToken,
      scope: scope || null,
      updated_at: new Date().toISOString(),
    }),
  });
  return Array.isArray(res.data) ? res.data[0] || null : null;
}

module.exports = {
  SLOT_HOLDING_STATUSES,
  getSlotHoldingBookings,
  getClosedPartnerDays,
  isOverlapError,
  getGoogleCalendarAuth,
  saveGoogleCalendarAuth,
  isSupabaseConfigured,
  supabaseFetch,
  getAgentById,
  getAgentContact,
  getProjectById,
  listCheckoutHolds,
  deleteCheckoutHoldsWhere,
  insertPaymentEvent,
  listPaymentEvents,
  upsertClient,
  insertBooking,
  getBookingByReference,
  updateBookingByReference,
  insertPayment,
  updatePaymentByIntentId,
  getPaymentByIntentId,
  getActiveBookingsInRange,
  upsertDeveloper,
  findOrCreateProject,
  insertUnit,
  updateUnitRooms,
  findOrCreateAgent,
  insertReport,
  createCheckoutHold,
  getActiveCheckoutHolds,
  getCheckoutHoldByRef,
  getCheckoutHoldByIntentId,
  updateCheckoutHoldStatus,
  claimCheckoutHold,
  expireCheckoutHold,
  deleteCheckoutHold,
  signBookingToken,
  verifyBookingToken,
  getSigningSecret,
  getBookingForManage,
  claimBookingStatus,
};
