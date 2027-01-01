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
  assert.match(html, /home-services-basic[\s\S]*اطلب مشوار[\s\S]*بين المدن[\s\S]*وصّل طرد/);
  assert.match(css, /--navy:#0a1f3d/);
  assert.match(css, /--red:#d90429/);
  assert.doesNotMatch(html, /اطلب مشوار 🚗|رحلاتي 🧾/);
});
test('redesign: white ride sheet and captain earnings + big accept', () => {
  assert.match(css, /\.rider-sheet\{background:rgba\(255,255,255/);
  assert.match(html, /id="driverEarningsCard"/);
  assert.match(driver, /driver-accept-btn/);
  assert.match(driver, /loadDriverEarnings/);
  assert.match(sw, /CACHE_VERSION = 'v29'/);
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
  assert.match(simple, /home-history-card/);
  assert.match(simple, /المزيد من الخدمات/);
});

test('functions distributed on bottom nav: clean home, wallet on demand, section chips', () => {
  assert.match(html, /wallet-collapsed" id="walletCard"/);
  assert.match(html, /section-chips[\s\S]*data-drawer-action="history"/);
  assert.match(html, /ride-chips[\s\S]*data-growth-open="deliveries"/);
  assert.match(css, /\.wallet-collapsed\{display:none/);
  assert.match(css, /#driverActions \.home-primary-actions\{display:none/);
  const app = fs.readFileSync('public/js/app.js', 'utf8');
  assert.match(app, /target === 'wallet'[\s\S]*openSikkaWallet\(\)/);
});

test('ride panel: full card above bottom nav, promos out of map screen, nav visible on mobile', () => {
  assert.match(css, /#riderSheet \.growth-slot,#riderSheet \.growth-hub-entry\{display:none!important\}/);
  assert.match(css, /@media\(min-width:768px\)\{[\s\S]*\.rider-sheet\{[\s\S]*width:min\(440px/);
  assert.match(css, /\.sikka-bottom-nav\{z-index:950\}/);
  assert.match(css, /\.sikka-bottom-nav:not\(\[hidden\]\)\{display:grid\}/);
  assert.match(css, /@media\(max-width:767px\)\{[\s\S]*body\.sikka-has-bottom-nav \.rider-sheet\{bottom:calc\(88px/);
});

test('home clean: no service button grid, functions on bottom nav sections', () => {
  assert.match(css, /\.home-dashboard>\.home-card:not\(\.home-quick-card\)/);
  assert.match(html, /وظائف رحلاتي[\s\S]*بين المدن[\s\S]*وصّل طرد/);
  assert.match(html, /data-expansion-open="offers">عروض وكوبونات/);
  assert.match(html, /وظائف حسابي[\s\S]*الأمان[\s\S]*الدعم/);
  assert.match(html, /id="riderFare"/);
  assert.doesNotMatch(html, /السعر المقترح من Sikka/);
});

test('bottom nav liquid glass is moderately dark but still translucent and glossy', () => {
  assert.match(css, /\.sikka-bottom-nav\{\s*background:linear-gradient\(180deg,rgba\(23,45,86,\.52\),rgba\(5,15,34,\.68\)\);/);
  assert.match(css, /backdrop-filter:blur\(26px\) saturate\(165%\) brightness\(\.94\)/);
  assert.match(css, /\.sikka-bottom-nav::before\{[\s\S]*rgba\(255,255,255,\.30\)/);
  assert.match(css, /\.sikka-bottom-nav-item\{color:rgba\(255,255,255,\.96\)/);
  assert.match(css, /\.sikka-bottom-nav-indicator\{[\s\S]*transition:transform \.45s/);
});

test('bottom nav seals to the phone edges on mobile and floats on desktop', () => {
  assert.match(html, /viewport-fit=cover/);
  assert.match(css, /@media\(max-width:767px\)\{\s*\.sikka-bottom-nav\{\s*left:-2px;right:-2px;bottom:-2px;width:auto;max-width:none;transform:none;/);
  assert.match(css, /padding:10px max\(16px,env\(safe-area-inset-right\)\) calc\(12px \+ env\(safe-area-inset-bottom\)\) max\(16px,env\(safe-area-inset-left\)\);/);
  assert.match(css, /border-radius:0;/);
  assert.match(css, /\.sikka-bottom-nav-indicator\{bottom:calc\(8px \+ env\(safe-area-inset-bottom\)\)\}/);
  const style = fs.readFileSync('public/css/style.css', 'utf8');
  assert.match(style, /@media \(min-width: 768px\) \{[\s\S]*\.sikka-bottom-nav \{[\s\S]*bottom: calc\(18px \+ env\(safe-area-inset-bottom\)\);[\s\S]*width: min\(720px/);
});

test('home fills empty space with order history under quick ride and view-all to rides', () => {
  const home = fs.readFileSync('public/js/home-dashboard.js', 'utf8');
  assert.ok(html.indexOf('home-quick-card') < html.indexOf('home-history-card'));
  assert.match(html, /home-history-card[\s\S]*سجل الطلبات[\s\S]*id="homeHistoryAllBtn"[^>]*>عرض الكل/);
  assert.match(html, /id="homeHistoryBody"/);
  assert.match(css, /\.home-dashboard>\.home-card:not\(\.home-quick-card\):not\(\.home-history-card\)/);
  assert.match(home, /api\('\/api\/account\/history'\)/);
  assert.match(home, /rides\.slice\(0, 4\)/);
  assert.match(home, /لسه مفيش طلبات في سجلك/);
  assert.match(home, /showScreen\(isDriver \? 'driverRides' : 'rides'\)/);
  assert.match(html, /وظائف رحلات الكابتن[\s\S]*section-chip-primary" data-drawer-action="history">سجل الطلبات/);
});

test('session restore bootstrap is external so production CSP cannot blank the page', () => {
  const bootstrap = fs.readFileSync('public/js/session-bootstrap.js', 'utf8');
  const app = fs.readFileSync('public/js/app.js', 'utf8');
  assert.match(html, /<script src="js\/session-bootstrap\.js"><\/script>/);
  assert.doesNotMatch(html, /<script>\s*\/\/ لو فيه جلسة محفوظة/);
  assert.match(bootstrap, /sikka-restoring/);
  assert.match(bootstrap, /12000/);
  assert.match(app, /AbortController/);
  assert.match(app, /controller\.abort\(\), 8000/);
  assert.match(sw, /session-bootstrap\.js/);
});

test('home pro 2026: glass top bar, glowing welcome, icon services, elegant cards', () => {
  assert.match(html, /home-service home-service-primary[\s\S]*home-service-icon[\s\S]*اطلب مشوار[\s\S]*بين المدن[\s\S]*وصّل طرد/);
  assert.equal((html.match(/home-service-icon/g) || []).length, 3);
  assert.match(css, /\.home-top-bar\{[\s\S]*backdrop-filter:blur\(20px\)/);
  assert.match(css, /\.home-welcome-card\{[\s\S]*radial-gradient\(460px 240px at 88% -70px,rgba\(244,63,94,\.50\)/);
  assert.match(css, /\.home-stats span\{[\s\S]*backdrop-filter:blur\(12px\)/);
  assert.match(css, /\.home-service-primary\{[\s\S]*linear-gradient\(150deg,#f43f5e,#d90429/);
  assert.match(css, /\.home-card\{[\s\S]*border-radius:30px/);
  assert.match(css, /@keyframes sikka-home-in/);
});

test('wallet: independent page with payment log from bottom nav', () => {
  const app = fs.readFileSync('public/js/app.js', 'utf8');
  const server = fs.readFileSync('src/index.js', 'utf8');
  assert.match(html, /id="walletPage" class="screen wallet-screen"/);
  assert.match(html, /إزاي فلوسك بتوصل للكابتن؟/);
  assert.match(html, /id="walletPaymentLog"/);
  assert.match(html, /data-wallet-filter="payment"[^>]*>دفع للكابتن/);
  assert.match(html, /data-wallet-filter="topup"[^>]*>شحن/);
  assert.match(app, /walletPage: 'wallet'/);
  assert.match(app, /function openSikkaWallet\(\) \{[\s\S]*showScreen\('walletPage'\)/);
  assert.match(app, /function renderWalletLog\(\)/);
  assert.match(server, /counterparty_name/);
  assert.match(css, /\.wallet-hero\{/);
  assert.match(sw, /CACHE_VERSION = 'v29'/);
});
