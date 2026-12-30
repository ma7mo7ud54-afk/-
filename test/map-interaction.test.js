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

test('destination drag uses gray dotted line then blue dotted line on release', () => {
  assert.match(app, /DESTINATION_DRAG_COLOR = '#8a8f98'/);
  assert.match(app, /DESTINATION_SET_COLOR = '#2563eb'/);
  assert.match(app, /drawDestinationGuide\(session\.pos, DESTINATION_DRAG_COLOR\)/);
  assert.match(app, /drawDestinationGuide\(destPos, DESTINATION_SET_COLOR\)/);
  assert.match(app, /dashArray: '2 10'/);
  assert.match(app, /map\.dragging\.disable\(\)/);
  assert.match(app, /pointermove/);
  assert.match(app, /pointerup/);
  assert.match(css, /\.destination-pin/);
});
