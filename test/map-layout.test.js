'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('Leaflet CSS is local and cannot be blocked by CSP inline-handler rules', () => {
  const index = read('public/index.html');
  const server = read('src/index.js');
  assert.match(server, /script-src 'self' https:\/\/unpkg\.com/);
  assert.doesNotMatch(server, /script-src[^"]*unsafe-inline/);
  assert.match(index, /<link rel="stylesheet" href="css\/leaflet\.css" \/>/);
  assert.ok(index.indexOf('css/leaflet.css') < index.indexOf('css/style.css'));
  assert.doesNotMatch(index, /rel="preload" as="style"[^>]*onload=/);
  assert.doesNotMatch(index, /unpkg\.com\/leaflet@1\.9\.4\/dist\/leaflet\.css/);
  for (const css of ['expansion.css', 'features.css']) {
    assert.match(index, new RegExp(`<link rel="stylesheet" href="css/${css}" />`));
  }
});

test('Leaflet tiles and markers are exempt from responsive image rules', () => {
  const leaflet = read('public/css/leaflet.css');
  const style = read('public/css/style.css');
  assert.match(leaflet, /\.leaflet-pane,\s*\.leaflet-tile,[\s\S]*position:\s*absolute/);
  assert.match(leaflet, /\.leaflet-container\s*\{[^}]*overflow:\s*hidden;[^}]*direction:\s*ltr;/);
  assert.match(leaflet, /\.leaflet-tile-loaded\s*\{\s*visibility:\s*inherit;/);
  assert.match(leaflet, /\.leaflet-container \.leaflet-tile,[\s\S]*max-width:\s*none !important/);
  assert.match(style, /img:not\(\.leaflet-tile\):not\(\.leaflet-marker-icon\):not\(\.leaflet-marker-shadow\)/);
  assert.match(style, /\.leaflet-container \.leaflet-pane > svg,[\s\S]*max-width:\s*none !important/);
  assert.match(style, /#trackMap\s*\{[^}]*width:\s*100%;[^}]*min-height:\s*340px;/);
  assert.match(style, /\.feat-live-map\.leaflet-container,[\s\S]*min-height:\s*230px;/);
});

test('all maps refresh size on show, resize, sheet and drawer changes', () => {
  const app = read('public/js/app.js');
  const rides = read('public/js/rides.js');
  const features = read('public/js/features.js');
  const drawer = read('public/js/drawer.js');
  for (const js of [app, rides, features]) {
    assert.match(js, /invalidateSize\(\{ animate: false \}\)/);
    assert.match(js, /ResizeObserver/);
    assert.match(js, /sikka:drawer-toggle/);
    assert.match(js, /visualViewport/);
  }
  assert.match(app, /riderSheet'\)\?\.addEventListener\('transitionend'/);
  assert.match(app, /refreshMapSize:\s*refreshRideMapSize/);
  assert.match(rides, /window\.trackMap = trackMap/);
  assert.match(features, /state\.heatLayer\.addTo\(map\);[\s\S]*map\.invalidateSize/);
  assert.match(features, /mini\.resizeObserver = new ResizeObserver/);
  assert.match(drawer, /dispatchEvent\(new CustomEvent\('sikka:drawer-toggle'/);
});

test('service worker cache is bumped and precaches map CSS', () => {
  const sw = read('public/sw.js');
  assert.match(sw, /CACHE_VERSION = 'v31'/);
  assert.match(sw, /'\/css\/leaflet\.css'/);
  assert.match(sw, /'\/css\/style\.css'/);
  assert.match(sw, /'\/css\/features\.css'/);
});
