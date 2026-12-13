'use strict';

/**
 * A fact-based critique of one trade (GYM-TRADE-CRITIQUE).
 *
 * Two lists and a sentence: what was **for** the trade, what was **against** it, and a
 * verdict. Every line states what happened and the number behind it.
 *
 * **Facts, not judgement, and no AI.** The sentences are fixed; only the numbers change.
 * Nothing here calls a model, and nothing here says "you always" — one trade proves nothing,
 * and a claim about a habit needs twenty trades and comes later. There is a test that bans
 * that vocabulary outright.
 *
 * **A line nobody has the data for is absent.** Never "unknown", never 0 standing in for a
 * measurement nobody took. An empty `against` list means nothing was found against the
 * trade, not that nothing was looked for.
 *
 * **Nothing is re-derived.** The setup comes from `gym-setup-detect.js`, the habit flags are
 * handed in from `gym-psych.js`, the context from what was stored at entry. If this module
 * computed its own flags it could disagree with the flags table about the same trade.
 */

/** Bumped when a line changes, so a stored critique can be told from a recomputed one. */
// 3: GYM-REENTRY-RULE renamed the quick-re-entry flag and dropped the provisional tag.
// 2: GYM-CRITIQUE-WORDS — every line now speaks to Jim as "you". Bumping the version is
// what makes the stored critiques be written again, replacing the old wording in place.
const RULE_VERSION = 3;

/** A verdict is one sentence someone reads at a glance. */
const VERDICT_MAX = 160;

/** Everything that decides a line. Change these, not the code. */
const DEFAULT_CONFIG = {
  /** The average the entry's distance is measured from. */
  emaPeriod: 20,
  /** How many average bar ranges from that line counts as entering late. */
  lateEntryRangeMultiple: 2,
};

/**
 * Flags whose rule Jim has not settled yet, so any line about them says so.
 *
 * Empty since GYM-REENTRY-RULE: the five-minute window was the only unsettled one, and Jim
 * settled it on 13 December once GYM-REVENGE-STATS showed that most of what it flagged were
 * stop-and-reverse flips rather than re-entries. Kept rather than deleted because the next
 * rule nobody has agreed on will want it.
 */
const PROVISIONAL_FLAGS = new Set();

/**
 * How each habit flag is named to Jim. Spelled out rather than derived from the constant,
 * because "QUICK_REENTRY".toLowerCase() gives "quick reentry" — and the point of
 * GYM-REENTRY-RULE was that the words describe what happened, not a motive.
 */
const FLAG_WORDS = {
  EARLY_EXIT: 'early exit',
  CUT_THEN_REVERSED: 'cut then reversed',
  QUICK_REENTRY: 'quick re-entry after a loss',
  OVERSIZE: 'bigger than usual',
};

/** The flag in plain words, falling back to the constant made readable. */
function flagWords(flag) {
  return FLAG_WORDS[flag] ?? String(flag).toLowerCase().replace(/_/g, ' ');
}

