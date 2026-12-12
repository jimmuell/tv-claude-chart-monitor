'use strict';

/**
 * The price action around a trade, so the coach can show what Jim was looking at
 * (GYM-CANDLE-SNAP).
 *
 * `gym_trades` records what happened; this records what it looked like. About thirty
 * candles before the entry through about ten after the exit — enough to see the setup
 * forming and whether the exit was early.
 *
 * Three rules, and the third is the one that stops this becoming fiction:
 *
 *   1. **Snapshot late, not at the close.** The ten candles after the exit do not exist
 *      until ten minutes have passed. `readyToSnapshot` is what decides a trade has aged
 *      enough; taking it at the moment of close would save a window that is always short.
 *   2. **Save what is there and say it is partial.** TradingView holds only the bars it has
 *      loaded, and TVCM may not scroll Jim's chart to get more. A short window is honest;
 *      an invented bar is not. Nothing here ever creates a bar.
 *   3. **The timeframe is recorded as read, never assumed.** Jim trades the 1-minute chart,
 *      but the snapshot is taken from whatever the chart is on at the time. A 5-minute
 *      window is still worth having as long as the row says it is one.
 *
 * Pure: no CDP, no SQLite, no Electron. The caller supplies the bars.
 */

/** How many candles before the entry the window reaches for. */
const BARS_BEFORE = 30;
/** How many candles after the exit the window reaches for. */
const BARS_AFTER = 10;
/** The timeframe the coach expects; anything else is saved but flagged. */
const EXPECTED_TIMEFRAME = '1';

/** A chart timeframe ("1", "5", "1D") as seconds per bar. Null when it is not a number. */
function barSeconds(timeframe) {
  const n = Number(timeframe);
  if (Number.isFinite(n) && n > 0) return n * 60;
  if (timeframe === 'D' || timeframe === '1D') return 86_400;
  return null;
}

/**
 * A "YYYY-MM-DD HH:MM:SS" **Chicago wall-clock** stamp as epoch seconds.
 *
 * The zone is worked out here rather than passed in. The first version took an offset from
 * the caller and got the sign backwards: 11:10 CT became 05:10Z instead of 17:10Z, every
 * trade landed twelve hours before the chart, and the snapshotter cheerfully stored
 * 0-bar windows saying "the chart does not reach back to this trade". It was caught by the
 * live check, not by a test, because both halves agreed with each other.
 *
 * So the conversion is done by asking the platform what Chicago called that instant and
 * correcting until it matches — no hand-rolled offset arithmetic, and DST is handled
 * because the answer is measured, not assumed.
 */
function stampToEpochSeconds(stamp) {
  if (typeof stamp !== 'string' || stamp.trim() === '') return null;
  const asUtc = Date.parse(stamp.replace(' ', 'T') + 'Z');
  if (!Number.isFinite(asUtc)) return null;
  // Guess that the stamp is UTC, see what Chicago calls that moment, and shift by the
  // difference. One correction is enough everywhere except the hour DST repeats.
  const seen = (ms) => Date.parse(new Date(ms).toLocaleString('sv-SE',
    { timeZone: 'America/Chicago' }).replace(' ', 'T') + 'Z');
  const guess = asUtc + (asUtc - seen(asUtc));
  // Refine from the GUESS, not from asUtc — correcting the guess by its own remaining
  // error is what makes the second pass a refinement rather than a reset.
  return Math.floor((guess + (asUtc - seen(guess))) / 1000);
}

/**
 * The inverse: an epoch moment as a "YYYY-MM-DD HH:MM:SS" **Chicago wall-clock** stamp.
 *
 * GYM-TAG-GUARD needs to ask whether Jim's click fell between a trade's entry and exit.
 * Those are stored as Chicago wall-clock text, so bringing the click into the same text is
 * what turns the question into a string comparison — and `YYYY-MM-DD HH:MM:SS` sorts
 * correctly as text, so no arithmetic is needed at all afterwards.
 *
 * The zone is again measured, not assumed: `sv-SE` formats as `YYYY-MM-DD HH:MM:SS`, which
 * is the stored format exactly. A round-trip test through `stampToEpochSeconds` is what
 * rules out the flipped sign that cost prompt 73 a day's snapshots.
 */
function epochToChicagoStamp(ms) {
  const at = Number(ms);
  if (ms === null || ms === undefined || !Number.isFinite(at)) return null;
  return new Date(at).toLocaleString('sv-SE', { timeZone: 'America/Chicago' });
}

/**
 * Whether a trade has aged enough for its after-candles to exist yet.
 *
 * Measured in BARS, not minutes, so it is right on any timeframe: ten bars after a
 * 5-minute exit is fifty minutes, not ten.
 */
function readyToSnapshot(exitEpochSeconds, nowEpochSeconds, timeframe, barsAfter) {
  const span = barSeconds(timeframe);
  const want = Number(barsAfter) >= 0 ? Number(barsAfter) : BARS_AFTER;
  // Checked before coercion: Number(null) is 0, which is finite, so a missing exit time
  // would otherwise read as "ready" at epoch zero and snapshot a window for nothing.
  if (exitEpochSeconds === null || exitEpochSeconds === undefined) return false;
  if (span === null || !Number.isFinite(Number(exitEpochSeconds))) return false;
  return Number(nowEpochSeconds) >= Number(exitEpochSeconds) + want * span;
}

