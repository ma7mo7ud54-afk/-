'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('bottom nav has five Sikka items with a raised center ride button', () => {
  const html = read('public/index.html');
  assert.match(html, /id="sikkaBottomNav"[^>]*hidden/);
  for (const target of ['home', 'rides', 'ride', 'wallet', 'account']) {
    assert.match(html, new RegExp(`data-bottom-nav="${target}"`));
  }
  for (const label of ['الرئيسية', 'رحلاتي', 'اطلب مشوار', 'المحفظة', 'حسابي']) {
    assert.match(html, new RegExp(label));
  }
  assert.match(html, /sikka-bottom-nav-center/);
  assert.match(html, /class="sikka-car-photo" src="data:image\/webp;base64,/);
  assert.doesNotMatch(html, /sikka-car-icon/);
  // center button sits between rides and wallet
  assert.ok(html.indexOf('data-bottom-nav="rides"') < html.indexOf('data-bottom-nav="ride"'));
  assert.ok(html.indexOf('data-bottom-nav="ride"') < html.indexOf('data-bottom-nav="wallet"'));
});

test('bottom nav shows only after login and routes to the right sections', () => {
  const app = read('public/js/app.js');
  assert.match(app, /BOTTOM_NAV_HIDDEN_SCREENS/);
  assert.match(app, /Boolean\(window\.currentUser\)/);
  assert.match(app, /updateBottomNav\(id\)/);
  assert.match(app, /target === 'wallet'[\s\S]*walletCard/);
  assert.match(app, /window\.openSikkaAccount/);
  assert.match(app, /aria-current/);
});

test('bottom nav navigation feels professional: sliding indicator, press pop, smooth screen enter', () => {
  const html = read('public/index.html');
  const app = read('public/js/app.js');
  const css = read('public/css/style.css');
  assert.match(html, /sikka-bottom-nav-indicator/);
  assert.match(app, /moveBottomNavIndicator/);
  assert.match(app, /nav-pressed/);
  assert.match(app, /screen-enter/);
  assert.match(css, /\.sikka-bottom-nav-indicator \{[\s\S]*transition: transform/);
  assert.match(css, /@keyframes sikka-nav-pop/);
  assert.match(css, /@keyframes sikka-car-drive/);
  assert.match(css, /@keyframes sikka-screen-in/);
  assert.match(css, /prefers-reduced-motion: reduce[\s\S]*sikka-bottom-nav-indicator/);
});

test('bottom nav is a professional navy glass bar that never covers content or the map sheet', () => {
  const css = read('public/css/style.css');
  assert.match(css, /\.sikka-bottom-nav \{[\s\S]*position: fixed/);
  assert.match(css, /backdrop-filter: blur\(18px\)/);
  assert.match(css, /\.sikka-bottom-nav-center-btn \{[\s\S]*border-radius: 50%/);
  assert.match(css, /\.sikka-bottom-nav-item\.active \{ color: #ff4d6d; \}/);
  assert.match(css, /body\.sikka-has-bottom-nav \.app \{[\s\S]*padding-bottom:/);
  assert.match(css, /body\.sikka-has-bottom-nav \.rider-sheet \{[\s\S]*bottom: calc\(102px/);
});
