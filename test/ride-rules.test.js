const test = require('node:test');
const assert = require('node:assert/strict');
const rules = require('../src/ride-rules');

const coords = (p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lng);

test('suggested price includes stops and announced preference fees, no surge', () => {
  assert.equal(rules.suggestedPriceEgp({ routeKm: 10 }), 90);
  assert.equal(rules.suggestedPriceEgp({
    routeKm: 10, stops: [{ lat: 1, lng: 1 }], preferences: ['ac', 'pet', 'quiet'],
  }), 90 + 5 + 5 + 10);
  assert.equal(rules.normalizePreferences(['ac', 'ac', 'wheelchair']).join(','), 'ac,wheelchair');
  assert.equal(rules.normalizePreferences(['unknown']), null);
});

test('rider fare bounds around suggested price', () => {
  assert.deepEqual(rules.validRiderFare(undefined, 90), { fare: 90, custom: false });
  assert.deepEqual(rules.validRiderFare(70, 90), { fare: 70, custom: true });
  assert.ok(rules.validRiderFare(44, 90).error);
  assert.ok(rules.validRiderFare(181, 90).error);
  assert.ok(rules.validRiderFare(70.5, 90).error);
});

test('stops capped at three with valid coords', () => {
  assert.equal(rules.normalizeStops([{ lat: 1, lng: 2, label: 'أ' }], coords).length, 1);
  assert.equal(rules.normalizeStops(Array(4).fill({ lat: 1, lng: 2 }), coords), null);
  assert.equal(rules.normalizeStops([{ lat: 'x', lng: 2 }], coords), null);
});

test('loyalty redemption: 10 points per pound, max 20% of fare', () => {
  assert.deepEqual(rules.loyaltyRedemption(100, 500, 100), { points: 100, discountCents: 1000 });
  assert.ok(rules.loyaltyRedemption(210, 500, 100).error);
  assert.ok(rules.loyaltyRedemption(105, 500, 100).error);
  assert.ok(rules.loyaltyRedemption(100, 50, 100).error);
  assert.equal(rules.loyaltyEarnPoints(95), 9);
});

test('commission split is fixed and announced', () => {
  assert.deepEqual(rules.commissionSplit(100, 15), {
    grossCents: 10000, commissionCents: 1500, driverEarningCents: 8500,
  });
});
