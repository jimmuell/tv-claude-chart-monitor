'use strict';

// GYM-PSYCH-CALC — the costly habits in the record.
//
// These are FACTS, not judgements: each flag states its rule and its number, and a flag is
// never raised on data nobody measured. Every threshold lives in one config object, so what
// counts as "early" or "oversized" is Jim's to change, not buried in an if.

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const psych = require(path.join(__dirname, '../../src/shared/gym-psych.js'));

/** One stored round trip, measured, with nothing to flag. */
const t = (over) => ({
  trade_key: `k${Math.random()}`, session_date: '2026-12-11', side: 'long', contracts: 5,
  entry_time: '2026-12-11 09:00:00', exit_time: '2026-12-11 09:30:00',
  net_pnl: 100, exit_type: 'target', exit_bracket: 1,
  max_adverse_pts: 2, max_favorable_pts: 6, after_exit_favorable_pts: 0,
  ...over,
});
const of = (trades, opts) => psych.flagsFor(trades, opts);
const flagsOn = (trades, key) => of(trades).filter(f => f.trade_key === key).map(f => f.flag);

test('the thresholds are one object, so Jim can change what "early" means', () => {
  const d = psych.DEFAULT_THRESHOLDS;
  assert.strictEqual(d.earlyExitPts, 4);
  assert.strictEqual(d.revengeMinutes, 5);
  assert.strictEqual(d.oversizeMultiple, 2);
  assert.strictEqual(d.oversizeLookback, 20);
  assert.strictEqual(d.oversizeMinPrior, 10);
  assert.strictEqual(d.pointValue, 5);
});

// ── 1. EARLY_EXIT ─────────────────────────────────────────────────────

test('a by-hand exit that left 4 points or more on the table is flagged, with the cost', () => {
  const trade = t({ trade_key: 'e1', exit_type: 'by_hand', after_exit_favorable_pts: 4,
                    contracts: 5 });
  const [f] = of([trade]).filter(x => x.flag === psych.EARLY_EXIT);
  assert.ok(f, 'exactly 4.0 is "or more"');
  assert.strictEqual(f.measure, 4);
  assert.strictEqual(f.cost_usd, 100, '4 pts x $5 x 5 contracts');
  assert.match(f.rule, /by hand/i);
});

test('3.75 points left behind is under the line, and nothing is said', () => {
  assert.deepStrictEqual(flagsOn([t({ trade_key: 'e2', exit_type: 'by_hand',
    after_exit_favorable_pts: 3.75 })], 'e2'), []);
});

test('a stop or a target is not an early exit, however far price then ran', () => {
  for (const kind of ['stop', 'target']) {
    assert.deepStrictEqual(flagsOn([t({ trade_key: 'e3', exit_type: kind,
      after_exit_favorable_pts: 20 })], 'e3'), [], kind);
  }
});

test('a trade with no after-exit measurement is never flagged early', () => {
  // Nobody looked. "We do not know" must not be reported as "he did not leave anything".
  for (const bad of [null, undefined]) {
    assert.deepStrictEqual(flagsOn([t({ trade_key: 'e4', exit_type: 'by_hand',
      after_exit_favorable_pts: bad })], 'e4'), [], JSON.stringify(bad));
  }
});

test('the early-exit threshold comes from the config, not from the code', () => {
  const trade = t({ trade_key: 'e5', exit_type: 'by_hand', after_exit_favorable_pts: 3 });
  assert.deepStrictEqual(flagsOn([trade], 'e5'), []);
  const loose = of([trade], { thresholds: { earlyExitPts: 2 } });
  assert.ok(loose.some(f => f.flag === psych.EARLY_EXIT));
});

// ── 2. CUT_THEN_REVERSED ──────────────────────────────────────────────

test('cutting a loser that then ran further his way than it ever went against him', () => {
  const trade = t({ trade_key: 'c1', exit_type: 'by_hand', net_pnl: -155.90,
                    max_adverse_pts: 8.25, after_exit_favorable_pts: 17.5, contracts: 5 });
  const [f] = of([trade]).filter(x => x.flag === psych.CUT_THEN_REVERSED);
  assert.ok(f);
  assert.strictEqual(f.cost_usd, 155.90, 'the loss he actually took');
  assert.strictEqual(f.measure, 17.5);
});

