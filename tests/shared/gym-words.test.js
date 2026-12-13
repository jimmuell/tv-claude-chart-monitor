'use strict';

// GYM-CRITIQUE-WORDS — the critique is written TO Jim, not about him.
//
// He reads these lines about his own trading. "price ran 12.5 more points his way" is the
// app talking about a third party; "your way" is the app talking to the person who took the
// trade. This walks every user-facing sentence the three modules can produce and checks the
// pronouns, the plurals and the articles.
//
// It tests OUTPUT, not source: the strings are built from templates, so the only way to know
// what Jim actually sees is to produce them.

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const psych = require(path.join(__dirname, '../../src/shared/gym-psych.js'));
const det   = require(path.join(__dirname, '../../src/shared/gym-setup-detect.js'));
const crit  = require(path.join(__dirname, '../../src/shared/gym-critique.js'));

const T0 = 1796900000 - (1796900000 % 60);
const bar = (time, o, h, l, c) => ({ time, open: o, high: h, low: l, close: c });
const drift = (from, n, start, step, r) => Array.from({ length: n }, (_, i) => {
  const b = start + i * step;
  return bar(from + i * 60, b, b + r, b - r, b + step);
});

/** Every sentence the habit flags can produce, from one trade of each shape. */
function psychLines() {
  const t = (over) => ({ trade_key: `p${Math.random()}`, session_date: '2026-12-11',
    side: 'long', contracts: 5, entry_time: '2026-12-11 09:00:00',
    exit_time: '2026-12-11 09:30:00', net_pnl: 100, exit_type: 'by_hand',
    max_adverse_pts: 2, max_favorable_pts: 6, after_exit_favorable_pts: 0, ...over });
  const history = Array.from({ length: 12 }, (_, i) => t({ trade_key: `h${i}`,
    entry_time: `2026-12-11 08:${String(i).padStart(2, '0')}:00`,
    exit_time: `2026-12-11 08:${String(i).padStart(2, '0')}:30` }));
  const trades = history.concat([
    t({ trade_key: 'early', after_exit_favorable_pts: 12.5 }),
    t({ trade_key: 'cut', net_pnl: -155.9, max_adverse_pts: 8.25,
        after_exit_favorable_pts: 17.5, exit_time: '2026-12-11 09:40:00' }),
    t({ trade_key: 'rev', entry_time: '2026-12-11 09:41:00',
        exit_time: '2026-12-11 09:50:00', net_pnl: -80 }),
    t({ trade_key: 'big', contracts: 20, net_pnl: -220,
        entry_time: '2026-12-11 10:00:00', exit_time: '2026-12-11 10:10:00' }),
  ]);
  const out = psych.flagsFor(trades).map(f => f.rule);
  out.push(psych.MOVED_STOP_STATUS.reason, psych.MOVED_STOP_STATUS.needs);
  return out;
}

/** Every reason the setup detector can give, one per label. */
function setupLines() {
  const out = [];
  const entry = (b, side, price) => ({ trade_key: 'k', side, entry_price: price,
    entry_time_seconds: b[b.length - 1].time + 60 });

  const quiet = drift(T0, 22, 7000, 0, 1);
  const spike = quiet.concat([bar(quiet[21].time + 60, 7000, 7012, 6999, 7011)]);
  out.push(det.detectSetup(entry(spike, 'long', 7011), spike, {}).reason);

  const flat = drift(T0, 25, 7000, 0, 1);
  out.push(det.detectSetup(entry(flat, 'long', 7005), flat, {}).reason);
  out.push(det.detectSetup(entry(flat, 'short', 6995), flat, {}).reason);

  const up = drift(T0, 22, 7000, 1.5, 1);
  const top = up[up.length - 1].close;
  const pull = up.concat([bar(up[21].time + 60, top, top, top - 4, top - 4),
    bar(up[21].time + 120, top - 4, top - 4, top - 8, top - 8),
    bar(up[21].time + 180, top - 8, top - 8, top - 12, top - 11)]);
  out.push(det.detectSetup(entry(pull, 'long', pull[pull.length - 1].close + 0.5), pull, {}).reason);

  // A reversal on the bar before the entry, and one further back, for the plural.
  const down = drift(T0, 26, 7100, -1.5, 3);
  const last = down[down.length - 1];
  const rev = down.concat([
    bar(last.time + 60, last.close, last.close + 0.5, last.close - 3, last.close - 2.5),
    bar(last.time + 120, last.close - 2.5, last.close + 4, last.close - 3, last.close + 3.5)]);
  out.push(det.detectSetup(entry(rev, 'long', rev[rev.length - 1].close - 1), rev, {}).reason);
  const rev2 = rev.concat([bar(rev[rev.length - 1].time + 60, 7060, 7061, 7059, 7060)]);
  out.push(det.detectSetup(entry(rev2, 'long', 7059.5), rev2, {}).reason);

  const tight = drift(T0, 22, 7000, 0, 1);
  out.push(det.detectSetup(entry(tight, 'short', 7000.9), tight, {}).reason);
  out.push(det.detectSetup(entry(drift(T0, 2, 7000, 0, 1), 'long', 7000), [], {}).reason);
  out.push(det.detectSetup({ ...entry(flat, 'buy', 7005) }, flat, {}).reason);
  return out.filter(Boolean);
}

