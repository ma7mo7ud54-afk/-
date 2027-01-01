const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'public/css/style.css'), 'utf8');
const app = fs.readFileSync(path.join(root, 'public/js/app.js'), 'utf8');

test('rider map has no current-location button', () => {
  assert.doesNotMatch(html, /locateBtn|locate-btn/);
  assert.doesNotMatch(css, /locate-btn/);
  assert.doesNotMatch(app, /locateBtn/);
  assert.match(app, /locateMe\(true\)/); // automatic location on open remains
});

test('destination drag uses gray dotted line then glowing red line on release', () => {
  assert.match(app, /DESTINATION_DRAG_COLOR = '#8a8f98'/);
  assert.match(app, /DESTINATION_SET_COLOR = '#e8112d'/);
  assert.match(app, /drawDestinationGuide\(session\.pos, DESTINATION_DRAG_COLOR\)/);
  assert.match(app, /drawDestinationGuide\(destPos, DESTINATION_SET_COLOR\)/);
  assert.match(app, /dashArray: '2 10'/);
  assert.match(app, /map\.dragging\.disable\(\)/);
  assert.match(app, /pointermove/);
  assert.match(app, /pointerup/);
  assert.match(css, /\.destination-pin/);
  assert.match(css, /\.pickup-pin/);
  assert.doesNotMatch(css, /map-base-layer|map-roads-layer|map-labels-layer/); // light original map, no dark filters
  assert.doesNotMatch(app, /roadsPane|labelsPane/);
  assert.match(app, /tile\.openstreetmap\.org/);
  assert.doesNotMatch(app, /arcgisonline|World_Dark_Gray/); // Esri tiles missing at zoom 17 in Assiut
  assert.match(app, /route-glow-line/);
  assert.match(html, /route-rows/);
  assert.match(html, /ابدأ المشوار/);
});

test('GPS start pin is always visible and no numbers on the map', () => {
  assert.match(app, /gps-start-pin/);
  assert.match(app, /البداية/);
  assert.match(app, /if \(!myPos\) setPickup\(\[27\.18, 31\.18\]/);
  assert.match(css, /@keyframes gps-pulse/);
  assert.doesNotMatch(css, /route-time-badge/); // no time/distance badge on the map
  assert.doesNotMatch(app, /showRouteBadge|routeBadge|walkingBadge/);
  assert.match(app, /info\.textContent = `المسافة:/); // time/distance stay in the request card
  assert.match(css, /#ride \.leaflet-container \{ background: #eef3f0; \}/); // light map background
});

test('light original OSM map: streets and Arabic labels clear, no dark filters', () => {
  assert.match(app, /tile\.openstreetmap\.org/);
  assert.doesNotMatch(css, /hue-rotate\(195deg\)|contrast\(2000%\)|contrast\(420%\)/);
  assert.match(css, /#ride \.leaflet-control-attribution \{ background: rgba\(255,255,255,\.82\)/);
  assert.match(app, /destination-pin|setDestination/);
});
