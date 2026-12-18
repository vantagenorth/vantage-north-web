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
    // Partner code: partner rates, and the booking belongs to the linked agent.
    let agent = null;
    let rates = [];
    try {
      const a = await supabaseFetch(`agents?id=eq.${encodeURIComponent(row.agent_id)}&select=id,name,agency_name&limit=1`);
      agent = Array.isArray(a.data) && a.data[0] ? a.data[0] : null;
      rates = await loadPartnerRates();
    } catch (err) {
      console.warn('Partner code lookup failed:', err.message);
      return { ok: false, reason: 'unavailable' };
    }
    if (!agent || !rates.length) return { ok: false, reason: 'unavailable' };
    return {
      ok: true,
      discount: {
        id: row.id,
        code: normalizeCode(row.code),
        type: 'partner',
        percent: null,
        expiresAt: row.expires_at || null,
        agent: { id: agent.id, name: agent.name, agency: agent.agency_name || null },
        rates,
      },
    };
  }
  return {
    ok: true,
    discount: { id: row.id, code: normalizeCode(row.code), type: 'percent', percent: Number(row.discount), expiresAt: row.expires_at || null },
  };
}

// Partner rates (public.rates, channel = 'partner'): [{ group, bedrooms, inspectionAed, recheckAed }]
async function loadPartnerRates() {
  const res = await supabaseFetch(
    'rates?channel=eq.partner&active=eq.true&select=property_group,bedrooms,inspection_aed,recheck_aed&limit=100',
  );
  const rows = Array.isArray(res.data) ? res.data : [];
  return rows.map((r) => ({
    group: r.property_group,
    bedrooms: Number(r.bedrooms),
    inspectionAed: Number(r.inspection_aed),
    recheckAed: Number(r.recheck_aed),
  }));
}

// Studios, apartments and houses (townhouses and villas) are priced separately by bedroom count.
// The partner table stops at 3 bed apartments and starts at 3 bed houses, so the gaps are filled:
//  - Apartment above the largest listed size: that price plus the last step in the table
//    (3 bed minus 2 bed) for each extra bedroom, so 4 and 5 bed apartments follow the same ladder.
//  - House below the smallest listed size: the smallest listed price (fewer rooms never go below
//    the base, the same rule as the direct prices).
// Returns null only when the partner table has nothing for that type.
function partnerRateFor(rates, propertyType, bedrooms) {
  const group = propertyType === 'Studio' ? 'studio' : propertyType === 'Apartment' ? 'apartment' : 'house';
  const beds = propertyType === 'Studio' ? 0 : Number(bedrooms);
  const list = rates.filter((r) => r.group === group).sort((x, y) => x.bedrooms - y.bedrooms);
  if (!list.length) return null;
  const exact = list.find((r) => r.bedrooms === beds);
  if (exact) return exact;
  const first = list[0];
  const last = list[list.length - 1];
  if (beds < first.bedrooms) return first;
  const prev = list[list.length - 2];
  const step = prev ? Math.max(0, last.inspectionAed - prev.inspectionAed) : 0;
  const extra = beds - last.bedrooms;
  return { ...last, bedrooms: beds, inspectionAed: last.inspectionAed + step * extra };
}

// Partner code: swaps the direct inspection price for the partner rate. The Re-Check is never
// discounted: it keeps the direct price. Extra rooms are not charged on partner rates. Where no
// partner rate exists for the size, the direct price stays.
function applyPartnerRates(quote, discount) {
  const rate = partnerRateFor(discount.rates, quote.propertyType, quote.bedrooms);
  if (!rate) return { ...quote, partnerRateMissing: true };
  const subtotalAed = quote.priceAed;
  const recheckAed = quote.recheck ? Number(quote.pricingBreakdown?.recheckAed) || 0 : 0;
  const priceAed = rate.inspectionAed + recheckAed;
  const discountAed = Math.max(0, subtotalAed - priceAed);
  return {
    ...quote,
    priceAed,
    amountFils: priceAed * 100,
    subtotalAed,
    discount: { id: discount.id, code: discount.code, type: 'partner', percent: null, amountAed: discountAed, agent: discount.agent },
    pricingBreakdown: {
      ...quote.pricingBreakdown,
      baseRateAed: rate.inspectionAed,
      extraRoomRateAed: 0,
      extraBedroomAed: 0,
      extraBathroomAed: 0,
      recheckAed,
      subtotalAed,
      discountCode: discount.code,
      discountId: discount.id,
      discountType: 'partner',
      discountPercent: null,
      discountAed,
      totalAed: priceAed,
    },
  };
}

// Applies a percentage discount to a quote from calculateQuote. Whole dirhams, rounded to the
// nearest one, never below MIN_CHARGE_AED.
function applyDiscount(quote, discount) {
  if (discount.type === 'partner') return applyPartnerRates(quote, discount);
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

module.exports = { lookupDiscount, partnerRateFor, applyDiscount, normalizeCode, DISCOUNT_MESSAGES };
