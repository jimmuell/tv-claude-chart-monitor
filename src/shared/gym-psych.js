'use strict';

/**
 * The costly habits in the trade record (GYM-PSYCH-CALC).
 *
 * **These are facts, not judgements.** Each flag carries the rule it fired on, the number
 * that fired it, and what it cost in dollars. Nothing here says Jim traded badly; it says
 * "this happened, and here is the arithmetic". The coaching words come later.
 *
 * **No flag on data nobody measured.** A trade with no after-exit figure is not a trade that
 * left nothing on the table — it is a trade nobody looked at. Silence is the only honest
 * answer, and every rule checks for it before it coerces anything (`Number(null)` is 0, which
 * has already cost this project three separate defects).
 *
 * **Every threshold is in one object.** What counts as "early", "soon after" or "oversized"
 * is Jim's to change; none of it is buried in an `if`.
 *
 * Pure: no SQLite, no Electron. The caller supplies the trades.
 */

const { stampToEpochSeconds } = require('./gym-candles.js');

/** Bumped whenever a rule changes, so stored flags can be told apart from recomputed ones. */
// 2: GYM-REENTRY-RULE renamed REVENGE to QUICK_REENTRY and stopped counting stop-and-
// reverse flips, so stored flags are recomputed once rather than keeping the old name.
const RULE_VERSION = 2;

const EARLY_EXIT        = 'EARLY_EXIT';
const CUT_THEN_REVERSED = 'CUT_THEN_REVERSED';
const QUICK_REENTRY     = 'QUICK_REENTRY';
const OVERSIZE          = 'OVERSIZE';
const FLAGS = [EARLY_EXIT, CUT_THEN_REVERSED, QUICK_REENTRY, OVERSIZE];

/** Everything that decides whether a habit fired. Change these, not the code. */
const DEFAULT_THRESHOLDS = {
  /** Points left on the table after a by-hand exit before it counts as early. */
  earlyExitPts: 4.0,
  /** Minutes after a loss within which the next entry counts as a quick re-entry. */
  quickReentryMinutes: 5,
  /** How many times the recent median size counts as oversized. */
  oversizeMultiple: 2,
  /** How many previous trades set that median. */
  oversizeLookback: 20,
  /** Below this many previous trades, size is not judged at all. */
  oversizeMinPrior: 10,
  /** Dollars per point per contract (MES). */
  pointValue: 5,
};

/**
 * Stops that were moved while a trade was open — **not measurable today**, and deliberately
 * not guessed. TVCM records a fill's order type, never an order modification: by the time
 * the trade closes the stop's final price is all that survives, so a stop moved from -8 to
 * -2 and a stop set at -2 are the same row.
 */
const MOVED_STOP_STATUS = {
  measurable: false,
  reason: 'TVCM captures no order modification events, only the order each fill came from, '
    + 'so a stop that was moved and a stop that was always there look identical',
  needs: 'the live feed would have to record each working order\'s stop price on every poll '
    + '(or TradingView\'s order-modification events, if the broker API exposes them) and '
    + 'store the series against the open position, before a move can be seen at all',
};

