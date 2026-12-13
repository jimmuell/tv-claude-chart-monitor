'use strict';

// GYM-TRADE-CRITIQUE — what was for the trade, what was against it, in facts.
//
// Every line states what happened and the number behind it. No AI, no judgement, and no
// "you always…" — one trade proves nothing, and claims about a habit need twenty trades and
// come later. A line nobody has the data for is simply absent: never "unknown", never 0.

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const crit  = require(path.join(__dirname, '../../src/shared/gym-critique.js'));
const det   = require(path.join(__dirname, '../../src/shared/gym-setup-detect.js'));
const psych = require(path.join(__dirname, '../../src/shared/gym-psych.js'));

/** A winning trend-pullback long, held to target, with everything agreeing. */
const winner = (over) => ({
  trade: { trade_key: 'w', side: 'long', contracts: 5, net_pnl: 162.85,
           entry_price: 7090, exit_price: 7100, entry_time: '2026-12-11 09:52:52',
           exit_type: 'target', exit_bracket: 1,
           max_adverse_pts: 1.5, max_favorable_pts: 12, after_exit_favorable_pts: 0 },
  setup: { label: det.TREND_PULLBACK, reason: 'the 20 bars before entry trended up, then '
             + 'gave back 16 of a 29.5-point swing (54%) over 3 bars, and the entry resumed it' },
  context: { ai_verdict: 'valid_long', ai_direction: 'long', ai_age_minutes: 1,
             minutes_since_open: 82,
             patterns: [{ title: 'Hammer', signal: 'bullish' },
                        { title: 'Bullish Engulfing', signal: 'bullish' },
                        { title: 'Bearish Pin Bar', signal: 'bearish' }] },
  flags: [],
  bars: [],
  ...over,
});

/** The real 12-11 11:00 long: cut by hand for a loss, then price ran back. */
const loser = (over) => ({
  trade: { trade_key: 'l', side: 'long', contracts: 5, net_pnl: -155.90,
           entry_price: 7106.5, exit_price: 7100.5, entry_time: '2026-12-11 11:00:36',
           exit_type: 'by_hand', exit_bracket: 0,
           max_adverse_pts: 8.25, max_favorable_pts: 2, after_exit_favorable_pts: 17.5 },
  setup: { label: det.UNCLASSIFIED, reason: 'unplanned or not a standard setup' },
  context: { ai_verdict: 'wait', ai_direction: 'none', ai_age_minutes: 1,
             minutes_since_open: 150,
             patterns: [{ title: 'Evening Star', signal: 'bearish' },
                        { title: 'Bearish Pin Bar', signal: 'bearish' },
                        { title: 'Shooting Star', signal: 'bearish' },
                        { title: 'Hanging Man', signal: 'bearish' },
                        { title: 'Bullish Engulfing', signal: 'bullish' }] },
  flags: [{ flag: psych.CUT_THEN_REVERSED, cost_usd: 155.90,
            rule: 'cut for a loss, then ran 17.5 points back' },
          { flag: psych.EARLY_EXIT, cost_usd: 437.50,
            rule: 'closed by hand, then price ran 17.5 more points his way' }],
  bars: [],
  ...over,
});

const joined = (lines) => lines.join(' | ');

// ── A winner ──────────────────────────────────────────────────────────

test('a winner says what was for it, naming the setup and its reason', () => {
  const r = crit.critiqueTrade(winner());
  const s = joined(r.supports);
  assert.match(s, /trend pullback/i);
  assert.match(s, /54%/, 'the setup reason travels with the line');
  assert.match(s, /valid_long/, "the AI's read is named");
  assert.match(s, /1 ?min/i, 'and how old it was');
  assert.match(s, /2 of 3/, 'the patterns that pointed its way, counted');
  assert.match(s, /target/i, 'and that he held it to target');
});

test('a winner with nothing against it has an empty against list, not a filler line', () => {
  const r = crit.critiqueTrade(winner());
  assert.deepStrictEqual(r.against, []);
});

// ── A loser ───────────────────────────────────────────────────────────

