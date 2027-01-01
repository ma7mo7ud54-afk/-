const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const js = fs.readFileSync(path.join(root, 'public/js/expansion.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'public/css/expansion.css'), 'utf8');
const exp = require('../public/js/expansion.js');

test('expansion.js and expansion.css exist and JS parses', () => {
  assert.ok(js.length > 5000);
  assert.ok(css.length > 2000);
  new vm.Script(js); // throws on syntax error
});

test('i18n: ar and en dictionaries have identical keys', () => {
  const ar = Object.keys(exp.I18N.ar).sort();
  const en = Object.keys(exp.I18N.en).sort();
  assert.deepEqual(en, ar);
  for (const key of ar) {
    assert.ok(exp.I18N.ar[key].trim(), `ar.${key} empty`);
    assert.ok(exp.I18N.en[key].trim(), `en.${key} empty`);
  }
});

test('driver earnings calculator is transparent and correct', () => {
  const r = exp.calcDriverEarnings({
    hoursPerDay: 8, daysPerWeek: 6, ridesPerHour: 1.5,
    avgFare: 60, commissionPct: 15, dailyCosts: 150,
  });
  assert.equal(r.grossDay, 720);          // 8 * 1.5 * 60
  assert.equal(r.commissionDay, 108);     // 15% of gross
  assert.equal(r.netDay, 462);            // 720 - 108 - 150
  assert.equal(r.netWeek, 2772);
  assert.equal(r.netMonth, 11088);
  // nonsense input is clamped, never NaN
  const bad = exp.calcDriverEarnings({ hoursPerDay: 'x', commissionPct: 500 });
  assert.ok(Number.isFinite(bad.netDay));
});

test('share urls, cart total, interpolation and ETA helpers', () => {
  const urls = exp.shareUrls('https://sikka.example/?ref=ABC', 'جرّب Sikka');
  assert.match(urls.whatsapp, /^https:\/\/wa\.me\/\?text=/);
  assert.match(urls.facebook, /facebook\.com\/sharer/);
  assert.match(urls.telegram, /^https:\/\/t\.me\/share\/url/);
  assert.equal(exp.cartTotalCents([
    { price_cents: 5000, qty: 2 }, { price_cents: 1250, qty: 1 }, { price_cents: 999, qty: 0 },
  ]), 11250);
  assert.deepEqual(exp.interpolatePoint([30, 31], [32, 33], 0.5), [31, 32]);
  assert.deepEqual(exp.interpolatePoint([30, 31], [32, 33], 5), [32, 33]); // clamped
  const eta = exp.estimateEtaMinutes([30.0, 31.0], [30.09, 31.0]); // ~10 km
  assert.ok(eta >= 20 && eta <= 28, `eta ${eta}`);
  assert.equal(exp.estimateEtaMinutes(null, [30, 31]), null);
});

test('share buttons carry each platform icon plus a copy icon', () => {
  for (const key of ['whatsapp', 'facebook', 'telegram', 'copy']) {
    assert.match(js, new RegExp(`shareIcons\\.${key}`), `missing ${key} share icon`);
  }
  assert.match(js, /exp-share-icon/);
  assert.match(css, /\.exp-share-icon\s*\{/);
  assert.match(css, /\.exp-share-icon-copy\s*\{/);
});

test('url safety and demo detection', () => {
  assert.equal(exp.isSafeUrl('https://example.com'), true);
  assert.equal(exp.isSafeUrl('/local/path'), true);
  assert.equal(exp.isSafeUrl('javascript:alert(1)'), false);
  assert.equal(exp.isSafeUrl(undefined), false);
  assert.equal(exp.isDemo({ is_demo: true }), true);
  assert.equal(exp.isDemo({ demo: 1 }), true);
  assert.equal(exp.isDemo({ name: 'real' }), false);
  assert.equal(exp.isDemo(null), false);
});

test('API contract endpoints are all wired with the real token key', () => {
  assert.match(js, /sikka_token/);
  assert.match(js, /Authorization.*Bearer/);
  for (const endpoint of [
    '/public', '/quick-suggestions', '/ads/mine', '/shop-orders/mine', '/city-interest',
    '/ads', '/impression', '/click', '/shop-orders', 'shop-accept', 'delivered',
    '/recurring', '/materialize', '/rentals', '/offers', '/accept',
    '/cancel', '/complete',
  ]) {
    assert.ok(js.includes(endpoint), `missing endpoint fragment ${endpoint}`);
  }
  assert.match(js, /method: 'PATCH'/);
  assert.match(js, /method: 'DELETE'/);
  assert.match(js, /offer_id/);
  assert.match(js, /shop-accept/);
});

test('panel entry points: root, open buttons, floating fallback', () => {
  assert.match(js, /expansionRoot/);
  assert.match(js, /data-expansion-open/);
  assert.match(js, /exp-fab/);
  assert.match(js, /اكتشف Sikka|discover/);
});

test('settings: language/dir, dark-light, font size are persisted', () => {
  assert.match(js, /sikka_expansion_settings/);
  assert.match(js, /documentElement\.dir/);
  assert.match(js, /documentElement\.lang/);
  assert.match(js, /data-expansion-theme/);
  assert.match(js, /data-expansion-font/);
  assert.match(css, /data-expansion-theme="dark"/);
  assert.match(css, /data-expansion-font="large"/);
});

test('main-page translation is dictionary-based and documented as such', () => {
  assert.ok(Object.keys(exp.STATIC_DICT).length >= 60);
  assert.equal(exp.STATIC_DICT['تسجيل الدخول'], 'Log in');
  assert.match(js, /data-no-translate|#expansionRoot, script, style/);
  // the settings copy honestly states the dictionary limitation
  assert.match(exp.I18N.ar.setNote, /قاموس/);
  assert.match(exp.I18N.en.setNote, /dictionary/);
});

test('ads are labelled, demo is labelled, no invented partners', () => {
  assert.match(js, /exp-badge-ad/);
  assert.match(js, /exp-badge-demo/);
  assert.match(exp.I18N.ar.demoNote, /تجريبي/);
  assert.match(exp.I18N.en.demoNote, /demo/i);
  assert.doesNotMatch(js, /شريكنا الرسمي|official partner/i);
});

test('smooth car motion: JS interpolation + scoped CSS transition + ETA', () => {
  assert.match(js, /animateMarker/);
  assert.match(js, /requestAnimationFrame/);
  assert.match(js, /SikkaMap/);
  assert.match(js, /exp-eta/);
  assert.match(css, /driver-marker/);
  assert.match(css, /transition: transform/);
  assert.match(css, /prefers-reduced-motion/);
  // transition must not be applied to every leaflet marker (panning lag)
  assert.doesNotMatch(css, /\.leaflet-marker-icon\s*\{[^}]*transition/);
});

test('quick order hooks into the map only through the published API', () => {
  assert.match(js, /SikkaRide/);
  assert.match(js, /usePlace/);
  assert.match(js, /placeSearch/); // safe fallback fills the existing search box
});

test('server data is escaped before innerHTML', () => {
  assert.match(js, /function esc\(/);
  assert.match(js, /&amp;/);
  assert.match(js, /&lt;/);
});
