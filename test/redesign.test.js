const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const html = fs.readFileSync('public/index.html', 'utf8');
const css = fs.readFileSync('public/css/redesign.css', 'utf8');
const driver = fs.readFileSync('public/js/driver.js', 'utf8');
const sw = fs.readFileSync('public/sw.js', 'utf8');

test('redesign: navy/red identity, hero car, clear services', () => {
  assert.match(html, /css\/redesign\.css/);
  assert.match(html, /class="home-hero-car" src="data:image\/webp;base64,/);
  assert.match(html, /class="home-services"/);
  assert.match(css, /--navy:#0a1f3d/);
  assert.match(css, /--red:#d90429/);
  assert.doesNotMatch(html, /اطلب مشوار 🚗|رحلاتي 🧾/);
});
test('redesign: white ride sheet and captain earnings + big accept', () => {
  assert.match(css, /\.rider-sheet\{background:rgba\(255,255,255/);
  assert.match(html, /id="driverEarningsCard"/);
  assert.match(driver, /driver-accept-btn/);
  assert.match(driver, /loadDriverEarnings/);
  assert.match(sw, /CACHE_VERSION = 'v22'/);
  assert.match(sw, /redesign\.css/);
});

test('redesign: modern Arabic font and fewer visible buttons', () => {
  const simple = fs.readFileSync('public/js/simple-ui.js', 'utf8');
  assert.match(html, /css\/font\.css/);
  assert.doesNotMatch(html, /fonts\.googleapis\.com/);
  const font = fs.readFileSync('public/css/font.css', 'utf8');
  assert.match(font, /@font-face\{font-family:'El Messiri';[^}]*font-weight:400 700;[^}]*src:url\(data:font\/woff2;base64,/);
  assert.match(css, /El Messiri/);
  assert.match(css, /#riderActions\{display:none/);
  assert.match(simple, /cards\.slice\(1\)/);
  assert.match(simple, /المزيد من الخدمات/);
});

test('functions distributed on bottom nav: clean home, wallet on demand, section chips', () => {
  assert.match(html, /wallet-collapsed" id="walletCard"/);
  assert.match(html, /section-chips[\s\S]*data-drawer-action="history"/);
  assert.match(html, /ride-chips[\s\S]*data-growth-open="deliveries"/);
  assert.match(css, /\.wallet-collapsed\{display:none/);
  assert.match(css, /#driverActions \.home-primary-actions\{display:none/);
  const app = fs.readFileSync('public/js/app.js', 'utf8');
  assert.match(app, /walletCard'\)\?\.classList\.remove\('wallet-collapsed'\)/);
});
