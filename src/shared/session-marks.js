'use strict';

/**
 * Putting a whole session's patterns on Jim's chart at once (TVCM-58).
 *
 * `session-patterns.js` finds the patterns; this file draws them. Measured on Jim's real
 * 1-minute session, the scan found **309 hits across 396 bars**, so three things decide
 * whether this is useful or unusable:
 *
 *   - **the filter** — by pattern name and by direction, so he can study one thing;
 *   - **the cap** — 60 marks, newest first, with the panel saying how many were left out;
 *   - **the refresh** — bars keep closing while the marks are up, and redrawing all 60
 *     every minute makes the chart flash.
 *
 * The refresh is the subtle one. Each mark has a KEY — its time, its pattern, and whether
 * its outcome has settled — and the draw expression applies only the differences: create
 * what is missing, remove what is no longer wanted, leave the rest untouched. The settled
 * flag is in the key on purpose, so a mark that was "3WS …" is replaced once its number
 * arrives, instead of being stuck pending for ever.
 *
 * Every mark is tagged `TVCM · session · ` and the sweep only ever touches that tag, so it
 * cannot remove Jim's own drawings and cannot remove the card's own box either
 * (`chart-highlight.js` owns `TVCM · card · `). `removeAllShapes` appears nowhere, and a
 * test asserts it never will.
 *
 * Pure: it builds page expressions and does no I/O.
 */

const { SESSION_PREFIX } = require('./chart-highlight.js');

/** How many marks the chart can carry before it stops being readable. */
const DEFAULT_CAP = 60;

/** Bullish marks are green and sit under the candles; bearish are red and sit above. */
const BULL_COLOR = '#26a69a';
const BEAR_COLOR = '#ef5350';

/** The short name and the outcome, or "…" while it is still open. */
function markLabel(hit) {
  const short = (hit && hit.short) || 'PAT';
  const o = hit && hit.outcome;
  if (!o || o.pending || !Number.isFinite(Number(o.netAfter))) return `${short} …`;
  const n = Number(o.netAfter);
  return `${short} ${n >= 0 ? '+' : '-'}${Math.abs(n).toFixed(2)}`;
}

/** The full text a session mark carries on the chart, tag and all. */
function markText(hit) {
  return `${SESSION_PREFIX}${markLabel(hit)}`;
}

/** Whether this hit's outcome is still open. */
function isPending(hit) {
  const o = hit && hit.outcome;
  return !o || o.pending === true || !Number.isFinite(Number(o.netAfter));
}

/**
 * What identifies a mark across refreshes: when it happened, which pattern it is, and
 * whether it has settled. The settled flag matters — without it a mark drawn while pending
 * would keep its "…" label for the rest of the day.
 */
function markKey(hit) {
  if (!hit) return null;
  return `${Number(hit.endTime)}|${hit.short || hit.tag}|${isPending(hit) ? 'p' : 's'}`;
}

/** The same key, read back off a shape already on the chart. */
function keyOfShape(shape) {
  if (!shape || typeof shape !== 'object') return null;
  const text = typeof shape.text === 'string' ? shape.text : null;
  if (text === null || text.indexOf(SESSION_PREFIX) !== 0) return null;
  const points = Array.isArray(shape.points) ? shape.points : null;
  if (!points || !points.length || !Number.isFinite(Number(points[0].time))) return null;
  const label = text.slice(SESSION_PREFIX.length);
  const short = label.split(' ')[0];
  const pending = /…\s*$/.test(label);
  return `${Number(points[0].time)}|${short}|${pending ? 'p' : 's'}`;
}

/**
 * Which hits actually get drawn: the filter, then the cap.
 *
 * `tags` empty or absent means every pattern; `signals` absent means both directions, but
 * an EMPTY array means neither — turning both toggles off must show nothing rather than
 * quietly showing everything. The cap keeps the newest, because the patterns Jim is still
 * learning from are the ones he just watched form.
 */
function selectMarks(hits, options) {
  const opts = options || {};
  const cap = Number(opts.cap) > 0 ? Math.floor(Number(opts.cap)) : DEFAULT_CAP;
  const rows = (Array.isArray(hits) ? hits : []).filter(Boolean);

  const tags = Array.isArray(opts.tags) && opts.tags.length ? new Set(opts.tags) : null;
  const signals = Array.isArray(opts.signals) ? new Set(opts.signals) : null;

  const matched = rows.filter(h =>
    (!tags || tags.has(h.tag)) && (!signals || signals.has(h.signal)));

  const sorted = matched.slice().sort((a, b) => Number(a.endTime) - Number(b.endTime));
  const shown = sorted.length > cap ? sorted.slice(sorted.length - cap) : sorted;
  const capped = sorted.length > cap;
  return {
    shown, total: sorted.length, capped, cap,
    note: capped ? `showing ${shown.length} of ${sorted.length} — filter to see more` : null,
  };
}