/** A number, or null when nobody measured it — `0` is a number, `null` is not. */
function measured(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** "1 bar", "2 bars" — a count of one is never plural. */
function plural(n, word) {
  return `${n} ${word}${Number(n) === 1 ? '' : 's'}`;
}

/** Two decimals, because a dollar cost is read to the cent. */
function round2(n) { return Math.round(n * 100) / 100; }

/** The middle of a list of sizes — the normal size, unmoved by one wild trade. */
function medianOf(numbers) {
  if (numbers.length === 0) return null;
  const sorted = numbers.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** One flag, in the shape it is stored and reported in. */
function flag(trade, name, rule, measure, cost) {
  return {
    trade_key: String(trade.trade_key),
    flag: name,
    rule_version: RULE_VERSION,
    rule,
    measure: round2(measure),
    // Always a POSITIVE number of dollars, so a column of costs can be added up. The rule
    // text says which way round it was; the sign would only make totals meaningless.
    cost_usd: round2(Math.max(0, cost)),
  };
}

/** Whether a trade's exit is one TVCM actually labelled — 'unknown' is not an answer. */
function knownExit(trade) {
  const e = trade.exit_type;
  return e === 'by_hand' || e === 'stop' || e === 'target';
}

/**
 * Rule 1 — a by-hand exit after which price kept going his way by `earlyExitPts` or more.
 * The cost is the move left on the table, **capped at the ten-bar after-exit window**: if
 * price ran further after that, this understates it.
 */
function earlyExit(trade, th) {
  if (trade.exit_type !== 'by_hand') return null;
  const after = measured(trade.after_exit_favorable_pts);
  if (after === null || after < th.earlyExitPts) return null;
  const contracts = measured(trade.contracts) ?? 0;
  return flag(trade, EARLY_EXIT,
    `you closed by hand, then price ran ${after} more points your way within the saved window`,
    after, after * th.pointValue * contracts);
}

/**
 * Rule 2 — a loss cut by hand that then came back further than it had ever gone against him.
 * The cost is the loss he actually took.
 */
function cutThenReversed(trade) {
  if (trade.exit_type !== 'by_hand') return null;
  const net = measured(trade.net_pnl);
  const against = measured(trade.max_adverse_pts);
  const after = measured(trade.after_exit_favorable_pts);
  if (net === null || net >= 0 || against === null || after === null) return null;
  if (after < against) return null;
  return flag(trade, CUT_THEN_REVERSED,
    `you cut for a loss, then it ran ${after} points back — further than the ${against} it had gone against you`,
    after, -net);
}

/**
 * Rule 3 — a new trade entered soon after a losing one closed, the same trading day.
 *
 * **Named for what it measures, not for a motive.** The app cannot know why Jim took the
 * trade, so "revenge" is gone; this says he entered again quickly, which is a fact.
 *
 * **A stop-and-reverse flip does not count.** One sell-10 can close a long 5 and open a
 * short 5, so the two round trips touch at the same second in opposite directions — one
 * deliberate action, not a re-entry after a pause. GYM-REVENGE-STATS found 24 of the 46
 * trades the old rule flagged were exactly that, which is most of why it fired on 41% of
 * everything. A same-second entry the SAME way round cannot be one reversing fill, so it
 * still counts.
 *
 * Flagged whatever it made; the fact is the speed, not the outcome. The cost is what this
 * trade then lost, or nothing if it won.
 */
function quickReentry(trade, previous, th) {
  const entry = stampToEpochSeconds(trade.entry_time);
  if (entry === null) return null;

  // The LAST loss before this entry, not the first one found. Walking oldest-first and
  // taking the first match meant that when the nearest loss was a flip, the rule reached
  // further back and blamed an older one — which flagged 34 trades where 22 are re-entries.
  let last = null;
  for (const p of previous) {
    if (p.session_date !== trade.session_date) continue;
    const net = measured(p.net_pnl);
    if (net === null || net >= 0) continue;
    const exit = stampToEpochSeconds(p.exit_time);
    if (exit === null || exit > entry) continue;
    if (last === null || exit > last.exit) last = { trade: p, exit };
  }
  if (last === null) return null;

  const seconds = entry - last.exit;
  // A flip: the same second, the opposite way. One fill closed the loser and opened this
  // trade, so it is one deliberate action rather than a re-entry after a pause. A
  // same-second entry the SAME way round cannot be one reversing fill, so it still counts.
  if (seconds === 0 && last.trade.side !== trade.side) return null;
  const minutes = seconds / 60;
  if (minutes > th.quickReentryMinutes) return null;
  const mine = measured(trade.net_pnl) ?? 0;
  return flag(trade, QUICK_REENTRY,
    `you entered ${plural(round2(minutes), 'minute')} after a losing trade closed`,
    minutes, mine < 0 ? -mine : 0);
}

/**
 * Rule 4 — more than `oversizeMultiple` times the median size of the previous
 * `oversizeLookback` trades. Not judged at all below `oversizeMinPrior` prior trades: there
 * is no "normal size" yet to be more than. The cost is the part of a loss that the normal
 * size would not have taken.
 */
function oversize(trade, previous, th) {
  const contracts = measured(trade.contracts);
  if (contracts === null || contracts <= 0) return null;
  if (previous.length < th.oversizeMinPrior) return null;
  const sizes = previous.slice(-th.oversizeLookback)
    .map(p => measured(p.contracts)).filter(n => n !== null && n > 0);
  if (sizes.length < th.oversizeMinPrior) return null;
  const median = medianOf(sizes);
  if (median === null || contracts <= th.oversizeMultiple * median) return null;
  const net = measured(trade.net_pnl) ?? 0;
  const extra = net < 0 ? -net * (1 - median / contracts) : 0;
  return flag(trade, OVERSIZE,
    `${plural(contracts, 'contract')} against a recent median of ${median}`, contracts, extra);
}

/**
 * Every flag in a set of trades, in close order — one pass, so a trade's flags always see
 * the same history whichever order the caller happened to hold them in.
 */
function flagsFor(trades, options) {
  const th = { ...DEFAULT_THRESHOLDS, ...((options && options.thresholds) || {}) };
  const ordered = (Array.isArray(trades) ? trades : []).slice().sort((a, b) => {
    const byExit = String(a.exit_time ?? '').localeCompare(String(b.exit_time ?? ''));
    return byExit !== 0 ? byExit : String(a.trade_key ?? '').localeCompare(String(b.trade_key ?? ''));
  });
  const out = [];
  const seen = [];
  for (const trade of ordered) {
    if (knownExit(trade)) {
      const early = earlyExit(trade, th);
      if (early) out.push(early);
      const cut = cutThenReversed(trade);
      if (cut) out.push(cut);
    }
    const rev = quickReentry(trade, seen, th);
    if (rev) out.push(rev);
    const big = oversize(trade, seen, th);
    if (big) out.push(big);
    seen.push(trade);
  }
  return out;
}

module.exports = {
  RULE_VERSION, FLAGS, DEFAULT_THRESHOLDS, MOVED_STOP_STATUS,
  EARLY_EXIT, CUT_THEN_REVERSED, QUICK_REENTRY, OVERSIZE,
  flagsFor, medianOf, round2, plural,
};