/**
 * The candles around one trade: thirty before the entry bar through ten after the exit bar.
 *
 * Returns what the chart actually held. `partial` is true when either end was clipped, and
 * `reason` says which — a short window is honest, a fabricated bar is not.
 */
function windowFor(bars, entryEpochSeconds, exitEpochSeconds, options) {
  const o = options || {};
  const before = Number(o.barsBefore) >= 0 ? Number(o.barsBefore) : BARS_BEFORE;
  const after = Number(o.barsAfter) >= 0 ? Number(o.barsAfter) : BARS_AFTER;
  const rows = (Array.isArray(bars) ? bars : [])
    .filter(b => b && Number.isFinite(Number(b.time)))
    .slice().sort((a, b) => Number(a.time) - Number(b.time));
  const empty = { bars: [], partial: true, reason: 'no bars available', firstTime: null, lastTime: null };
  if (rows.length === 0) return empty;

  const entry = Number(entryEpochSeconds);
  const exit = Number(exitEpochSeconds);
  if (!Number.isFinite(entry) || !Number.isFinite(exit)) {
    return { ...empty, reason: 'trade has no usable entry or exit time' };
  }

  // The bar a moment falls in is the last one that opened at or before it.
  const indexAt = (t) => {
    let found = -1;
    for (let i = 0; i < rows.length; i++) { if (Number(rows[i].time) <= t) found = i; else break; }
    return found;
  };
  const entryIdx = indexAt(entry);
  const exitIdx = indexAt(exit);
  if (entryIdx < 0 || exitIdx < 0) {
    return { ...empty, reason: 'the chart does not reach back to this trade' };
  }

  const wantFrom = entryIdx - before;
  const wantTo = exitIdx + after;
  const from = Math.max(0, wantFrom);
  const to = Math.min(rows.length - 1, wantTo);
  const slice = rows.slice(from, to + 1);

  const short = [];
  if (wantFrom < 0) short.push(`${-wantFrom} bar(s) before the entry`);
  if (wantTo > rows.length - 1) short.push(`${wantTo - (rows.length - 1)} bar(s) after the exit`);

  return {
    bars: slice,
    partial: short.length > 0,
    reason: short.length > 0 ? `the chart is short ${short.join(' and ')}` : null,
    firstTime: slice.length ? Number(slice[0].time) : null,
    lastTime: slice.length ? Number(slice[slice.length - 1].time) : null,
  };
}

/**
 * Whether a window is worth writing down (GYM-CANDLE-EMPTY).
 *
 * A window with NO bars is not. `trade_key` is the snapshot table's primary key, so the
 * row would be permanent and would use up the trade's one slot for a window containing
 * nothing — and a later task that fills old windows from another data source would find
 * the slot already taken. A PARTIAL window is worth storing: some bars beat none, and it
 * carries its own reason.
 */
function worthStoring(window) {
  return !!(window && Array.isArray(window.bars) && window.bars.length > 0);
}

/**
 * Whether the chart still reaches back far enough to see a moment at all.
 *
 * Cheap enough to ask before building a window, which is what stops an unreachable trade
 * being re-examined every five seconds for the rest of the session. A time NEWER than the
 * chart is not out of reach — the chart has simply not run on yet, and it will.
 */
function withinChartReach(bars, epochSeconds) {
  const rows = (Array.isArray(bars) ? bars : []).filter(b => b && Number.isFinite(Number(b.time)));
  if (rows.length === 0) return false;
  if (epochSeconds === null || epochSeconds === undefined) return false;
  const t = Number(epochSeconds);
  if (!Number.isFinite(t)) return false;
  let oldest = Number(rows[0].time);
  for (const b of rows) { const v = Number(b.time); if (v < oldest) oldest = v; }
  return t >= oldest;
}

/** Only the fields a stored bar needs, so a snapshot cannot carry anything unexpected. */
function slimBar(b) {
  return {
    time: Number(b.time), open: Number(b.open), high: Number(b.high),
    low: Number(b.low), close: Number(b.close),
    volume: b.volume === null || b.volume === undefined ? null : Number(b.volume),
  };
}

/** The row to store for one trade's snapshot, flagging a timeframe the coach did not expect. */
function snapshotRow(tradeKey, timeframe, window) {
  const w = window || {};
  const bars = (w.bars || []).map(slimBar);
  return {
    trade_key:      String(tradeKey),
    timeframe:      timeframe === null || timeframe === undefined ? null : String(timeframe),
    expected_timeframe: String(timeframe) === EXPECTED_TIMEFRAME ? 1 : 0,
    first_bar_time: bars.length ? bars[0].time : null,
    last_bar_time:  bars.length ? bars[bars.length - 1].time : null,
    bar_count:      bars.length,
    partial:        w.partial ? 1 : 0,
    partial_reason: w.reason || null,
    bars_json:      JSON.stringify(bars),
  };
}

module.exports = {
  BARS_BEFORE, BARS_AFTER, EXPECTED_TIMEFRAME,
  barSeconds, stampToEpochSeconds, epochToChicagoStamp, readyToSnapshot, windowFor, slimBar, snapshotRow,
  worthStoring, withinChartReach,
};