/** A number, or null when nobody measured it — `0` is a number, `null` is not. */
function measured(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** "$155.90" / "-$155.90", or null when there is no figure. */
function money(n) {
  const v = measured(n);
  if (v === null) return null;
  const s = `$${Math.abs(v).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
  return v < 0 ? `-${s}` : s;
}

/** "1 minute", "2 minutes" — a count of one is never plural. */
function plural(n, word) {
  return `${n} ${word}${Number(n) === 1 ? '' : 's'}`;
}

/** Two decimals without trailing zeros: 17.5, not 17.50. */
function pts(n) {
  const v = measured(n);
  return v === null ? null : String(Math.round(v * 100) / 100);
}

/** +1 long, -1 short, null for a side this will not guess at. */
function sideSign(side) {
  if (side === 'long') return 1;
  if (side === 'short') return -1;
  return null;
}

/**
 * The exponential average of the last `period` closes — "where price had been sitting".
 * Written here because TVCM has only a simple average (`context.js`'s `sma`); it is the one
 * calculation in this module and it does not exist anywhere else to reuse.
 */
function ema(bars, period) {
  const rows = (Array.isArray(bars) ? bars : [])
    .filter(b => b && Number.isFinite(Number(b.close)));
  if (rows.length < period) return null;
  const k = 2 / (period + 1);
  let value = rows.slice(0, period).reduce((n, b) => n + Number(b.close), 0) / period;
  for (const b of rows.slice(period)) value = Number(b.close) * k + value * (1 - k);
  return value;
}

/** The chart's normal bar size, for saying how far "far from" actually is. */
function averageRange(bars) {
  const rows = (Array.isArray(bars) ? bars : [])
    .filter(b => Number.isFinite(Number(b.high)) && Number.isFinite(Number(b.low)));
  if (rows.length === 0) return null;
  return rows.reduce((n, b) => n + (Number(b.high) - Number(b.low)), 0) / rows.length;
}

/** How many of the patterns before entry pointed the trade's way, and how many did not. */
function patternTally(patterns, sign) {
  const rows = Array.isArray(patterns) ? patterns.filter(p => p && p.signal) : [];
  if (rows.length === 0) return null;
  const want = sign > 0 ? 'bullish' : 'bearish';
  const withIt = rows.filter(p => p.signal === want);
  const against = rows.filter(p => p.signal && p.signal !== want && p.signal !== 'neutral');
  return { total: rows.length, withIt, against };
}

/** Does the AI's stored read point the same way as the trade? */
function aiAgrees(context, sign) {
  const dir = context && context.ai_direction;
  if (dir !== 'long' && dir !== 'short') return false;
  return (dir === 'long') === (sign > 0);
}

/** Lines for everything that was FOR the trade. */
function supportLines(input, sign, cfg) {
  const out = [];
  const t = input.trade || {};
  const ctx = input.context || null;

  if (input.setup && input.setup.label && input.setup.label !== 'UNCLASSIFIED') {
    const name = String(input.setup.label).toLowerCase().replace(/_/g, ' ');
    out.push(input.setup.reason ? `${name}: ${input.setup.reason}` : `${name}`);
  }

  const tally = patternTally(ctx && ctx.patterns, sign);
  if (tally && tally.withIt.length > 0) {
    const names = tally.withIt.map(p => p.title || p.tag).filter(Boolean).join(', ');
    out.push(`${tally.withIt.length} of ${tally.total} patterns before your entry pointed `
      + `this way${names ? ` (${names})` : ''}`);
  }

  if (ctx && ctx.ai_verdict && aiAgrees(ctx, sign)) {
    const age = measured(ctx.ai_age_minutes);
    out.push(`the app read "${ctx.ai_verdict}" ${ctx.ai_direction} before you entered`
      + (age === null ? '' : `, ${plural(age, 'minute')} old`));
  }

  if (t.exit_type === 'target') {
    out.push(Number(t.exit_bracket) ? 'you held it to the target of its bracket'
                                    : 'you held it to the target');
  }

  const forPts = measured(t.max_favorable_pts);
  const against = measured(t.max_adverse_pts);
  if (forPts !== null && against !== null && forPts > 0 && against <= forPts / 2) {
    out.push(`it went ${pts(forPts)} pts your way against only ${pts(against)} pts of heat`);
  }
  return out;
}

/** Lines for everything that worked AGAINST the trade. */
function againstLines(input, sign, cfg) {
  const out = [];
  const t = input.trade || {};
  const ctx = input.context || null;

  if (ctx && ctx.ai_verdict && !aiAgrees(ctx, sign)) {
    const age = measured(ctx.ai_age_minutes);
    out.push(`the app read "${ctx.ai_verdict}" before you entered, not this direction`
      + (age === null ? '' : `, ${plural(age, 'minute')} old`));
  }

  const tally = patternTally(ctx && ctx.patterns, sign);
  if (tally && tally.against.length > tally.withIt.length) {
    const names = tally.against.map(p => p.title || p.tag).filter(Boolean).join(', ');
    out.push(`${tally.against.length} of ${tally.total} patterns before your entry pointed `
      + `the other way${names ? ` (${names})` : ''}`);
  }

  // Counter-trend: the setup reading already worked the trend out; it is not redone here.
  const trend = input.setup && input.setup.features && input.setup.features.trend;
  if ((trend === 'up' && sign < 0) || (trend === 'down' && sign > 0)) {
    out.push(`you traded counter-trend — the 20 bars before your entry trended ${trend}`);
  }

  const line = ema(input.bars, cfg.emaPeriod);
  const avg = averageRange(input.bars);
  const entry = measured(t.entry_price);
  if (line !== null && avg !== null && avg > 0 && entry !== null) {
    const away = Math.abs(entry - line);
    if (away > cfg.lateEntryRangeMultiple * avg) {
      out.push(`you entered late in the move — ${pts(away)} pts from the ${cfg.emaPeriod}-bar `
        + `average, ${pts(away / avg)}x a normal bar`);
    }
  }

  for (const f of (Array.isArray(input.flags) ? input.flags : [])) {
    if (!f || !f.flag) continue;
    const cost = money(f.cost_usd);
    const mark = PROVISIONAL_FLAGS.has(f.flag) ? ' (provisional rule)' : '';
    const what = flagWords(f.flag);
    out.push(`${what}: ${f.rule || 'flagged'}${cost && Number(f.cost_usd) > 0
      ? ` — cost ${cost}` : ''}${mark}`);
  }
  return out;
}

/** The one sentence at the top: did it win, what shaped it, and how it ended. */
function verdictOf(input, sign, supports, against) {
  const t = input.trade || {};
  const net = measured(t.net_pnl);
  const after = measured(t.after_exit_favorable_pts);
  const ctx = input.context || null;
  const parts = [];

  const label = input.setup && input.setup.label && input.setup.label !== 'UNCLASSIFIED'
    ? String(input.setup.label).toLowerCase().replace(/_/g, ' ') : null;
  const opposed = ctx && ctx.ai_verdict && !aiAgrees(ctx, sign);

  if (label) parts.push(label[0].toUpperCase() + label.slice(1));
  else parts.push(sign > 0 ? 'Long' : 'Short');
  if (opposed) parts.push(`against the app's "${ctx.ai_verdict}"`);
  else if (ctx && ctx.ai_verdict) parts.push(`with the app's "${ctx.ai_verdict}"`);

  let head = parts.join(' ');
  const tail = [];
  // "you lost -$155.90" is a double negative; the word carries the sign.
  if (net !== null) tail.push(net >= 0 ? `you made ${money(net)}` : `you lost ${money(-net)}`);
  if (t.exit_type === 'target') tail.push('you held it to target');
  else if (t.exit_type === 'stop') tail.push('you were stopped out');
  else if (t.exit_type === 'by_hand') tail.push('you closed it by hand');
  if (after !== null && after > 0) tail.push(`price ran ${pts(after)} pts more after the exit`);

  let out = `${head}; ${tail.join(', ')}.`;
  if (out.length > VERDICT_MAX) {
    // Drop the trailing detail before the money — the number is the part that must survive.
    out = `${head}; ${tail.slice(0, 2).join(', ')}.`;
  }
  return out.length > VERDICT_MAX ? `${out.slice(0, VERDICT_MAX - 1)}…` : out;
}

/**
 * The critique of one trade: `{ verdict, supports, against, rule_version }`.
 *
 * `input` is `{ trade, setup, context, flags, bars }` — everything already stored or already
 * computed by the pure modules that own it.
 */
function critiqueTrade(input, config) {
  const cfg = { ...DEFAULT_CONFIG, ...(config || {}) };
  const i = input || {};
  const sign = sideSign(i.trade && i.trade.side);
  if (sign === null) {
    return { verdict: 'Side not recognised, so this trade cannot be read.',
             supports: [], against: [], rule_version: RULE_VERSION };
  }
  const supports = supportLines(i, sign, cfg);
  const against = againstLines(i, sign, cfg);
  return { verdict: verdictOf(i, sign, supports, against), supports, against,
           rule_version: RULE_VERSION };
}

module.exports = {
  RULE_VERSION, VERDICT_MAX, DEFAULT_CONFIG, PROVISIONAL_FLAGS,
  critiqueTrade, ema, averageRange, patternTally, sideSign, plural,
  FLAG_WORDS, flagWords,
};
