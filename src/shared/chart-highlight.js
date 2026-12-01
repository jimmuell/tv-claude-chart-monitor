'use strict';

/**
 * Marking a pattern's candles on Jim's own TradingView chart.
 *
 * This is the ONE approved write to the chart. TVCM-55 forbade all of them; TVCM-56
 * carves out this single exception, because Jim asked to "see the pattern defined for
 * the setup so I can find it on the chart" and a card in the panel cannot do that.
 *
 * **Mechanism: TradingView's own drawing API, not the TA Levels indicator.** Measured on
 * Jim's chart on 2026-12-01, `activeChart()` exposes `createMultipointShape`,
 * `removeEntity`, `getAllShapes` and `getShapeById`. A two-point rectangle is exactly a
 * box from the first candle's time to the last at the pattern's high and low, in one
 * call, returning an id. The Pine indicator route cannot do it: `annotator.ts` drives
 * `setStudyInputs` with numeric slots for HORIZONTAL levels, and nothing in that
 * interface expresses a box bounded by two candle times. Adding one would mean new Pine
 * inputs, a new slot layout and a redraw of the indicator, to arrive somewhere worse.
 *
 * **The rule that matters more than the drawing.** Jim already has his own drawings on
 * that chart — an arrow and a fib retracement, read the same day. Clear must remove
 * TVCM's highlight and nothing else, ever. So every box TVCM creates is labelled with a
 * tag, and the removal sweep only ever touches shapes carrying it. `removeAllShapes()`
 * appears nowhere in this file and a test asserts it never will: it would delete his
 * work with no undo.
 *
 * The tag also survives a restart. TVCM remembers the id it created, but a crash or an
 * update forgets it — so Clear sweeps by tag as well as by id, and an orphaned
 * highlight from a previous run is still removable.
 *
 * Pure: it builds page expressions and does no I/O. The caller evaluates them over the
 * CDP connection that already exists.
 */

/** Every box TVCM draws is labelled with this, and only these are ever removed. */
const HIGHLIGHT_PREFIX = 'TVCM · ';

/** The label a highlight carries: the tag, then whatever the pattern is called. */
function highlightLabel(patternName) {
  const name = patternName === null || patternName === undefined ? '' : String(patternName);
  return `${HIGHLIGHT_PREFIX}${name}`;
}

/**
 * Whether a shape is one of TVCM's own. Deliberately strict: the tag must be at the very
 * start, so a note of Jim's that merely mentions TVCM is still his.
 */
function isTvcmShape(shape) {
  if (!shape || typeof shape !== 'object') return false;
  const text = shape.text;
  if (typeof text !== 'string') return false;
  return text.indexOf(HIGHLIGHT_PREFIX) === 0;
}

/**
 * The box a set of candles needs: first time to last, highest high to lowest low.
 *
 * A single candle is padded half a bar either side, because a rectangle of zero width is
 * invisible and a one-candle pattern is the commonest kind.
 */
function boxFor(bars, options) {
  const rows = Array.isArray(bars) ? bars.filter(Boolean) : [];
  if (rows.length === 0) return null;
  const barSeconds = Number(options && options.barSeconds) > 0 ? Number(options.barSeconds) : 60;
  const times = rows.map(b => Number(b.time));
  const high = Math.max(...rows.map(b => Number(b.high)));
  const low  = Math.min(...rows.map(b => Number(b.low)));
  let fromTime = Math.min(...times);
  let toTime   = Math.max(...times);
  if (fromTime === toTime) {
    fromTime -= barSeconds / 2;
    toTime   += barSeconds / 2;
  }
  return { fromTime, toTime, high, low };
}

/**
 * The shared preamble: find the chart, and remove every shape carrying TVCM's tag.
 *
 * Only `removeEntity` on an individually checked id — never a bulk removal — and every
 * read is wrapped, so one unreadable shape of Jim's cannot stop the sweep or take the
 * expression down with it.
 */
function clearSnippet() {
  return `
    var PREFIX = ${JSON.stringify(HIGHLIGHT_PREFIX)};
    var removed = [];
    var shapes = [];
    try { shapes = chart.getAllShapes() || []; } catch (e) { shapes = []; }
    for (var i = 0; i < shapes.length; i++) {
      var s = shapes[i];
      if (!s || !s.id) continue;
      var text = null;
      try {
        var handle = chart.getShapeById(s.id);
        var props = handle && typeof handle.getProperties === 'function' ? handle.getProperties() : null;
        text = props ? props.text : null;
      } catch (e) { continue; }
      if (typeof text !== 'string' || text.indexOf(PREFIX) !== 0) continue;
      try { chart.removeEntity(s.id); removed.push(s.id); } catch (e) {}
    }`;
}

/**
 * The page expression that draws one highlight, clearing TVCM's previous one first so
 * at most one ever exists. Returns null when there is nothing to draw.
 */
function highlightExpression(input) {
  const i = input || {};
  const box = boxFor(i.bars, { barSeconds: i.barSeconds });
  if (!box) return null;
  const label = highlightLabel(i.label);
  return `(() => {
  var out = { ok: false };
  try {
    var api = window.TradingViewApi;
    var chart = api && typeof api.activeChart === 'function' ? api.activeChart() : null;
    if (!chart) { out.error = 'TVCM-CHART-NO-CHART'; return JSON.stringify(out); }
${clearSnippet()}
    out.removed = removed;
    var points = [
      { time: ${box.fromTime}, price: ${box.high} },
      { time: ${box.toTime}, price: ${box.low} }
    ];
    out.id = chart.createMultipointShape(points, {
      shape: 'rectangle',
      text: ${JSON.stringify(label)},
      lock: true,
      disableSave: true,
      disableUndo: true,
      disableSelection: false,
      showInObjectsTree: true,
      overrides: {
        color: 'rgba(38, 166, 154, 0.95)',
        backgroundColor: 'rgba(38, 166, 154, 0.12)',
        fillBackground: true,
        linewidth: 2,
        showLabel: true,
        textColor: 'rgba(209, 212, 220, 1)',
        fontSize: 11
      }
    });
    out.ok = !!out.id;
    out.box = { fromTime: ${box.fromTime}, toTime: ${box.toTime}, high: ${box.high}, low: ${box.low} };
  } catch (err) {
    out.error = 'TVCM-CHART-DRAW-FAILED';
    out.message = String(err && err.message ? err.message : err).slice(0, 200);
  }
  return JSON.stringify(out);
})()`;
}

/** The page expression that removes TVCM's highlight and leaves every other drawing. */
function clearExpression() {
  return `(() => {
  var out = { ok: false };
  try {
    var api = window.TradingViewApi;
    var chart = api && typeof api.activeChart === 'function' ? api.activeChart() : null;
    if (!chart) { out.error = 'TVCM-CHART-NO-CHART'; return JSON.stringify(out); }
${clearSnippet()}
    out.removed = removed;
    out.ok = true;
  } catch (err) {
    out.error = 'TVCM-CHART-CLEAR-FAILED';
    out.message = String(err && err.message ? err.message : err).slice(0, 200);
  }
  return JSON.stringify(out);
})()`;
}

module.exports = {
  HIGHLIGHT_PREFIX, highlightLabel, isTvcmShape, boxFor,
  highlightExpression, clearExpression,
};
