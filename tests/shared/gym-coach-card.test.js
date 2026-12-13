'use strict';

// GYM-COACH-CARD — the one thing the panel leads with: the costliest habit of the period.
//
// Facts, second person, no motive and no AI: fixed sentences and the numbers gym-habits.js
// already produced. The rule that matters most is that habit costs are NEVER added together
// — a trade can sit under more than one habit (GYM-FLAGS-VIEW §7.3), so a total would
// double-count the same trade and the card would lead with a number that does not exist.

const { test, before } = require('node:test');
const assert = require('node:assert');
const path   = require('path');
const url    = require('url');

let coach;
before(async () => {
  coach = await import(url.pathToFileURL(
    path.join(__dirname, '../../src/shared/gym-coach-card.mjs')).href);
});

/** The habit block gym-habits.js produces, costliest first. */
const habits = (rows) => ({ rows, totalCost: 0, note: 'Moved stops: not measured yet' });
const row = (flag, label, trades, cost) => ({
  flag, label, trades, tradesText: `${trades} trade${trades === 1 ? '' : 's'}`,
  cost, costText: `$${cost.toFixed(2)}`,
});

const EARLY = row('EARLY_EXIT', 'Closed early — price kept going your way', 14, 3800);
const QUICK = row('QUICK_REENTRY', 'Quick re-entry after a loss', 22, 1212.13);
const CUT   = row('CUT_THEN_REVERSED', 'Cut a loss that came back', 5, 373.25);

/** The costliest single trade behind a habit, as the store returns them. */
const worst = {
  trade_key: 'k', exit_time: '2026-12-11 11:02:18', side: 'long', contracts: 5,
  net_pnl: -155.9, cost_usd: 437.5,
  rule: 'you closed by hand, then price ran 17.5 more points your way within the saved window',
};

// ── Which period ──────────────────────────────────────────────────────

test('today is the period once it has five closed trades', () => {
  const p = coach.periodFor({ today: '2026-12-11', todayTrades: 5,
                              recentDays: ['2026-12-09', '2026-12-10', '2026-12-11'] });
  assert.strictEqual(p.from, '2026-12-11');
  assert.strictEqual(p.to, '2026-12-11');
  assert.match(p.label, /today/i);
});

test('with four trades today it falls back to the last three trading days', () => {
  const p = coach.periodFor({ today: '2026-12-11', todayTrades: 4,
                              recentDays: ['2026-12-09', '2026-12-10', '2026-12-11'] });
  assert.strictEqual(p.from, '2026-12-09');
  assert.strictEqual(p.to, '2026-12-11');
  assert.match(p.label, /last 3 trading days/i);
});

test('only days that actually traded count toward the three', () => {
  // A weekend in the middle must not make the window three calendar days.
  const p = coach.periodFor({ today: '2026-12-13', todayTrades: 0,
                              recentDays: ['2026-12-09', '2026-12-10', '2026-12-11'] });
  assert.strictEqual(p.from, '2026-12-09');
  assert.strictEqual(p.to, '2026-12-11');
});

test('fewer than three traded days uses what there is, and says so', () => {
  const p = coach.periodFor({ today: '2026-12-10', todayTrades: 1,
                              recentDays: ['2026-12-09', '2026-12-10'] });
  assert.strictEqual(p.from, '2026-12-09');
  assert.match(p.label, /last 2 trading days/i);
});

test('with no trading days at all there is no period to report on', () => {
  assert.strictEqual(coach.periodFor({ today: '2026-12-13', todayTrades: 0, recentDays: [] }),
    null);
});

// ── Which habit ───────────────────────────────────────────────────────

test('it leads with the costliest habit, not the most frequent', () => {
  // QUICK_REENTRY happens more often; EARLY_EXIT costs more. The card is about cost.
  const card = coach.coachCard({ habits: habits([EARLY, QUICK, CUT]),
    period: { from: '2026-12-09', to: '2026-12-11', label: 'last 3 trading days' },
    worstTrade: worst });
  assert.strictEqual(card.flag, 'EARLY_EXIT');
  assert.match(card.headline, /Closed early — price kept going your way cost you \$3,800\.00\./);
});

test('the costs of two habits are NEVER added together', () => {
  // A trade can sit under several habits, so a total double-counts it.
  const card = coach.coachCard({ habits: habits([EARLY, QUICK, CUT]),
    period: { from: '2026-12-09', to: '2026-12-11', label: 'last 3 trading days' },
    worstTrade: worst });
  const sum = (3800 + 1212.13 + 373.25).toFixed(2);
  const text = `${card.heading} ${card.headline} ${card.support}`;
  assert.ok(!text.includes(sum), `the sum ${sum} must never appear`);
  assert.ok(!text.includes('5,385'), text);
  assert.strictEqual(card.cost, 3800, 'one habit, one number');
});

test('the supporting line counts the times and names the costliest example', () => {
  const card = coach.coachCard({ habits: habits([EARLY]),
    period: { from: '2026-12-11', to: '2026-12-11', label: 'today' }, worstTrade: worst });
  assert.match(card.support, /14 times/);
  assert.match(card.support, /11:02/);
  assert.match(card.support, /long/);
  assert.match(card.support, /\$437\.50/);
  assert.match(card.support, /17\.5/, 'what actually happened, from the stored rule');
});

