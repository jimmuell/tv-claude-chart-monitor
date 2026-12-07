'use strict';

// Noticing that Jim changed the chart underneath TVCM's own drawings (TVCM-64).
//
// Every mark TVCM draws is pinned to a bar TIME and a PRICE. Change the timeframe and
// those times no longer line up with any candle; change the symbol and the prices belong
// to a different instrument. Either way the marks become a lie that outlives the chart
// they described, so the moment the identity changes TVCM's own drawings come off.
//
// The two rules worth testing hardest:
//
//   1. **A reading TVCM could not take is not a change.** CDP blips, a parked renderer
//      and a chart mid-load all answer with nothing. Treating that as "the symbol
//      changed" would wipe the marks every time the connection hiccuped.
//   2. **A clear that fails must not wedge the watcher.** The next real change still has
//      to be noticed, or one bad sweep strands stale marks for the rest of the day.

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const cw = require(path.join(__dirname, '../../src/shared/chart-watch.js'));

/** A watcher wired to stubs, with a log of everything it asked for. */
function stubbed(over) {
  const calls = { session: 0, card: 0, changes: [] };
  const watch = cw.createChartWatch({
    clearSessionMarks: async () => { calls.session += 1; },
    clearCardBox:      async () => { calls.card += 1; },
    notify:            (change) => { calls.changes.push(change); },
    ...over,
  });
  return { watch, calls };
}

// ── The first reading is a baseline, not a change ────────────────────────

test('the first reading of a chart is not a change', async () => {
  const { watch, calls } = stubbed();
  const change = await watch.see({ symbol: 'CME_MINI:MES1!', timeframe: '1' });
  assert.strictEqual(change, null);
  assert.strictEqual(calls.session, 0, 'nothing may be swept on the first look');
  assert.strictEqual(calls.card, 0);
  assert.deepStrictEqual(calls.changes, []);
});

test('reading the same chart again changes nothing', async () => {
  const { watch, calls } = stubbed();
  await watch.see({ symbol: 'CME_MINI:MES1!', timeframe: '5' });
  const change = await watch.see({ symbol: 'CME_MINI:MES1!', timeframe: '5' });
  assert.strictEqual(change, null);
  assert.strictEqual(calls.session, 0);
  assert.strictEqual(calls.card, 0);
});

// ── The three changes Jim can make ───────────────────────────────────────

test('1m to 5m is a timeframe change, and TVCM takes its own marks off', async () => {
  const { watch, calls } = stubbed();
  await watch.see({ symbol: 'CME_MINI:MES1!', timeframe: '1' });
  const change = await watch.see({ symbol: 'CME_MINI:MES1!', timeframe: '5' });

  assert.ok(change, 'the change must be reported');
  assert.strictEqual(change.timeframeChanged, true);
  assert.strictEqual(change.symbolChanged, false);
  assert.deepStrictEqual(change.from, { symbol: 'CME_MINI:MES1!', timeframe: '1' });
  assert.deepStrictEqual(change.to,   { symbol: 'CME_MINI:MES1!', timeframe: '5' });
  assert.strictEqual(calls.session, 1, 'the stale session marks must go');
  assert.strictEqual(calls.card, 1, "and so must the card's box");
  assert.deepStrictEqual(calls.changes, [change], 'the panel has to be told');
});

test('5m back to 1m is a change too', async () => {
  const { watch, calls } = stubbed();
  await watch.see({ symbol: 'CME_MINI:MES1!', timeframe: '5' });
  const change = await watch.see({ symbol: 'CME_MINI:MES1!', timeframe: '1' });
  assert.strictEqual(change.timeframeChanged, true);
  assert.strictEqual(change.to.timeframe, '1');
  assert.strictEqual(calls.session, 1);
  assert.strictEqual(calls.card, 1);
});

