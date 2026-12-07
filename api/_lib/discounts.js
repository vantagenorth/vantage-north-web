const { supabaseFetch, isSupabaseConfigured } = require('./supabase');

// Coupon codes live in public.discounts. The website only ever checks one code at a time,
// through validate_discount_code (service role only), so the list of codes is never exposed.

const CODE_RE = /^[A-Za-z0-9_-]{3,32}$/;
// Ziina can't take a near-zero payment, so a code may not bring an online booking below this.
const MIN_ONLINE_AED = 2;

function cleanCode(raw) {
  const code = String(raw || '').trim();
  return CODE_RE.test(code) ? code : null;
}

// { ok: true, discount: {...} | null } or { ok: false } when the lookup itself failed.
async function lookupDiscount(rawCode) {
  const code = cleanCode(rawCode);
  if (!code) return { ok: true, discount: null };
  if (!isSupabaseConfigured()) return { ok: false };
  try {
    const result = await supabaseFetch('rpc/validate_discount_code', {
      method: 'POST',
      body: JSON.stringify({ _code: code }),
    });
    const row = Array.isArray(result.data) ? result.data[0] : null;
    if (!row) return { ok: true, discount: null };
    const pct = Number(row.discount_percentage);
    if (!(pct > 0 && pct <= 100)) return { ok: true, discount: null };
    return {
      ok: true,
      discount: {
        code: row.code,
        name: row.name,
        percentage: pct,
        agentId: row.agent_id || null,
        agentName: row.agent_name || null,
      },
    };
  } catch (err) {
    console.warn('discount lookup failed:', err.message);
    return { ok: false };
  }
}

// Whole-dirham discount, rounded to the nearest AED.
function discountAedFor(subtotalAed, percentage) {
  return Math.round((Number(subtotalAed) * Number(percentage)) / 100);
}

// Returns a copy of the quote with the discount taken off, or { error } if the code can't be used online.
function applyDiscount(quote, discount) {
  const subtotalAed = quote.priceAed;
  const discountAed = discountAedFor(subtotalAed, discount.percentage);
  const priceAed = subtotalAed - discountAed;
  if (priceAed < MIN_ONLINE_AED) {
    return { error: 'This code can’t be used for an online booking. Please WhatsApp us to book with it.' };
  }
  return {
    ...quote,
    priceAed,
    amountFils: priceAed * 100,
    pricingBreakdown: {
      ...quote.pricingBreakdown,
      subtotalAed,
      discountCode: discount.code,
      discountName: discount.name,
      discountPercentage: discount.percentage,
      discountAed,
      discountAgentId: discount.agentId,
      totalAed: priceAed,
    },
  };
}

module.exports = { cleanCode, lookupDiscount, applyDiscount, discountAedFor, MIN_ONLINE_AED };
