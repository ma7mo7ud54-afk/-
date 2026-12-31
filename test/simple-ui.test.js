'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('simple UI assets load immediately and are precached', () => {
  const index = read('public/index.html');
  const sw = read('public/sw.js');
  assert.match(index, /<link rel="stylesheet" href="css\/simple-ui\.css" \/>/);
  assert.match(index, /<script defer src="js\/simple-ui\.js"><\/script>/);
  assert.match(sw, /\/css\/simple-ui\.css/);
  assert.match(sw, /\/js\/simple-ui\.js/);
});

test('modern controls have 44px touch targets and visible focus', () => {
  const css = read('public/css/simple-ui.css');
  assert.match(css, /min-height:\s*44px/);
  assert.match(css, /button:focus-visible/);
  assert.match(css, /\.simple-group-card/);
  assert.match(css, /aria-selected="true"/);
  assert.match(css, /data-expansion-theme="dark"/);
  assert.match(css, /data-expansion-font="large"/);
});

test('Discover starts with five simple groups instead of nine tabs', () => {
  const js = read('public/js/expansion.js');
  for (const group of ['groupRide', 'groupDeliver', 'groupMoney', 'groupWork', 'groupAccount']) {
    assert.match(js, new RegExp(group));
  }
  assert.match(js, /data-exp-service-search/);
  assert.match(js, /data-exp-back/);
  assert.match(js, /simple-group-grid/);
  assert.doesNotMatch(js, /tabs\.innerHTML = TABS\.map/);
  for (const tab of ['overview', 'driver', 'offers', 'quick', 'ads', 'shops', 'recurring', 'rentals', 'settings']) {
    assert.match(js, new RegExp(`'${tab}'`));
  }
});

test('services hub starts with cards and hides advanced tools progressively', () => {
  const js = read('public/js/growth.js');
  assert.match(js, /growthHubCards/);
  assert.match(js, /growthHubSearch/);
  assert.match(js, /canSeeHubSection/);
  assert.match(js, /growthHubMore/);
  for (const section of ['deliveries', 'subscriptions', 'companies', 'topup', 'documents']) {
    assert.match(js, new RegExp(`'${section}'`));
  }
});

test('financial actions ask for confirmation', () => {
  assert.match(read('public/js/expansion.js'), /confirmShop/);
  assert.match(read('public/js/expansion.js'), /confirmRental/);
  assert.match(read('public/js/growth.js'), /هتقبل عرض السواق/);
  assert.match(read('public/js/features.js'), /هتبعت طلب سحب/);
  assert.match(read('public/js/rides.js'), /هتقبل عرض/);
});
