// Discount codes from Andy's public.discounts table (code, discount %, expires_at).
// The table has RLS on and no policies, so only the server (service role) can read it.
const { supabaseFetch, isSupabaseConfigured } = require('./supabase');

// Ziina will not take a charge below 2 AED, so a code may never bring the total under that.
const MIN_CHARGE_AED = 2;

function normalizeCode(raw) {
  return String(raw || '').trim().toUpperCase();
}

// Letters, digits, dash and underscore only, so nothing in a code can act as a query pattern.
const CODE_RE = /^[A-Z0-9_-]{2,40}$/;

// Returns { ok: true, discount: { id, code, percent } } for a code that can be used now,
// An agent's code (type 'partner' in the table) returns { type: 'agent', agent }: it changes no price.
// { ok: false, reason } for an unknown/expired/unusable code, and { ok: false, reason: 'unavailable' }
// when the table could not be read.
async function lookupDiscount(rawCode) {
  const code = normalizeCode(rawCode);
  if (!CODE_RE.test(code)) return { ok: false, reason: 'invalid' };
  if (!isSupabaseConfigured()) return { ok: false, reason: 'unavailable' };

  let rows;
  try {
    // ilike for a case-insensitive match; "_" is a one-character wildcard there, so the exact
    // comparison below decides.
    const res = await supabaseFetch(
      `discounts?code=ilike.${encodeURIComponent(code)}&select=id,code,discount,expires_at,active,type,agent_id&order=created_at.desc&limit=20`,
    );
    rows = Array.isArray(res.data) ? res.data : [];
  } catch (err) {
    console.warn('Discount lookup failed:', err.message);
    return { ok: false, reason: 'unavailable' };
  }

  const now = Date.now();
  const matches = rows.filter((r) => normalizeCode(r.code) === code);
  if (!matches.length) return { ok: false, reason: 'invalid' };
  // active = false switches a code off (a blank value counts as on). Treated as "no such code".
  const enabled = matches.filter((r) => r.active !== false);
  if (!enabled.length) return { ok: false, reason: 'invalid' };
  const live = enabled.filter((r) => !r.expires_at || new Date(r.expires_at).getTime() > now);
  if (!live.length) return { ok: false, reason: 'expired' };
  const isPartner = (r) => r.type === 'partner';
  const row = live.find((r) => (isPartner(r) ? Boolean(r.agent_id) : Number(r.discount) > 0 && Number(r.discount) < 100));
  if (!row) return { ok: false, reason: 'invalid' };

  if (isPartner(row)) {
    // Agent code: links the booking to the agent. The client pays the full rate.
    let agent = null;
    try {
      const a = await supabaseFetch(`agents?id=eq.${encodeURIComponent(row.agent_id)}&select=name,agency_name&limit=1`);
      agent = Array.isArray(a.data) ? a.data[0] : null;
    } catch (err) {
      console.warn('Agent name lookup failed:', err.message);
    }
    return {
      ok: true,
      discount: {
        id: row.id,
        code: normalizeCode(row.code),
        type: 'agent',
        agent: { id: row.agent_id, name: agent?.name || null, agency: agent?.agency_name || null },
      },
    };
  }
  return {
    ok: true,
    discount: { id: row.id, code: normalizeCode(row.code), type: 'percent', percent: Number(row.discount), expiresAt: row.expires_at || null },
  };
}

// Applies a percentage discount to a quote from calculateQuote. Whole dirhams, rounded to the
// nearest one, never below MIN_CHARGE_AED.
function applyDiscount(quote, discount) {
  const subtotalAed = quote.priceAed;
  const discountAed = Math.min(
    Math.round((subtotalAed * discount.percent) / 100),
    Math.max(0, subtotalAed - MIN_CHARGE_AED),
  );
  const priceAed = subtotalAed - discountAed;
  return {
    ...quote,
    priceAed,
    amountFils: priceAed * 100,
    subtotalAed,
    discount: { id: discount.id, code: discount.code, percent: discount.percent, amountAed: discountAed },
    pricingBreakdown: {
      ...quote.pricingBreakdown,
      subtotalAed,
      discountCode: discount.code,
      discountId: discount.id,
      discountPercent: discount.percent,
      discountAed,
      totalAed: priceAed,
    },
  };
}

const DISCOUNT_MESSAGES = {
  invalid: "That discount code isn't valid.",
  expired: 'That discount code has expired.',
  unavailable: "We couldn't check that code just now. Please try again, or continue without it.",
};

module.exports = { lookupDiscount, applyDiscount, normalizeCode, DISCOUNT_MESSAGES };
