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

// Signing secret for the Google Calendar connect state.
function getSigningSecret() {
  return process.env.BOOKING_TOKEN_SECRET || process.env.ZIINA_API_KEY || 'vn-dev-fallback-secret';
}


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
  isSupabaseConfigured,
  supabaseFetch,
  getSigningSecret,
  getGoogleCalendarAuth,
  saveGoogleCalendarAuth,
};