test('a different symbol on the same timeframe is a change', async () => {
  const { watch, calls } = stubbed();
  await watch.see({ symbol: 'CME_MINI:MES1!', timeframe: '5' });
  const change = await watch.see({ symbol: 'CME_MINI:MNQ1!', timeframe: '5' });
  assert.strictEqual(change.symbolChanged, true);
  assert.strictEqual(change.timeframeChanged, false);
  assert.strictEqual(calls.session, 1);
  assert.strictEqual(calls.card, 1);
});

test('after a change the new chart becomes the baseline', async () => {
  const { watch, calls } = stubbed();
  await watch.see({ symbol: 'CME_MINI:MES1!', timeframe: '1' });
  await watch.see({ symbol: 'CME_MINI:MES1!', timeframe: '5' });
  const again = await watch.see({ symbol: 'CME_MINI:MES1!', timeframe: '5' });
  assert.strictEqual(again, null, 'the same chart must not be swept twice');
  assert.strictEqual(calls.session, 1);
});

// ── A reading TVCM could not take is not a change ────────────────────────

test('an unreadable chart is ignored, never treated as a change', async () => {
  const { watch, calls } = stubbed();
  await watch.see({ symbol: 'CME_MINI:MES1!', timeframe: '5' });
  for (const blip of [null, undefined, {}, { symbol: '', timeframe: '' },
                      { symbol: 'CME_MINI:MES1!' }, { timeframe: '5' }, 'nope', 42]) {
    const change = await watch.see(blip);
    assert.strictEqual(change, null, `a blip must not count: ${JSON.stringify(blip)}`);
  }
  assert.strictEqual(calls.session, 0, 'a CDP hiccup must never wipe the marks');
  assert.strictEqual(calls.card, 0);
  // And the chart it last really saw is still the one it compares against.
  const change = await watch.see({ symbol: 'CME_MINI:MES1!', timeframe: '1' });
  assert.strictEqual(change.timeframeChanged, true);
  assert.deepStrictEqual(change.from, { symbol: 'CME_MINI:MES1!', timeframe: '5' });
});

test('numbers and strings describe the same timeframe', async () => {
  const { watch, calls } = stubbed();
  await watch.see({ symbol: 'CME_MINI:MES1!', timeframe: 5 });
  const change = await watch.see({ symbol: 'CME_MINI:MES1!', timeframe: '5' });
  assert.strictEqual(change, null, '5 and "5" are the same chart');
  assert.strictEqual(calls.session, 0);
});

// ── A clear that fails must not wedge the watcher ────────────────────────

test('a sweep that throws still reports the change and still moves on', async () => {
  const { watch, calls } = stubbed({
    clearSessionMarks: async () => { throw new Error('CDP went away'); },
  });
  await watch.see({ symbol: 'CME_MINI:MES1!', timeframe: '1' });
  const change = await watch.see({ symbol: 'CME_MINI:MES1!', timeframe: '5' });
  assert.ok(change, 'the panel must still be told, so it can redraw');
  assert.strictEqual(calls.card, 1, 'the other sweep must still be attempted');
  assert.deepStrictEqual(calls.changes, [change]);

  // The next real change is still noticed.
  const next = await watch.see({ symbol: 'CME_MINI:MNQ1!', timeframe: '5' });
  assert.strictEqual(next.symbolChanged, true);
});

test('a watcher with no callbacks at all still works', async () => {
  const watch = cw.createChartWatch();
  assert.strictEqual(await watch.see({ symbol: 'A', timeframe: '1' }), null);
  const change = await watch.see({ symbol: 'A', timeframe: '5' });
  assert.strictEqual(change.timeframeChanged, true);
});

// ── What the panel does about it ─────────────────────────────────────────

test('the panel redraws when the marks are up, and only re-reads when they are not', () => {
  const change = { symbolChanged: false, timeframeChanged: true };
  assert.strictEqual(cw.panelActionFor(change, true), 'redraw');
  assert.strictEqual(cw.panelActionFor(change, false), 'rescan');
  assert.strictEqual(cw.panelActionFor(null, true), 'nothing');
});
