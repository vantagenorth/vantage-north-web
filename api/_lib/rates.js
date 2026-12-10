// Direct (public) prices from public.rates (channel = 'direct'), so a price change is one edit in the
// database. BASE_RATES in config.js stays as the fallback if the table cannot be read.
// The marketing pages still read /pricing.js (and prices baked into their HTML): change those with this table.
const { supabaseFetch, isSupabaseConfigured } = require('./supabase');
const { BASE_RATES } = require('./config');

const GROUP_TO_TYPE = { studio: 'Studio', apartment: 'Apartment', townhouse: 'Townhouse', villa: 'Villa' };
const TTL_MS = 60 * 1000;
let cache = { at: 0, rates: null };

// Same shape as BASE_RATES. Only the prices and included rooms come from the table;
// min/max rooms stay as in config.js.
async function loadDirectRates() {
  if (cache.rates && Date.now() - cache.at < TTL_MS) return cache.rates;
  const merged = JSON.parse(JSON.stringify(BASE_RATES));
  if (isSupabaseConfigured()) {
    try {
      const res = await supabaseFetch(
        'rates?channel=eq.direct&active=eq.true&select=property_group,bedrooms,inspection_aed,recheck_aed,extra_room_aed,included_bathrooms&limit=50',
      );
      for (const r of Array.isArray(res.data) ? res.data : []) {
        const type = GROUP_TO_TYPE[r.property_group];
        const base = Number(r.inspection_aed);
        if (!type || !Number.isFinite(base) || base <= 0) continue;
        const cfg = merged[type];
        cfg.baseRate = base;
        cfg.includedBedrooms = Number.isFinite(Number(r.bedrooms)) ? Number(r.bedrooms) : cfg.includedBedrooms;
        if (r.included_bathrooms != null) cfg.includedBathrooms = Number(r.included_bathrooms);
        if (r.extra_room_aed != null) cfg.extraRoomAed = Number(r.extra_room_aed);
        if (r.recheck_aed != null) cfg.recheckAed = Number(r.recheck_aed);
      }
    } catch (err) {
      console.warn('Direct rates lookup failed, using config.js:', err.message);
      return BASE_RATES;
    }
  } else {
    return BASE_RATES;
  }
  cache = { at: Date.now(), rates: merged };
  return merged;
}

// The same table as window.VN_PRICING (pricing.js), for the booking form.
async function pricingForClient() {
  const rates = await loadDirectRates();
  const out = {};
  for (const [type, c] of Object.entries(rates)) {
    out[type] = {
      base: c.baseRate, includedBeds: c.includedBedrooms, includedBaths: c.includedBathrooms,
      minBeds: c.minBedrooms, maxBeds: c.maxBedrooms, minBaths: c.minBathrooms, maxBaths: c.maxBathrooms,
      extraRoom: c.extraRoomAed, recheck: c.recheckAed,
    };
  }
  return out;
}

module.exports = { loadDirectRates, pricingForClient };
