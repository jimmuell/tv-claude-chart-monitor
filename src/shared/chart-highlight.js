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
 * **TVCM-56 said this box "does not render". That was wrong, and the mistake is worth
 * keeping written down.** The box was drawn correctly every time; Jim's TradingView window
 * was occluded behind a full-screen remote-desktop session, so its renderer was parked —
 * `document.visibilityState` "hidden" and ZERO animation frames in 600ms. The chart canvas
 * had not repainted since before the shape existed, so every screenshot showed a stale
 * frame and every marker type "failed" in exactly the same way. That identical failure was
 * the clue: a box, an arrow and a line of text do not all break the same way.
 *
 * Re-measured on 2026-12-02 with the renderer woken through CDP
 * (`Emulation.setFocusEmulationEnabled`, which does not move, raise or focus the window):
 * arrow_down, arrow_up, text, balloon, note and rectangle all render. Removing the six
 * changed 70,878 pixels. Nothing in this file needed fixing — only the conclusion about it.
 *
 * In normal use TVCM asks for a mark while Jim is looking at TVCM, so TradingView is
 * backgrounded and parked; the shape is registered immediately and paints the moment he
 * switches to the chart, which is the moment he wants to see it.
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

/**
 * Two families live under that tag (TVCM-58): the single box from a pattern CARD, and the
 * session-wide marks from "Show today's patterns". Each sweep clears only its own, or one
 * feature silently deletes the other's work.
 */
const CARD_PREFIX    = HIGHLIGHT_PREFIX + 'card · ';

/**
 * **The session marks carry an INVISIBLE ownership tag** (TVCM-63).
 *
 * A shape keeps no hidden string — an arrow exposes only text, color, arrowColor,
 * fontsize, bold, italic, showLabel, frozen and visible — so TVCM-58 had to put the tag
 * in the text that is drawn, and every one of sixty marks then read "TVCM·SPIN -2.75".
 * Jim's 2026-12-02 screenshot is mostly tag.
 *
 * Measured on his chart 2026-12-03: a zero-width character survives TradingView's
 * round-trip byte for byte. U+200B is sent and U+200B is read back. So the tag is now a
 * single zero-width space at position 0 — nothing on screen, an exact match in code, and
 * a character Jim cannot type by accident into a drawing of his own.
 *
 * Both older tags are still recognised, because marks drawn by v0.3.0-v0.3.3 are on the
 * chart right now and an orphan nobody will remove is the one outcome worse than clutter.
 */
const SESSION_MARK   = '\u200b';
const SESSION_LEGACY = 'TVCM·';
const SESSION_PREFIX = SESSION_MARK;

/** The label a card's box carries: the card tag, then whatever the pattern is called. */
function highlightLabel(patternName) {
  const name = patternName === null || patternName === undefined ? '' : String(patternName);
  return `${CARD_PREFIX}${name}`;
}

/** The text of a shape, when it has one. */
function shapeText(shape) {
  if (!shape || typeof shape !== 'object') return null;
  return typeof shape.text === 'string' ? shape.text : null;
}

/**
 * Is this the card's box? Anything in the TVCM family that is not a session mark counts,
 * which also adopts the bare "TVCM · <name>" boxes v0.2.9 drew — an orphan of one must
 * not be stranded on the chart for ever, and it was a card box.
 */
function isCardShape(shape) {
  const text = shapeText(shape);
  if (text === null) return false;
  if (isSessionShape(shape)) return false;
  return text.indexOf(HIGHLIGHT_PREFIX) === 0;
}

/** Is this one of the session-wide marks? */
function isSessionShape(shape) {
  const text = shapeText(shape);
  if (text === null) return false;
  return text.indexOf(SESSION_MARK) === 0 || text.indexOf(SESSION_LEGACY) === 0;
}

/**
 * Whether a shape is one of TVCM's own. Deliberately strict: the tag must be at the very
 * start, so a note of Jim's that merely mentions TVCM is still his.
 */
function isTvcmShape(shape) {
  if (!shape || typeof shape !== 'object') return false;
  const text = shape.text;
  if (typeof text !== 'string') return false;
  return text.indexOf(HIGHLIGHT_PREFIX) === 0 || isSessionShape(shape);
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
    var SESSION_PREFIX = ${JSON.stringify(SESSION_PREFIX)};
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
      if (text.indexOf(SESSION_PREFIX) === 0) continue;   // the session marks are not ours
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
  // async because createMultipointShape returns a PROMISE: unawaited, `out.id` became the
  // promise object, which is truthy, so `ok` was reported without the shape being
  // confirmed and the id came back as {}. tv-reader evaluates with awaitPromise.
  return `(async () => {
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
    out.id = await chart.createMultipointShape(points, {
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

/** The bar interval these candles sit on, in seconds: the median gap between them. */
function barSecondsFrom(bars) {
  const rows = Array.isArray(bars) ? bars.filter(Boolean) : [];
  const times = rows.map(b => Number(b.time)).filter(t => Number.isFinite(t)).sort((a, b) => a - b);
  const gaps = [];
  for (let i = 1; i < times.length; i++) { const g = times[i] - times[i - 1]; if (g > 0) gaps.push(g); }
  if (gaps.length === 0) return null;      // one candle, or none: not knowable, so not guessed
  gaps.sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)];   // the median, so one session gap cannot win
}

/**
 * What a pattern card asks the chart to mark: its own candles, its name, and how wide a
 * bar is. Null when the card has no candles behind it, so a button can be hidden rather
 * than drawn and then fail.
 */
function markRequestFor(pattern) {
  const view = pattern && typeof pattern === 'object' ? pattern.view : null;
  const bars = view && Array.isArray(view.bars) ? view.bars.filter(Boolean) : [];
  if (bars.length === 0) return null;
  // A one-candle pattern has no gap of its own, so the surrounding candles supply the width.
  const context = view && Array.isArray(view.chart) && view.chart.length > 1 ? view.chart : bars;
  return {
    bars,
    label: String(pattern.name || (view && view.tag) || 'pattern'),
    barSeconds: barSecondsFrom(context) || 60,
  };
}

module.exports = {
  HIGHLIGHT_PREFIX, CARD_PREFIX, SESSION_PREFIX, SESSION_MARK, SESSION_LEGACY,
  highlightLabel, isTvcmShape, isCardShape, isSessionShape, shapeText,
  boxFor, barSecondsFrom, markRequestFor,
  highlightExpression, clearExpression,
};
