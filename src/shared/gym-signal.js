'use strict';

/**
 * Reading the AYN indicator's Buy/Sell labels, and comparing one reading with the record
 * (GYM-SIGNAL-STORE).
 *
 * Jim wants a live forward test of a closed-source indicator whose own author says it can
 * repaint. We cannot read its code, so the only evidence available is: write down what it
 * said the first moment it said it, and log every later disagreement with that.
 *
 * Two rules govern this file.
 *   1. **The store is the record, not the chart.** Only 50 label slots exist and a chart
 *      reload re-creates them, so a label missing from a reading is a FACT TO LOG, never a
 *      reason to change what was already written down.
 *   2. **A failed read is "no reading", never "no signals".** If the study is gone or
 *      TradingView's internals moved, nothing is stored and nothing is marked vanished —
 *      the failure is carried out so the app can say it cannot see.
 *
 * CommonJS, because the main process loads it with require() through sharedModule().
 */

/** `graphics()._indexes` parks an erased label's slot at this, not at a real bar. */
const DEAD_SLOT = -2000000;

/** The four ways a stored label can disagree with a later reading, plus its return. */
const CHANGE_KINDS = ['VANISHED', 'REAPPEARED', 'SIDE_CHANGED', 'PRICE_CHANGED', 'LATE_OLDER_BAR'];

/**
 * The page expression TVCM evaluates over CDP. The route is the one prompt 100 proved:
 * the study's own graphics hold the labels, and `_indexes` turns a label's slot into a bar.
 *
 * It only reads. Nothing here clicks, sets an input or touches an order.
 */
const READ_EXPR = `
(() => {
  const safe = (fn, d) => { try { return fn(); } catch (e) { return d; } };
  try {
    const api = window.TradingViewApi;
    const chart = api && api.activeChart && api.activeChart();
    if (!chart) return JSON.stringify({ ok: false, error: 'no active chart' });
    const listed = (safe(() => chart.getAllStudies(), []) || [])
      .find(s => /ayn/i.test(String(s && s.name || '')));
    if (!listed) return JSON.stringify({ ok: false, error: 'AYN study not on this chart' });
    const study = safe(() => chart.getStudyById(listed.id)._study, null);
    if (!study) return JSON.stringify({ ok: false, error: 'study model unreadable' });
    const g = safe(() => study.graphics(), null);
    const indexes = (g && g._indexes) || null;
    const groups = safe(() => g.dwglabels().get('labels'), null);
    const bucket = groups ? [...groups.values()][0] : null;
    const byId = bucket && bucket._primitivesDataById;
    if (!indexes || !byId) return JSON.stringify({ ok: false, error: 'label collection moved' });
    const bars = safe(() => chart.getSeries().data().m_bars, null);
    const timeAt = (i) => { const v = safe(() => bars.valueAt(i), null); return v ? v[0] : null; };
    const labels = [];
    for (const l of byId.values()) {
      const barIndex = indexes[l.x];
      if (typeof barIndex !== 'number' || barIndex <= ${DEAD_SLOT}) continue;
      const barTime = timeAt(barIndex);
      if (!barTime) continue;
      labels.push({ id: l.id, slot: l.x, barIndex, barTime,
                    text: String(l.t == null ? '' : l.t), style: l.st, yLoc: l.yl });
    }
    return JSON.stringify({
      ok: true,
      symbol: safe(() => chart.symbol(), null),
      resolution: safe(() => String(chart.resolution()), null),
      lastBarTime: safe(() => timeAt(bars.last().index), null),
      labels,
    });
  } catch (e) {
    return JSON.stringify({ ok: false, error: 'read threw: ' + String(e).slice(0, 120) });
  }
})()
`;