test('with no example trade the supporting line still counts the times', () => {
  const card = coach.coachCard({ habits: habits([EARLY]),
    period: { from: '2026-12-11', to: '2026-12-11', label: 'today' }, worstTrade: null });
  assert.match(card.support, /14 times/);
  assert.ok(!/undefined|null|NaN/.test(card.support), card.support);
});

// ── Nothing to report ─────────────────────────────────────────────────

test('a period with no costly habit says so, and says it in green', () => {
  const card = coach.coachCard({ habits: habits([]),
    period: { from: '2026-12-11', to: '2026-12-11', label: 'today' }, worstTrade: null });
  assert.match(card.headline, /No costly habits (in )?today/i);
  assert.strictEqual(card.tone, 'clear');
  assert.strictEqual(card.flag, null);
  assert.strictEqual(card.trades, 0, 'and there is nothing to show');
});

test('habits that happened but cost nothing are not a leak', () => {
  const free = row('QUICK_REENTRY', 'Quick re-entry after a loss', 3, 0);
  const card = coach.coachCard({ habits: habits([free]),
    period: { from: '2026-12-11', to: '2026-12-11', label: 'today' }, worstTrade: null });
  assert.match(card.headline, /No costly habits/i);
  assert.strictEqual(card.tone, 'clear');
});

test('with no period at all the card says there is nothing yet', () => {
  const card = coach.coachCard({ habits: habits([EARLY]), period: null, worstTrade: null });
  assert.match(card.headline, /no trades|nothing/i);
  assert.strictEqual(card.flag, null);
});

// ── The heading and the button ────────────────────────────────────────

test('the heading names the card and the period', () => {
  const card = coach.coachCard({ habits: habits([EARLY]),
    period: { from: '2026-12-09', to: '2026-12-11', label: 'last 3 trading days' },
    worstTrade: worst });
  assert.match(card.heading, /COACH/);
  assert.match(card.heading, /BIGGEST LEAK/i);
  assert.match(card.heading, /last 3 trading days/i);
});

test('the button says how many trades it will show, and carries the range', () => {
  const card = coach.coachCard({ habits: habits([EARLY]),
    period: { from: '2026-12-09', to: '2026-12-11', label: 'last 3 trading days' },
    worstTrade: worst });
  assert.strictEqual(card.button, 'Show the 14 trades');
  assert.strictEqual(card.trades, 14);
  assert.deepStrictEqual(card.open, { flag: 'EARLY_EXIT', from: '2026-12-09', to: '2026-12-11' });
});

test('one trade reads as one trade', () => {
  const one = row('OVERSIZE', 'Larger size than usual', 1, 50);
  const card = coach.coachCard({ habits: habits([one]),
    period: { from: '2026-12-11', to: '2026-12-11', label: 'today' }, worstTrade: null });
  assert.strictEqual(card.button, 'Show the 1 trade');
  assert.match(card.support, /^1 time\b/);
});

test('there is no button when there is nothing to show', () => {
  const card = coach.coachCard({ habits: habits([]),
    period: { from: '2026-12-11', to: '2026-12-11', label: 'today' }, worstTrade: null });
  assert.strictEqual(card.button, null);
  assert.strictEqual(card.open, null);
});

// ── The words ─────────────────────────────────────────────────────────

test('nothing on the card says "revenge", "his" or anything about a motive', () => {
  const cards = [
    coach.coachCard({ habits: habits([EARLY, QUICK, CUT]),
      period: { from: '2026-12-09', to: '2026-12-11', label: 'last 3 trading days' },
      worstTrade: worst }),
    coach.coachCard({ habits: habits([]),
      period: { from: '2026-12-11', to: '2026-12-11', label: 'today' }, worstTrade: null }),
    coach.coachCard({ habits: habits([EARLY]), period: null, worstTrade: null }),
  ];
  for (const c of cards) {
    const text = `${c.heading} ${c.headline} ${c.support ?? ''} ${c.button ?? ''}`;
    for (const banned of ['revenge', 'his', 'him', 'tilt', 'greedy', 'fear', 'panic',
                          'should', 'mistake', 'bad', 'discipline']) {
      assert.ok(!new RegExp(`\\b${banned}\\b`, 'i').test(text), `"${banned}" in: ${text}`);
    }
  }
});

test('it speaks to Jim as "you"', () => {
  const card = coach.coachCard({ habits: habits([EARLY]),
    period: { from: '2026-12-11', to: '2026-12-11', label: 'today' }, worstTrade: worst });
  assert.match(`${card.headline} ${card.support}`, /\byou(r)?\b/i);
});

test('junk in gives a card, not a crash', () => {
  for (const bad of [undefined, {}, { habits: null, period: null, worstTrade: null }]) {
    const card = coach.coachCard(bad);
    assert.strictEqual(typeof card.headline, 'string');
    assert.ok(card.headline.length > 0);
  }
});
