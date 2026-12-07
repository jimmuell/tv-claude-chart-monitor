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

const { SESSION_PREFIX, SESSION_MARK, SESSION_LEGACY } = require('./chart-highlight.js');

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

/**
 * The text a session mark carries: the invisible ownership tag, then the label.
 *
 * The tag is a zero-width space (TVCM-63) — it is in the string so a sweep can prove the
 * mark is TVCM's, and it is not on the chart because it has no width.
 */
function markText(markOrHit) {
  const label = typeof markOrHit.label === 'string' ? markOrHit.label : markLabel(markOrHit);
  return `${SESSION_MARK}${label}`;
}

/** Two decimals, so a price survives the trip to the chart and back unchanged. */
function round2(n) { return Math.round(Number(n) * 100) / 100; }

/**
 * What identifies a drawn mark: where it is and what it says.
 *
 * Position is in the key as well as text because a mark's LEVEL changes when a neighbour
 * appears — the stack has to restack — and a restacked mark must be redrawn rather than
 * left at its old height.
 */
function specKey(spec) {
  return `${Number(spec.time)}|${round2(spec.price)}|${spec.text}`;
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
  if (text === null) return null;
  if (text.indexOf(SESSION_MARK) !== 0 && text.indexOf(SESSION_LEGACY) !== 0) return null;
  const points = Array.isArray(shape.points) ? shape.points : null;
  if (!points || !points.length || !Number.isFinite(Number(points[0].time))) return null;
  return `${Number(points[0].time)}|${round2(points[0].price)}|${text}`;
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


// ---------------------------------------------------------------------------
// TVCM-63 — one mark per candle, stacked so nothing overlaps
// ---------------------------------------------------------------------------

/** The least clearance any two marks on a level need, in bars, however short their labels. */
const DEFAULT_COLLISION_BARS = 4;
/** How many vertical levels the stack can use before it has to reuse one. */
const DEFAULT_LEVELS = 4;
/**
 * Roughly how many bars wide one character of label is.
 *
 * This is what the first attempt got wrong. A fixed clearance treats "HM -4.00" and
 * "3BC -0.50 · SPIN -0.50 · SS -0.50" as equally wide, so on Jim's 1-minute chart the
 * grouped labels still ran into each other even though every mark had its own position.
 * Clearance has to scale with the text.
 */
const DEFAULT_CHAR_BARS = 0.45;

/**
 * How tall one level of the stack is, in PIXELS. A 10px label plus the room it needs not
 * to touch the one above it.
 */
const LEVEL_PIXELS = 18;
/** At most this much of the chart's height may be given over to the stack. */
const MAX_STACK_SHARE = 0.22;
/** However tall the pane, the stack stops here — past this it is clutter, not a staircase. */
const MAX_LEVELS = 8;

/**
 * How far apart to stack marks, and how many levels to use (TVCM-64).
 *
 * The step used to be the median RANGE of the patterns found. That reads as sensible and
 * is not: it scales with the TIMEFRAME, while the price window on screen does not. On
 * Jim's 1-minute chart the rule gave about 2.5 points a level and looked right. On the
 * same instrument at 5 minutes it gave 13.75, so four levels reached 55 points from the
 * candle against a visible window 65 points tall — measured 2026-12-06, **14 of the 18
 * marks inside the visible window were drawn off the top or the bottom of it.**
 *
 * "Two labels do not overlap" is a statement about pixels, so the step is a fixed number
 * of pixels converted into points through the window the chart is actually showing. That
 * is the same gap at 1 minute, at 5 minutes, and on an instrument that trades in cents.
 *
 * When the chart will not say how tall it is — a parked renderer, a read that failed —
 * the old rule is used unchanged, because a worse stack is better than no marks.
 */
function stackPlanFor(input) {
  const i = input || {};
  const range  = Number(i.visiblePriceRange);
  const pixels = Number(i.panePixels);
  if (!Number.isFinite(range) || range <= 0 || !Number.isFinite(pixels) || pixels <= 0) {
    const median = Number(i.medianBarRange);
    return {
      priceStep: Math.max(0.25, Number.isFinite(median) && median > 0 ? median : 0),
      levels: DEFAULT_LEVELS,
    };
  }
  const pointsPerPixel = range / pixels;
  const levels = Math.max(2, Math.min(MAX_LEVELS,
    Math.floor((pixels * MAX_STACK_SHARE) / LEVEL_PIXELS)));
  return { priceStep: Math.max(0.25, LEVEL_PIXELS * pointsPerPixel), levels };
}

/** One pattern's piece of a shared label: "SPIN -2.75", or the full name on request. */
function hitLabel(hit, fullNames) {
  const name = fullNames ? (hit.title || hit.short || hit.tag) : (hit.short || hit.tag);
  const o = hit && hit.outcome;
  if (!o || o.pending || !Number.isFinite(Number(o.netAfter))) return `${name} \u2026`;
  const n = Number(o.netAfter);
  return `${name} ${n >= 0 ? '+' : '-'}${Math.abs(n).toFixed(2)}`;
}

/**
 * Everything that happened on one candle, on one side, as a single mark.
 *
 * Two patterns on the same bar used to be two arrows at the same point with two labels
 * printed over each other. They are one arrow now, and the label lists both.
 */
function groupHits(hits, fullNames) {
  const byKey = new Map();
  for (const h of (Array.isArray(hits) ? hits : []).filter(Boolean)) {
    const bearish = h.signal === 'bearish';
    const key = `${Number(h.endTime)}|${bearish ? 'd' : 'u'}`;
    let g = byKey.get(key);
    if (!g) {
      g = { time: Number(h.endTime), signal: bearish ? 'bearish' : 'bullish',
            shape: bearish ? 'arrow_down' : 'arrow_up',
            color: bearish ? BEAR_COLOR : BULL_COLOR,
            high: Number(h.high), low: Number(h.low), hits: [] };
      byKey.set(key, g);
    }
    g.hits.push(h);
    if (Number.isFinite(Number(h.high))) g.high = Math.max(g.high, Number(h.high));
    if (Number.isFinite(Number(h.low)))  g.low  = Math.min(g.low,  Number(h.low));
  }
  const out = [...byKey.values()].sort((a, b) => a.time - b.time);
  for (const g of out) {
    g.hits.sort((a, b) => String(a.short || '').localeCompare(String(b.short || '')));
    g.label = g.hits.map(h => hitLabel(h, fullNames)).join(' \u00b7 ');
  }
  return out;
}

/**
 * Push marks that would sit on top of each other apart, vertically.
 *
 * Each side stacks on its own, because a bullish mark under a candle and a bearish mark
 * over it cannot collide. Within a side, marks closer together than `collisionBars` step
 * out to the next level and the levels cycle, so a long run of patterns reads as a
 * staircase rather than a blot.
 */
function stackMarks(groups, options) {
  const opts = options || {};
  const barSeconds = Number(opts.barSeconds) > 0 ? Number(opts.barSeconds) : 60;
  const step = Number(opts.priceStep) > 0 ? Number(opts.priceStep) : 1;
  const floorBars = Number(opts.collisionBars) >= 0 ? Number(opts.collisionBars) : DEFAULT_COLLISION_BARS;
  const charBars = Number(opts.charBars) > 0 ? Number(opts.charBars) : DEFAULT_CHAR_BARS;
  const levels = Number(opts.levels) > 0 ? Math.floor(Number(opts.levels)) : DEFAULT_LEVELS;

  /** How much room this mark's label needs to its right, in seconds. */
  const widthOf = (g) => Math.max(floorBars, Math.ceil(String(g.label || '').length * charBars)) * barSeconds;

  // One occupancy record per level, per side: the last mark placed there.
  const lastAt = { bullish: new Array(levels).fill(null), bearish: new Array(levels).fill(null) };

  for (const g of groups) {
    const lane = lastAt[g.signal];
    // The lowest level whose last occupant's label has finished before this mark starts.
    let level = lane.findIndex(prev => prev === null || g.time - prev.time >= widthOf(prev));
    if (level === -1) {
      // Every level is still busy: reuse the one whose occupant is oldest, which is the
      // least bad answer and keeps the stack from growing without limit.
      let oldest = 0;
      for (let i = 1; i < levels; i++) if (lane[i].time < lane[oldest].time) oldest = i;
      level = oldest;
    }
    g.level = level;
    // Bullish marks hang below the low and march downward; bearish sit above the high and
    // march upward. Either way the stack moves AWAY from the candles, never through them.
    g.price = g.signal === 'bearish'
      ? g.high + step * (g.level + 1)
      : g.low  - step * (g.level + 1);
    lane[level] = g;
  }
  return groups;
}

/**
 * The marks to draw: filter the patterns, group them onto candles, cap the MARKS (not the
 * patterns — grouping is what lets a busy chart stay under the cap), then stack them.
 */
function buildMarks(hits, options) {
  const opts = options || {};
  const cap = Number(opts.cap) > 0 ? Math.floor(Number(opts.cap)) : DEFAULT_CAP;
  const matched = selectMarks(hits, { tags: opts.tags, signals: opts.signals, cap: Infinity }).shown;
  const grouped = groupHits(matched, !!opts.fullNames);
  const shown = grouped.length > cap ? grouped.slice(grouped.length - cap) : grouped;
  const capped = grouped.length > cap;
  stackMarks(shown, opts);
  return {
    marks: shown,
    totalMarks: grouped.length,
    totalPatterns: matched.length,
    capped, cap,
    note: capped ? `showing ${shown.length} of ${grouped.length} marks — filter to see more` : null,
  };
}

/** One grouped, stacked mark turned into what the page expression needs. */
function markSpec(mark) {
  const bearish = mark.signal === 'bearish';
  const spec = {
    time:  Number(mark.time ?? mark.endTime),
    price: round2(Number.isFinite(Number(mark.price))
      ? Number(mark.price)
      : (bearish ? Number(mark.high) : Number(mark.low))),
    shape: mark.shape || (bearish ? 'arrow_down' : 'arrow_up'),
    text:  markText(mark),
    color: mark.color || (bearish ? BEAR_COLOR : BULL_COLOR),
  };
  spec.key = specKey(spec);
  return spec;
}

/** The shared preamble: read every session mark already on the chart, with its key. */
function existingSnippet() {
  return `
    var SESSION_MARK = ${JSON.stringify(SESSION_MARK)};
    var SESSION_LEGACY = ${JSON.stringify(SESSION_LEGACY)};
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
      if (typeof text !== 'string') continue;
      if (text.indexOf(SESSION_MARK) !== 0 && text.indexOf(SESSION_LEGACY) !== 0) continue;
      if (!pts || !pts.length) continue;
      var price = Math.round(Number(pts[0].price) * 100) / 100;
      var key = String(pts[0].time) + '|' + String(price) + '|' + text;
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
  DEFAULT_CAP, BULL_COLOR, BEAR_COLOR, DEFAULT_COLLISION_BARS, DEFAULT_LEVELS, DEFAULT_CHAR_BARS,
  LEVEL_PIXELS, MAX_STACK_SHARE, MAX_LEVELS, stackPlanFor,
  hitLabel, groupHits, stackMarks, buildMarks,
  markLabel, markText, markKey, specKey, round2, keyOfShape, isPending, selectMarks, markSpec,
  sessionMarksExpression, clearSessionExpression,
};