test('a winner cut early is NOT cut-then-reversed — that rule is about losses', () => {
  const flags = flagsOn([t({ trade_key: 'c2', exit_type: 'by_hand', net_pnl: 50,
    max_adverse_pts: 1, after_exit_favorable_pts: 10 })], 'c2');
  assert.ok(!flags.includes(psych.CUT_THEN_REVERSED));
  assert.ok(flags.includes(psych.EARLY_EXIT), 'it is still an early exit');
});

test('a loss that never came back is not flagged — the rule needs the reversal', () => {
  assert.ok(!flagsOn([t({ trade_key: 'c3', exit_type: 'by_hand', net_pnl: -100,
    max_adverse_pts: 9, after_exit_favorable_pts: 2 })], 'c3')
    .includes(psych.CUT_THEN_REVERSED));
});

test('with no excursion measured, a losing by-hand exit is left alone', () => {
  assert.deepStrictEqual(flagsOn([t({ trade_key: 'c4', exit_type: 'by_hand', net_pnl: -100,
    max_adverse_pts: null, after_exit_favorable_pts: null })], 'c4'), []);
});

// ── 3. REVENGE ────────────────────────────────────────────────────────

test('entering within five minutes of a loss is flagged, on both the win and the loss', () => {
  const loser = t({ trade_key: 'r0', net_pnl: -200, exit_time: '2026-12-11 10:00:00' });
  const next  = t({ trade_key: 'r1', net_pnl: -80,
                    entry_time: '2026-12-11 10:04:00', exit_time: '2026-12-11 10:20:00' });
  const flags = of([loser, next]);
  const f = flags.find(x => x.flag === psych.REVENGE);
  assert.ok(f, 'the trade taken straight after the loss is the flagged one');
  assert.strictEqual(f.trade_key, 'r1');
  assert.strictEqual(f.cost_usd, 80, 'what that trade then lost');
  assert.strictEqual(flags.filter(x => x.flag === psych.REVENGE).length, 1,
    'the losing trade itself is not revenge');
});

test('a revenge trade that happened to win is still flagged, at no cost', () => {
  const loser = t({ trade_key: 'r2', net_pnl: -200, exit_time: '2026-12-11 10:00:00' });
  const next  = t({ trade_key: 'r3', net_pnl: 400,
                    entry_time: '2026-12-11 10:01:00', exit_time: '2026-12-11 10:20:00' });
  const f = of([loser, next]).find(x => x.flag === psych.REVENGE);
  assert.ok(f, 'the habit is the speed, not the outcome');
  assert.strictEqual(f.cost_usd, 0);
});

test('six minutes later is not revenge, and nor is a trade after a winner', () => {
  const loser = t({ trade_key: 'r4', net_pnl: -200, exit_time: '2026-12-11 10:00:00' });
  const late  = t({ trade_key: 'r5', entry_time: '2026-12-11 10:06:00' });
  assert.ok(!of([loser, late]).some(x => x.flag === psych.REVENGE));

  const winner = t({ trade_key: 'r6', net_pnl: 200, exit_time: '2026-12-11 10:00:00' });
  const after  = t({ trade_key: 'r7', entry_time: '2026-12-11 10:01:00' });
  assert.ok(!of([winner, after]).some(x => x.flag === psych.REVENGE));
});

test('a loss on the previous trading day cannot provoke today', () => {
  const loser = t({ trade_key: 'r8', session_date: '2026-12-10', net_pnl: -200,
                    exit_time: '2026-12-10 16:59:00' });
  const next  = t({ trade_key: 'r9', session_date: '2026-12-11',
                    entry_time: '2026-12-10 17:01:00' });
  assert.ok(!of([loser, next]).some(x => x.flag === psych.REVENGE));
});

// ── 4. OVERSIZE ───────────────────────────────────────────────────────

/** `n` ordinary 5-lots, so there is a median to be more than twice. */
const history = (n, qty) => Array.from({ length: n }, (_, i) =>
  t({ trade_key: `h${i}`, contracts: qty ?? 5,
      entry_time: `2026-12-11 08:${String(i).padStart(2, '0')}:00`,
      exit_time: `2026-12-11 08:${String(i).padStart(2, '0')}:30` }));

