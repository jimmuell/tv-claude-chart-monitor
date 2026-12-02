'use strict';

// The renderer's half of "Show on chart" (TVCM-57): which card is marked.
//
// At most ONE TVCM mark may exist on the chart at a time. The drawing side enforces that
// too — `chart-highlight.js` clears before it draws — but the panel has to agree, or the
// button labels lie about what is on the chart.
//
// ESM because the renderer imports it and the renderer may not load CommonJS (TVCM-46).

const { test, before } = require('node:test');
const assert = require('node:assert');
const path   = require('path');
const url    = require('url');

let cm;
before(async () => {
  cm = await import(url.pathToFileURL(path.join(__dirname, '../../src/shared/chart-mark.mjs')).href);
});

test('pressing a second card replaces the first — never two marks at once', () => {
  assert.strictEqual(cm.nextMarkState(null, 2), 2, 'nothing marked -> mark it');
  assert.strictEqual(cm.nextMarkState(0, 2), 2, 'another card -> replace');
  assert.strictEqual(cm.nextMarkState(2, 2), null, 'the same card again -> clear it');
});

test('card 0 is a real card, not an absent one', () => {
  // The bug this guards: `current ? ... : ...` treats index 0 as "nothing marked", so the
  // first pattern in the list could never be un-marked.
  assert.strictEqual(cm.nextMarkState(0, 0), null, 'pressing marked card 0 must clear');
  assert.strictEqual(cm.nextMarkState(null, 0), 0, 'marking card 0 must mark it');
});

test('a card with no candles behind it cannot be marked', () => {
  assert.strictEqual(cm.canMark({ name: 'Hammer', view: { bars: [{ time: 1, high: 2, low: 1 }] } }), true);
  for (const bad of [null, undefined, {}, { name: 'x' }, { name: 'x', view: {} },
                     { name: 'x', view: { bars: [] } }, { name: 'x', view: { bars: 'nope' } }]) {
    assert.strictEqual(cm.canMark(bad), false, JSON.stringify(bad));
  }
});
