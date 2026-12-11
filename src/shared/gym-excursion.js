'use strict';

/**
 * How far price went against a trade, and how far it went for it (GYM-MAX-MOVE).
 *
 * `gym_trades` says what the trade made; this says what it had to sit through to make it,
 * and what it left on the table. Three numbers, from the bars already saved in
 * `gym_trade_candles` — no new reading of the chart:
 *
 *   - **maxAdverse**  — the furthest price moved against the position while it was open;
 *   - **maxFavorable** — the furthest it moved in the position's favour;
 *   - **afterExitFavorable** — how much further it kept going the trade's way AFTER the
 *     exit, which is what turns "you closed early" from a feeling into a figure.
 *
 * **All three are positive magnitudes.** For a long, adverse means price fell below the
 * entry; for a short it means price rose above it. Reporting both as "4.25 points against
 * you" reads the same whichever side Jim was on, and a coach that made him decode a sign
 * would be a worse coach. `sideSign` is the only place direction is interpreted.
 *
 * **One-minute bars cannot say what happened inside the minute.** Jim's entry and exit fall
 * somewhere within their bars, and part of each bar happened when he was not in the trade.
 * The numbers use the whole bar — it is the best available answer — and `partialBars` says
 * so rather than letting the figure look more precise than it is.
 *
 * Pure: no SQLite, no CDP, no Electron. The caller supplies the bars.
 */

const { MES_POINT_VALUE } = require('./order-history.js');

/** +1 for a long, -1 for a short, null for anything this does not recognise. */
function sideSign(side) {
  if (side === 'long') return 1;
  if (side === 'short') return -1;
  return null;
}

/** Two decimals, so a price difference stores the way it was measured. */
function round2(n) {
  const v = Number(n);
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : null;
}

/** Nothing measurable: every figure null, with the reason attached. */
function unmeasured(reason) {
  return {
    maxAdversePts: null, maxFavorablePts: null, afterExitFavorablePts: null,
    maxAdverseDollars: null, maxFavorableDollars: null, afterExitFavorableDollars: null,
    partialBars: null, partialReason: reason,
  };
}

/**
 * The best and worst price reached while a trade was open, and how far it ran on afterwards.
 *
 * `bars` is the saved window; anything outside the trade is used only for the after-exit
 * figure. Returns every number null when the trade cannot be measured at all — a missing
 * snapshot is not a flat trade, and must never be recorded as one.
 */
function excursionFor(trade, bars, options) {
  const t = trade || {};
  const pointValue = Number(options && options.pointValue) > 0
    ? Number(options.pointValue) : MES_POINT_VALUE;

  const sign = sideSign(t.side);
  // Checked BEFORE coercion: Number(null) is 0 and 0 is finite, so a missing entry price
  // would otherwise measure every excursion against zero. The same trap cost prompt 73 a
  // day's snapshots; it is worth the extra line every time.
  if (t.avgEntry === null || t.avgEntry === undefined) {
    return unmeasured('no average entry price to measure from');
  }
  const entry = Number(t.avgEntry);
  const exit = Number(t.avgExit);
  const entryAt = Number(t.entrySeconds);
  const exitAt = Number(t.exitSeconds);
  if (sign === null) return unmeasured('side not recognised, so for and against are unknown');
  if (!Number.isFinite(entry)) return unmeasured('no average entry price to measure from');
  if (!Number.isFinite(entryAt) || !Number.isFinite(exitAt)) {
    return unmeasured('no usable entry or exit time');
  }

  const rows = (Array.isArray(bars) ? bars : [])
    .filter(b => b && Number.isFinite(Number(b.time))
                 && Number.isFinite(Number(b.high)) && Number.isFinite(Number(b.low)))
    .slice().sort((a, b) => Number(a.time) - Number(b.time));
  if (rows.length === 0) return unmeasured('no bars saved for this trade');

  // A bar belongs to the trade when any part of it falls between entry and exit. The entry
  // and exit minutes are included whole — see the note above about partial bars.
  const inTrade = rows.filter(b => {
    const open = Number(b.time);
    return open + 60 > entryAt && open <= exitAt;
  });
  if (inTrade.length === 0) {
    return unmeasured('the saved bars do not cover this trade');
  }

  let best = -Infinity, worst = Infinity;
  for (const b of inTrade) {
    const hi = Number(b.high), lo = Number(b.low);
    best = Math.max(best, sign > 0 ? hi : -lo);
    worst = Math.min(worst, sign > 0 ? lo : -hi);
  }
  const signedEntry = sign > 0 ? entry : -entry;
  const maxFavorablePts = round2(Math.max(0, best - signedEntry));
  const maxAdversePts = round2(Math.max(0, signedEntry - worst));

  // After the exit: how much further did it go the trade's way?
  const after = rows.filter(b => Number(b.time) > exitAt);
  let afterExitFavorablePts = null;
  if (after.length > 0 && Number.isFinite(exit)) {
    let run = -Infinity;
    for (const b of after) run = Math.max(run, sign > 0 ? Number(b.high) : -Number(b.low));
    afterExitFavorablePts = round2(Math.max(0, run - (sign > 0 ? exit : -exit)));
  }

  // The entry and exit minutes are only partly inside the trade unless they line up exactly.
  let partialBars = 0;
  if (entryAt % 60 !== 0) partialBars += 1;
  if (exitAt % 60 !== 0) partialBars += 1;

  const dollars = (pts) => (pts === null ? null : round2(pts * pointValue));
  return {
    maxAdversePts, maxFavorablePts, afterExitFavorablePts,
    maxAdverseDollars: dollars(maxAdversePts),
    maxFavorableDollars: dollars(maxFavorablePts),
    afterExitFavorableDollars: dollars(afterExitFavorablePts),
    partialBars,
    partialReason: partialBars > 0
      ? `${partialBars} minute bar(s) were only partly inside the trade — a 1-minute bar `
        + 'cannot say what happened within the minute'
      : null,
  };
}

/** The columns a stored excursion fills, so the insert cannot drift from the table. */
const EXCURSION_FIELDS = ['max_adverse_pts', 'max_favorable_pts', 'after_exit_favorable_pts',
  'max_adverse_dollars', 'max_favorable_dollars', 'after_exit_favorable_dollars',
  'excursion_partial_bars', 'excursion_note'];

/** One excursion flattened into the columns `gym_trades` stores it in. */
function excursionRow(result) {
  const r = result || {};
  return {
    max_adverse_pts:             r.maxAdversePts ?? null,
    max_favorable_pts:           r.maxFavorablePts ?? null,
    after_exit_favorable_pts:    r.afterExitFavorablePts ?? null,
    max_adverse_dollars:         r.maxAdverseDollars ?? null,
    max_favorable_dollars:       r.maxFavorableDollars ?? null,
    after_exit_favorable_dollars: r.afterExitFavorableDollars ?? null,
    excursion_partial_bars:      r.partialBars ?? null,
    excursion_note:              r.partialReason ?? null,
  };
}

module.exports = { sideSign, excursionFor, excursionRow, EXCURSION_FIELDS, round2 };