test('more than twice the recent median size is flagged', () => {
  const big = t({ trade_key: 'o1', contracts: 11, net_pnl: -220,
                  entry_time: '2026-12-11 09:00:00' });
  const f = of(history(12).concat([big])).find(x => x.flag === psych.OVERSIZE);
  assert.ok(f, '11 is more than twice a median of 5');
  assert.strictEqual(f.trade_key, 'o1');
  assert.strictEqual(f.measure, 11);
  // net beyond what the median size would have made: -220 x (1 - 5/11) = -120
  assert.strictEqual(f.cost_usd, 120);
});

test('exactly twice the median is not "more than"', () => {
  const double = t({ trade_key: 'o2', contracts: 10, entry_time: '2026-12-11 09:00:00' });
  assert.ok(!of(history(12).concat([double])).some(x => x.flag === psych.OVERSIZE));
});

test('an oversized trade that won costs nothing, and is still flagged', () => {
  const big = t({ trade_key: 'o3', contracts: 20, net_pnl: 500,
                  entry_time: '2026-12-11 09:00:00' });
  const f = of(history(12).concat([big])).find(x => x.flag === psych.OVERSIZE);
  assert.ok(f);
  assert.strictEqual(f.cost_usd, 0);
});

test('with fewer than ten trades behind it, size is not judged at all', () => {
  const big = t({ trade_key: 'o4', contracts: 50, net_pnl: -900,
                  entry_time: '2026-12-11 09:00:00' });
  assert.ok(!of(history(9).concat([big])).some(x => x.flag === psych.OVERSIZE),
    'nine is not enough to know what his normal size is');
  assert.ok(of(history(10).concat([big])).some(x => x.flag === psych.OVERSIZE));
});

test('only the previous twenty trades set the median, not the whole record', () => {
  // Twenty 1-lots then one 3-lot: 3 > 2 x 1, flagged. The earlier 5-lots do not count.
  const old = history(25, 5).map((x, i) => ({ ...x, trade_key: `old${i}` }));
  const recent = history(20, 1).map((x, i) => ({ ...x, trade_key: `rec${i}`,
    entry_time: `2026-12-11 08:${String(30 + i).padStart(2, '0')}:00`,
    exit_time:  `2026-12-11 08:${String(30 + i).padStart(2, '0')}:30` }));
  const big = t({ trade_key: 'o5', contracts: 3, entry_time: '2026-12-11 09:00:00' });
  assert.ok(of(old.concat(recent, [big])).some(x => x.flag === psych.OVERSIZE && x.trade_key === 'o5'));
});

// ── 5. MOVED_STOP ─────────────────────────────────────────────────────

test('moved stops are reported as not measurable, never guessed at', () => {
  assert.ok(psych.MOVED_STOP_STATUS.measurable === false);
  assert.match(psych.MOVED_STOP_STATUS.reason, /order modification/i);
  assert.match(psych.MOVED_STOP_STATUS.needs, /.+/);
  // and nothing ever emits it
  assert.ok(!of(history(12)).some(f => f.flag === 'MOVED_STOP'));
});

// ── The shape of the answer ───────────────────────────────────────────

test('every flag carries its rule, its number and what it cost', () => {
  const trade = t({ trade_key: 'z1', exit_type: 'by_hand', after_exit_favorable_pts: 10 });
  for (const f of of([trade])) {
    assert.strictEqual(typeof f.trade_key, 'string');
    assert.ok(psych.FLAGS.includes(f.flag));
    assert.strictEqual(f.rule_version, psych.RULE_VERSION);
    assert.strictEqual(typeof f.rule, 'string');
    assert.ok(Number.isFinite(f.measure));
    assert.ok(Number.isFinite(f.cost_usd) && f.cost_usd >= 0,
      'a cost is a positive number of dollars, so costs can be added up');
  }
});

test('the same trades give the same flags every time', () => {
  const trades = history(12).concat([
    t({ trade_key: 'i1', exit_type: 'by_hand', after_exit_favorable_pts: 9, net_pnl: -50,
        max_adverse_pts: 3, contracts: 20, entry_time: '2026-12-11 09:00:00' }),
  ]);
  assert.deepStrictEqual(of(trades), of(trades.slice()), 'recomputing must not drift');
});

test('a trade with no exit type at all is left entirely alone', () => {
  for (const bad of [null, 'unknown', '']) {
    assert.deepStrictEqual(flagsOn([t({ trade_key: 'u1', exit_type: bad,
      after_exit_favorable_pts: 20, net_pnl: -100, max_adverse_pts: 1 })], 'u1'), [],
      JSON.stringify(bad));
  }
});
