// Run: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');

const { calculateQuote } = require('../api/_lib/config');
const { applyDiscount } = require('../api/_lib/discounts');

const partner = {
  id: 4,
  code: 'NEIWAR',
  type: 'partner',
  agent: { id: 'agent-1', name: 'Neil Warnock' },
  rates: [
    { group: 'house', bedrooms: 4, inspectionAed: 2100, recheckAed: 450 },
    { group: 'apartment', bedrooms: 1, inspectionAed: 700, recheckAed: 250 },
  ],
};

const quote = (propertyType, bedrooms, bathrooms, recheck) =>
  calculateQuote({ propertyType, bedrooms, bathrooms, recheck, packageType: recheck ? 'initial_recheck' : 'initial' });

test('a partner code discounts only the inspection; the Re-Check keeps the direct price', () => {
  const q = quote('Villa', 4, 4, true);
  const r = applyDiscount(q, partner);
  assert.equal(q.priceAed, 2998);
  assert.equal(r.pricingBreakdown.baseRateAed, 2100);
  assert.equal(r.pricingBreakdown.recheckAed, q.pricingBreakdown.recheckAed);
  assert.equal(r.priceAed, 2100 + q.pricingBreakdown.recheckAed);
  assert.equal(r.pricingBreakdown.discountAed, 399);
  assert.equal(r.amountFils, r.priceAed * 100);
});

test('without a Re-Check the partner code saves the same amount', () => {
  const r = applyDiscount(quote('Villa', 4, 4, false), partner);
  assert.equal(r.pricingBreakdown.recheckAed, 0);
  assert.equal(r.priceAed, 2100);
  assert.equal(r.pricingBreakdown.discountAed, 399);
});

test('apartments follow the same rule', () => {
  const q = quote('Apartment', 1, 2, true);
  const r = applyDiscount(q, partner);
  assert.equal(r.pricingBreakdown.recheckAed, q.pricingBreakdown.recheckAed);
  assert.equal(r.pricingBreakdown.discountAed, q.pricingBreakdown.baseRateAed - 700);
});