test('a loser says what worked against it, with the numbers', () => {
  const r = crit.critiqueTrade(loser());
  const a = joined(r.against);
  assert.match(a, /wait/i, "the AI's read is named");
  assert.match(a, /4 of 5/, 'the patterns that pointed the other way, counted');
  assert.match(a, /\$155\.90/, 'the cut-then-reversed cost');
  assert.match(a, /\$437\.50/, 'the early-exit cost');
  assert.match(a, /17\.5/, 'and how far it came back');
});

test('the habit flags come from gym-psych and are not re-derived here', () => {
  // The critique is handed the flags that prompt 87's rules produced. If it computed its own
  // it could disagree with the flags table about the same trade.
  const none = crit.critiqueTrade(loser({ flags: [] }));
  assert.ok(!joined(none.against).includes('$155.90'),
    'no flags in, no flag lines out — nothing is invented');
});

// ── Lines are omitted, never filled in ────────────────────────────────

test('a trade with no AI read simply has no AI line, never "unknown"', () => {
  const r = crit.critiqueTrade(winner({
    context: { patterns: [], minutes_since_open: 82 } }));
  const all = joined(r.supports.concat(r.against));
  assert.ok(!/unknown/i.test(all), 'no filler');
  assert.ok(!/\bai\b/i.test(all), 'and no AI line at all');
});

test('a trade with no setup reading has no setup line', () => {
  const r = crit.critiqueTrade(winner({ setup: null }));
  assert.ok(!/trend pullback/i.test(joined(r.supports)));
  assert.ok(r.supports.length > 0, 'the rest of the critique still stands');
});

test('no patterns and no flags leaves those lines out entirely', () => {
  const r = crit.critiqueTrade({
    trade: { trade_key: 'x', side: 'long', contracts: 5, net_pnl: 50, exit_type: 'stop' },
    setup: null, context: null, flags: [], bars: [],
  });
  const all = joined(r.supports.concat(r.against));
  assert.ok(!/pattern/i.test(all));
  assert.ok(!/\$0\.00/.test(all), 'nothing unknown is reported as zero');
});

test('an excursion nobody measured produces no "price ran" line', () => {
  const r = crit.critiqueTrade(loser({
    trade: { ...loser().trade, after_exit_favorable_pts: null, max_adverse_pts: null },
    flags: [] }));
  assert.ok(!/ran .* more/i.test(joined(r.supports.concat(r.against))));
});

// ── Counter-trend and late entries ────────────────────────────────────

test('a trade against the detected trend is listed against it', () => {
  const r = crit.critiqueTrade(loser({
    setup: { label: det.REVERSAL, reason: 'the 20 bars before entry trended down, and a '
               + 'bullish engulfing completed 1 bars before the entry',
             features: { trend: 'down' } },
    trade: { ...loser().trade, side: 'long' } }));
  assert.match(joined(r.against), /counter-trend|against the trend/i);
});

test('entering far from the 20-bar average is called a late entry, with the distance', () => {
  // Twenty bars around 7000, entry at 7020: a long chasing a move already made.
  const bars = Array.from({ length: 25 }, (_, i) => ({
    time: 1796900000 + i * 60, open: 7000, high: 7001, low: 6999, close: 7000 }));
  const r = crit.critiqueTrade(winner({
    bars, trade: { ...winner().trade, entry_price: 7020 } }));
  const a = joined(r.against);
  assert.match(a, /late|extended|far from/i);
  assert.match(a, /20/, 'the distance is stated, not just asserted');
});

test('entering near the average is not called late', () => {
  const bars = Array.from({ length: 25 }, (_, i) => ({
    time: 1796900000 + i * 60, open: 7000, high: 7001, low: 6999, close: 7000 }));
  const r = crit.critiqueTrade(winner({ bars, trade: { ...winner().trade, entry_price: 7001 } }));
  assert.ok(!/late|extended/i.test(joined(r.against)));
});

// ── The verdict ───────────────────────────────────────────────────────