/** A number, or null — a price we could not read is not a zero. */
function measured(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * One label read as a side and a price.
 *
 * The side is stated three times on the chart — in the text, in the arrow (`lup`/`ldn`) and
 * in which side of the bar it sits (`bl`/`ab`). They must agree: if they do not, one of them
 * is wrong and we do not get to choose which, so the label is refused rather than guessed.
 */
function readLabel(label) {
  const l = label || {};
  const text = String(l.text == null ? '' : l.text);
  const m = /^(Buy|Sell)@\s*([\d.]+)\s*$/i.exec(text.replace(/\s+/g, ' ').trim());
  if (!m) return { ok: false, reason: `text not a signal: ${JSON.stringify(text.slice(0, 40))}` };
  const fromText = m[1].toUpperCase();
  const price = measured(m[2]);
  if (price === null) return { ok: false, reason: 'no price in the label' };

  const fromStyle = l.style === 'lup' ? 'BUY' : l.style === 'ldn' ? 'SELL' : null;
  const fromLoc   = l.yLoc === 'bl' ? 'BUY' : l.yLoc === 'ab' ? 'SELL' : null;
  if (fromStyle === null || fromLoc === null) {
    return { ok: false, reason: `unknown style/position: ${l.style}/${l.yLoc}` };
  }
  if (fromStyle !== fromText || fromLoc !== fromText) {
    return { ok: false,
             reason: `the label's three readings disagree: text ${fromText}, ` +
                     `arrow ${fromStyle}, position ${fromLoc}` };
  }
  return { ok: true, side: fromText, price };
}

/** How a signal is named in a change log line. */
function describe(side, price) {
  return `${side}@${price}`;
}

/**
 * Compares one reading against the rows already stored, and says what to write.
 *
 * Returns `inserts` (labels never seen before), `changes` (everything that disagrees with
 * the record), `refused` (labels that contradicted themselves) and `seen` (the bar times
 * this reading carried, so the caller can touch their last_seen_at). It writes nothing
 * itself — the caller owns the database, this owns the rules.
 */
function compare(input) {
  const i = input || {};
  const reading = i.reading;
  const seenAt = measured(i.seenAt) ?? 0;
  const blank = { inserts: [], changes: [], refused: [], seen: [], vanished: [] };

  if (!reading || reading.ok !== true || !Array.isArray(reading.labels)) {
    // No reading at all. Nothing is stored and NOTHING is marked vanished: we did not look,
    // which is a different fact from "the chart had no labels".
    return { ...blank, ok: false,
             failure: (reading && reading.error) || 'the chart could not be read' };
  }

  const symbol = reading.symbol || null;
  const resolution = reading.resolution === null || reading.resolution === undefined
    ? null : String(reading.resolution);
  // Only rows for the same symbol AND timeframe are this reading's business: the same bar
  // time on a 5-minute chart is a different signal entirely.
  const mine = (i.stored || []).filter(r => r && r.symbol === symbol
                                         && String(r.resolution) === String(resolution));
  const byBar = new Map(mine.map(r => [Number(r.bar_time), r]));
  const newestStored = mine.reduce((max, r) => Math.max(max, Number(r.bar_time) || 0), 0);

  const out = { ...blank, ok: true, failure: null, symbol, resolution, seenAt };
  const seenBars = new Set();

  for (const label of reading.labels) {
    const read = readLabel(label);
    if (!read.ok) { out.refused.push({ label, reason: read.reason }); continue; }
    const barTime = measured(label.barTime);
    if (barTime === null) {
      out.refused.push({ label, reason: 'no bar time' });
      continue;
    }
    seenBars.add(barTime);
    const known = byBar.get(barTime);

    if (!known) {
      out.inserts.push({
        symbol, resolution, bar_time: barTime, side: read.side, price: read.price,
        label_id: measured(label.id), first_seen_at: seenAt, last_seen_at: seenAt,
        // A bar is closed once its own minute has elapsed; a label on a forming bar is
        // provisional, and knowing which it was when we first saw it is the whole point.
        bar_closed_at_first_seen: barClosed(barTime, resolution, seenAt) ? 1 : 0,
        status: 'live',
      });
      // A label that turns up on a bar OLDER than the newest one already recorded is the
      // repaint this exercise is hunting: the indicator changed its mind about the past.
      if (newestStored > 0 && barTime < newestStored) {
        out.changes.push({ symbol, resolution, bar_time: barTime, seen_at: seenAt,
                           kind: 'LATE_OLDER_BAR', old: null,
                           new: describe(read.side, read.price) });
      }
      continue;
    }

    if (known.status === 'vanished') {
      out.changes.push({ symbol, resolution, bar_time: barTime, seen_at: seenAt,
                         kind: 'REAPPEARED', old: null, new: describe(read.side, read.price) });
    }
    if (String(known.side) !== read.side) {
      out.changes.push({ symbol, resolution, bar_time: barTime, seen_at: seenAt,
                         kind: 'SIDE_CHANGED', old: String(known.side), new: read.side });
    }
    if (measured(known.price) !== read.price) {
      out.changes.push({ symbol, resolution, bar_time: barTime, seen_at: seenAt,
                         kind: 'PRICE_CHANGED', old: String(measured(known.price)),
                         new: String(read.price) });
    }
  }

  // Anything on record that this reading did not carry has gone from the chart. It stays in
  // the store — only its status changes, and the disappearance is logged.
  for (const r of mine) {
    const barTime = Number(r.bar_time);
    if (seenBars.has(barTime) || r.status !== 'live') continue;
    out.vanished.push(barTime);
    out.changes.push({ symbol, resolution, bar_time: barTime, seen_at: seenAt,
                       kind: 'VANISHED', old: describe(r.side, measured(r.price)), new: null });
  }

  out.seen = [...seenBars].sort((a, b) => a - b);
  return out;
}

/** Minutes per bar for the timeframes this watch runs on; null for anything else. */
function barSeconds(resolution) {
  const n = Number(resolution);
  return Number.isFinite(n) && n > 0 ? n * 60 : null;
}

/** Whether a bar had already closed when we looked — unknown timeframes count as open. */
function barClosed(barTime, resolution, seenAt) {
  const secs = barSeconds(resolution);
  if (secs === null) return false;
  return seenAt >= barTime + secs;
}

module.exports = {
  DEAD_SLOT, CHANGE_KINDS, READ_EXPR,
  readLabel, compare, barClosed,
};