/** Every line a critique can produce, across a winner, a loser and a bare trade. */
function critiqueLines() {
  const bars = drift(T0, 25, 7000, 0, 1);
  const inputs = [
    { trade: { trade_key: 'w', side: 'long', contracts: 5, net_pnl: 162.85,
               entry_price: 7090, exit_type: 'target', exit_bracket: 1,
               max_adverse_pts: 1.5, max_favorable_pts: 12, after_exit_favorable_pts: 0 },
      setup: { label: det.TREND_PULLBACK, reason: setupLines()[3], features: { trend: 'up' } },
      context: { ai_verdict: 'valid_long', ai_direction: 'long', ai_age_minutes: 1,
                 patterns: [{ title: 'Hammer', signal: 'bullish' },
                            { title: 'Bearish Pin Bar', signal: 'bearish' }] },
      flags: [], bars: [] },
    { trade: { trade_key: 'l', side: 'long', contracts: 5, net_pnl: -155.9,
               entry_price: 7020, exit_type: 'by_hand', exit_bracket: 0,
               max_adverse_pts: 8.25, max_favorable_pts: 2, after_exit_favorable_pts: 17.5 },
      setup: { label: det.REVERSAL, reason: setupLines()[4], features: { trend: 'up' } },
      context: { ai_verdict: 'wait', ai_direction: 'none', ai_age_minutes: 19,
                 patterns: [{ title: 'Evening Star', signal: 'bearish' },
                            { title: 'Shooting Star', signal: 'bearish' },
                            { title: 'Hammer', signal: 'bullish' }] },
      flags: psychLines().slice(0, 2).map((rule, i) => ({
        flag: i === 0 ? psych.EARLY_EXIT : psych.QUICK_REENTRY, rule, cost_usd: 437.5 })),
      bars },
    { trade: { trade_key: 's', side: 'short', contracts: 5, net_pnl: -40, exit_type: 'stop' },
      setup: null, context: null, flags: [], bars: [] },
    { trade: { trade_key: 'x', side: 'elephant' }, setup: null, context: null, flags: [], bars: [] },
  ];
  const out = [];
  for (const i of inputs) {
    const r = crit.critiqueTrade(i);
    out.push(r.verdict, ...r.supports, ...r.against);
  }
  return out.filter(Boolean);
}

/** Every user-facing sentence the three modules can produce. */
function everyLine() {
  return psychLines().concat(setupLines(), critiqueLines());
}

test('the fixtures actually exercise the wording — not an empty sweep', () => {
  const lines = everyLine();
  assert.ok(lines.length >= 25, `only ${lines.length} lines collected`);
  for (const l of lines) assert.strictEqual(typeof l, 'string');
});

test('no line talks about Jim in the third person', () => {
  for (const line of everyLine()) {
    for (const word of ['his', 'he', 'him', 'himself']) {
      assert.ok(!new RegExp(`\\b${word}\\b`, 'i').test(line),
        `"${word}" in: ${line}`);
    }
  }
});

test('the lines that are about Jim address him as "you"', () => {
  const lines = everyLine().join(' | ');
  assert.match(lines, /\byour way\b/i, 'the excursion lines should say "your way"');
  assert.match(lines, /\byou\b/i);
});

test('no line uses the word "revenge" — the app cannot know motive', () => {
  for (const line of everyLine()) {
    assert.ok(!/revenge/i.test(line), `"revenge" in: ${line}`);
  }
});

test('a count of one is never plural', () => {
  for (const line of everyLine()) {
    assert.ok(!/\b1 (bars|points|trades|minutes|patterns|contracts)\b/.test(line),
      `plural after 1 in: ${line}`);
  }
});

test('"a" is never used before a vowel sound', () => {
  for (const line of everyLine()) {
    assert.ok(!/\ba (evening|inverted|engulfing|outside|inside|a|e|i|o|u)\w*/i.test(line),
      `wrong article in: ${line}`);
  }
});

test('a loss is never written as a double negative', () => {
  const r = crit.critiqueTrade({
    trade: { trade_key: 'n', side: 'long', contracts: 5, net_pnl: -155.9, exit_type: 'by_hand' },
    setup: null, context: null, flags: [], bars: [] });
  assert.match(r.verdict, /you lost \$155\.90/);
  assert.ok(!/lost -\$/.test(r.verdict), `"${r.verdict}"`);
});

test('the critique rule version was bumped, so stored critiques are rewritten once', () => {
  assert.ok(crit.RULE_VERSION >= 2,
    'old critiques carry the old wording and must be replaced');
});

test('the setup rule version was bumped too, so stored reasons are re-read', () => {
  // A critique quotes the stored setup reason verbatim, so leaving it at version 1 would
  // print the old "1 bars" through the new wording.
  assert.ok(det.RULE_VERSION >= 2);
});