test('the verdict is one plain sentence, never longer than 160 characters', () => {
  for (const input of [winner(), loser(),
                       winner({ setup: null, context: null, flags: [] })]) {
    const r = crit.critiqueTrade(input);
    assert.ok(r.verdict.length > 0, 'there is always a verdict');
    assert.ok(r.verdict.length <= crit.VERDICT_MAX,
      `verdict too long (${r.verdict.length}): ${r.verdict}`);
    assert.ok(!r.verdict.includes('\n'), 'one sentence, one line');
  }
});

test("a winner's verdict says it won and how it ended", () => {
  const v = crit.critiqueTrade(winner()).verdict;
  assert.match(v, /\$162\.85/);
  assert.match(v, /target/i);
});

test("a loser's verdict says what it was taken against and what it cost", () => {
  const v = crit.critiqueTrade(loser()).verdict;
  // GYM-CRITIQUE-WORDS: "you lost $155.90", not "lost -$155.90" — the word carries the sign.
  assert.match(v, /you lost \$155\.90/);
  assert.ok(!/lost -\$/.test(v));
  assert.match(v, /wait/i);
  assert.match(v, /17\.5/, 'and that price came back');
});

test('no claim is ever made about a habit from one trade', () => {
  const all = [winner(), loser()].map(i => {
    const r = crit.critiqueTrade(i);
    return [r.verdict, ...r.supports, ...r.against].join(' ');
  }).join(' ');
  for (const banned of ['you always', 'you often', 'every time', 'you tend to', 'habit of']) {
    assert.ok(!all.toLowerCase().includes(banned), `one trade cannot support "${banned}"`);
  }
});

// ── Provisional rules are marked ──────────────────────────────────────

test('a quick re-entry line is no longer marked provisional — Jim settled the window', () => {
  const r = crit.critiqueTrade(loser({
    flags: [{ flag: psych.QUICK_REENTRY, cost_usd: 155.90,
              rule: 'you entered 1.58 minutes after a losing trade closed' }] }));
  const a = joined(r.against);
  assert.match(a, /quick re-entry|after a losing trade/i);
  assert.ok(!/provisional/i.test(a), 'GYM-REENTRY-RULE: the 5-minute window is decided');
  assert.ok(!/revenge/i.test(a));
});

test('each flag is named in words Jim would use, not the constant', () => {
  // "QUICK_REENTRY".toLowerCase() is "quick reentry", which is not what he agreed to.
  assert.strictEqual(crit.flagWords(psych.QUICK_REENTRY), 'quick re-entry after a loss');
  assert.strictEqual(crit.flagWords(psych.EARLY_EXIT), 'early exit');
  assert.strictEqual(crit.flagWords(psych.OVERSIZE), 'bigger than usual');
  for (const f of psych.FLAGS) {
    assert.ok(crit.FLAG_WORDS[f], `${f} has no wording`);
    assert.ok(!/_/.test(crit.flagWords(f)));
  }
  const r = crit.critiqueTrade(loser({
    flags: [{ flag: psych.QUICK_REENTRY, cost_usd: 80, rule: 'you entered 2 minutes after' }] }));
  assert.match(joined(r.against), /quick re-entry after a loss/);
});

test('nothing is marked provisional, because no rule is unsettled right now', () => {
  assert.strictEqual(crit.PROVISIONAL_FLAGS.size, 0);
  const r = crit.critiqueTrade(loser());
  assert.ok(!/provisional/i.test(joined(r.against)));
});

// ── Shape and repeatability ───────────────────────────────────────────

test('every critique carries its rule version and is the same twice', () => {
  const r = crit.critiqueTrade(loser());
  assert.strictEqual(r.rule_version, crit.RULE_VERSION);
  assert.deepStrictEqual(crit.critiqueTrade(loser()), r);
  assert.ok(Array.isArray(r.supports) && Array.isArray(r.against));
});

test('the config holds the thresholds, not the code', () => {
  assert.ok(Number.isFinite(crit.DEFAULT_CONFIG.lateEntryRangeMultiple));
  assert.ok(Number.isFinite(crit.DEFAULT_CONFIG.emaPeriod));
  assert.strictEqual(crit.DEFAULT_CONFIG.emaPeriod, 20);
});