/** Where a mark sits and which way it points: under the low, or over the high. */
function markSpec(hit) {
  const bearish = hit.signal === 'bearish';
  return {
    key:   markKey(hit),
    time:  Number(hit.endTime),
    price: bearish ? Number(hit.high) : Number(hit.low),
    shape: bearish ? 'arrow_down' : 'arrow_up',
    text:  markText(hit),
    color: bearish ? BEAR_COLOR : BULL_COLOR,
  };
}

/** The shared preamble: read every session mark already on the chart, with its key. */
function existingSnippet() {
  return `
    var SESSION_PREFIX = ${JSON.stringify(SESSION_PREFIX)};
    var have = {};
    var removed = [];
    var shapes = [];
    try { shapes = chart.getAllShapes() || []; } catch (e) { shapes = []; }
    for (var i = 0; i < shapes.length; i++) {
      var s = shapes[i];
      if (!s || !s.id) continue;
      var text = null, pts = null;
      try {
        var handle = chart.getShapeById(s.id);
        var props = handle && typeof handle.getProperties === 'function' ? handle.getProperties() : null;
        text = props ? props.text : null;
        pts = handle && typeof handle.getPoints === 'function' ? handle.getPoints() : null;
      } catch (e) { continue; }
      if (typeof text !== 'string' || text.indexOf(SESSION_PREFIX) !== 0) continue;
      if (!pts || !pts.length) continue;
      var label = text.slice(SESSION_PREFIX.length);
      var key = String(pts[0].time) + '|' + label.split(' ')[0] + '|' + (/\\u2026\\s*$/.test(label) ? 'p' : 's');
      have[key] = s.id;
    }`;
}

/**
 * The page expression that makes the chart match `hits` exactly.
 *
 * A DIFF, not a redraw: marks already correct are left alone, so new bars closing while
 * the set is shown do not make the whole chart flash. An empty `hits` is therefore also
 * the clear — everything wanted is nothing, so every session mark goes.
 */
function sessionMarksExpression(hits) {
  const specs = (Array.isArray(hits) ? hits : []).filter(Boolean).map(markSpec);
  return `(async () => {
  var out = { ok: false, created: [], removed: [], kept: 0 };
  try {
    var api = window.TradingViewApi;
    var chart = api && typeof api.activeChart === 'function' ? api.activeChart() : null;
    if (!chart) { out.error = 'TVCM-CHART-NO-CHART'; return JSON.stringify(out); }
${existingSnippet()}
    var WANT = ${JSON.stringify(specs)};
    var wanted = {};
    for (var w = 0; w < WANT.length; w++) wanted[WANT[w].key] = true;

    // Anything on the chart that is no longer wanted goes.
    for (var k in have) {
      if (wanted[k]) { out.kept++; continue; }
      try { chart.removeEntity(have[k]); out.removed.push(have[k]); } catch (e) {}
      delete have[k];
    }
    // Anything wanted that is not already there is drawn.
    for (var j = 0; j < WANT.length; j++) {
      var spec = WANT[j];
      if (have[spec.key]) continue;
      try {
        var id = await chart.createShape({ time: spec.time, price: spec.price }, {
          shape: spec.shape,
          text: spec.text,
          lock: true, disableSave: true, disableUndo: true, showInObjectsTree: true,
          overrides: {
            color: spec.color, backgroundColor: spec.color,
            textcolor: spec.color, fontsize: 10, bold: false
          }
        });
        if (id) out.created.push(id);
      } catch (e) { /* one mark that will not draw must not lose the other 59 */ }
    }
    out.ok = true;
  } catch (err) {
    out.error = 'TVCM-SESSION-DRAW-FAILED';
    out.message = String(err && err.message ? err.message : err).slice(0, 200);
  }
  return JSON.stringify(out);
})()`;
}

/** The page expression that removes every session mark and nothing else. */
function clearSessionExpression() {
  return `(() => {
  var out = { ok: false, removed: [] };
  try {
    var api = window.TradingViewApi;
    var chart = api && typeof api.activeChart === 'function' ? api.activeChart() : null;
    if (!chart) { out.error = 'TVCM-CHART-NO-CHART'; return JSON.stringify(out); }
${existingSnippet()}
    for (var k in have) {
      try { chart.removeEntity(have[k]); out.removed.push(have[k]); } catch (e) {}
    }
    out.ok = true;
  } catch (err) {
    out.error = 'TVCM-SESSION-CLEAR-FAILED';
    out.message = String(err && err.message ? err.message : err).slice(0, 200);
  }
  return JSON.stringify(out);
})()`;
}

module.exports = {
  DEFAULT_CAP, BULL_COLOR, BEAR_COLOR,
  markLabel, markText, markKey, keyOfShape, isPending, selectMarks, markSpec,
  sessionMarksExpression, clearSessionExpression,
};
