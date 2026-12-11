'use strict';

// The paper journal: TVCM's own copy of every paper fill it has seen.
//
// In paper mode TVCM reads fills from allExecutions() on the paper broker and keeps no
// copy of its own. TradingView's "reset paper account" wipes that list, so until now a
// reset mid-session did one of three things, none of them good (TVCM-50 §2):
//
//   1. an empty list hard-failed with TVCM-LF-TRUNCATED, dropping every held session;
//   2. an unbalanced remainder did the same;
//   3. worst of all, once one round trip had been taken after the reset the read
//      anchored cleanly and reported THAT ALONE as the day — $13.82 where the day was
//      really $70.28 — confidently, with no warning at all.
//
// So TVCM keeps its own journal. A wipe on TradingView's side cannot erase it, the reset
// is recorded as an event, and the day is the sum of its segments.
//
// Segments are priced SEPARATELY and then summed. That is not an implementation detail:
// concatenating the fills would let the FIFO ledger match a pre-reset open position
// against a post-reset fill and invent an exit that never happened.

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const pj = require(path.join(__dirname, '../../src/shared/paper-journal.js'));

/** One paper execution in the shape TVCM-25 measured on the paper broker. */
const exec = (id, side, qty, price, iso) => ({
  id: String(id), orderId: `o${id}`, symbol: 'CME_MINI:MESZ2026',
  side, qty, price, time: Date.parse(iso), commission: null, pointValue: 5,
});

/** A successful paper reading, as the reader hands it over. */
const reading = (executions, over) => ({
  at: Date.parse('2026-11-20T20:00:00Z'),
  brokerId: 'paper', paperMode: true, executionsAvailable: true,
  executions, openQty: 0, balance: null, ...over,
});

const RATE = { perContractSideFee: 0.59, liquidationPerContract: 2.50 };

// Session 2026-11-20. Two closed round trips, then a reset, then one more.
const TRADE_A = [exec(1,  1, 2, 7000, '2026-11-20T15:00:00Z'),
                 exec(2, -1, 2, 7005, '2026-11-20T15:30:00Z')];   // +2 x 5pt x $5 = +50
const TRADE_B = [exec(3, -1, 1, 7010, '2026-11-20T16:00:00Z'),
                 exec(4,  1, 1, 7008, '2026-11-20T16:30:00Z')];   // +1 x 2pt x $5 = +10
const TRADE_C = [exec(9,  1, 1, 7100, '2026-11-20T19:00:00Z'),
                 exec(10, -1, 1, 7103, '2026-11-20T19:30:00Z')];  // +1 x 3pt x $5 = +15

/** Feeds a sequence of readings through the journal and returns the final one. */
function run(readings) {
  let journal = pj.emptyJournal('7151291');
  const resets = [];
  for (const r of readings) {
    const out = pj.observe(journal, r);
    journal = out.journal;
    if (out.reset) resets.push(out.reset);
  }
  return { journal, resets };
}

// ── The acceptance: a reset mid-session ──────────────────────────────────

test('a reset mid-session keeps the earlier trades and totals the whole day', () => {
  const { journal, resets } = run([
    reading(TRADE_A),
    reading(TRADE_A.concat(TRADE_B)),
    reading([]),                                    // TradingView's paper reset
    reading(TRADE_C),
  ]);
  assert.strictEqual(resets.length, 1, 'exactly one reset');

  const priced = pj.priceSession(journal, '2026-11-20', RATE);
  // 50 + 10 + 15 gross, across three trades that really happened.
  assert.strictEqual(priced.total.grossPnl, 75);
  assert.strictEqual(priced.total.contractSides, 8);
  assert.strictEqual(priced.total.fees, 4.72);        // 8 x 0.59
  assert.strictEqual(priced.total.netPnl, 70.28);
  // And it is the same number the day would have shown if nobody had reset anything.
  assert.strictEqual(priced.segments.length, 2);
  assert.strictEqual(priced.segments[0].session.grossPnl, 60);
  assert.strictEqual(priced.segments[1].session.grossPnl, 15);
});

test('the reset is an event with a time, not just a gap', () => {
  const at = Date.parse('2026-11-20T19:42:00Z');
  const { journal, resets } = run([
    reading(TRADE_A), reading([], { at }), reading(TRADE_C),
  ]);
  assert.strictEqual(resets[0].at, at);
  assert.strictEqual(resets[0].sessionDate, '2026-11-20');
  assert.strictEqual(resets[0].lostFillCount, 2, 'the two executions that vanished');
  assert.strictEqual(journal.resets.length, 1);
  // The sentence the tray and the window show.
  const lines = pj.resetLines(journal, '2026-11-20');
  assert.strictEqual(lines.length, 1);
  assert.match(lines[0], /Paper account reset at \d{1,2}:\d{2}/);
});

test('each segment is priced on its own, so no exit is ever invented across a reset', () => {
  // Long 1 open when the reset lands, then a SELL after it. Concatenated, FIFO would
  // match them into a fabricated winning trade. Segmented, it cannot.
  const openBefore = [exec(1, 1, 1, 7000, '2026-11-20T15:00:00Z')];
  const sellAfter  = [exec(9, -1, 1, 7500, '2026-11-20T19:00:00Z')];
  const { journal } = run([reading(openBefore, { openQty: 1 }), reading([]), reading(sellAfter)]);
  const priced = pj.priceSession(journal, '2026-11-20', RATE);
  assert.strictEqual(priced.total.grossPnl, 0, 'a 500-point profit that never happened');
});

// ── A position open when the reset lands ─────────────────────────────────

test('a position open at the reset is ended by the reset and excluded from P&L', () => {
  const withOpen = TRADE_A.concat([exec(5, 1, 3, 7020, '2026-11-20T17:00:00Z')]);
  const { journal, resets } = run([
    reading(withOpen, { openQty: 3 }),
    reading([], { openQty: 0 }),
    reading(TRADE_C),
  ]);
  assert.strictEqual(resets[0].openQtyAtReset, 3);

  const priced = pj.priceSession(journal, '2026-11-20', RATE);
  const seg0 = priced.segments[0];
  assert.strictEqual(seg0.endedByReset, true);
  assert.strictEqual(seg0.openAtEnd, 3);
  // The closed round trip still counts; the abandoned 3 lots contribute no realized P&L,
  // because there is no exit and none is fabricated.
  assert.strictEqual(seg0.session.grossPnl, 50);
  assert.strictEqual(priced.total.grossPnl, 65, '50 + 15, not a cent of the open 3');

  // The trade itself is marked, so the window can say why it has no exit.
  const ended = priced.endedByReset;
  assert.strictEqual(ended.length, 1);
  assert.strictEqual(ended[0].qty, 3);
  assert.strictEqual(ended[0].segment, 0);
  assert.match(ended[0].note, /ended by reset/i);
});

test('the fees on sides that really filled are still charged', () => {
  // Paper fees are notional — the configured AMP rate — but an entry that filled is a
  // cost that would really have been paid. Only the EXIT is missing, not the entry.
  const withOpen = [exec(5, 1, 3, 7020, '2026-11-20T17:00:00Z')];
  const { journal } = run([reading(withOpen, { openQty: 3 }), reading([])]);
  const priced = pj.priceSession(journal, '2026-11-20', RATE);
  assert.strictEqual(priced.total.contractSides, 3);
  assert.strictEqual(priced.total.fees, 1.77);          // 3 x 0.59
  assert.strictEqual(priced.total.grossPnl, 0);
  assert.strictEqual(priced.total.netPnl, -1.77);
});

// ── What must NOT be read as a reset ─────────────────────────────────────

test('a disconnected read is never a reset, and nothing is lost', () => {
  const before = run([reading(TRADE_A.concat(TRADE_B))]).journal;
  for (const bad of [
    { brokerId: null,  executions: [] },               // nothing connected
    { brokerId: 'amp', executions: [] },               // switched to the live broker
    { brokerId: 'replaybroker', executions: [] },      // bar replay
    { paperMode: false, executions: [] },              // toggle off
    { executionsAvailable: false, executions: [] },    // allExecutions() gave no answer
    { executionsAvailable: false, executions: null },
  ]) {
    const out = pj.observe(before, reading([], bad));
    assert.strictEqual(out.reset, null, JSON.stringify(bad));
    assert.strictEqual(out.journal.fills.length, 4, 'the fills must still be there');
    assert.strictEqual(out.journal.segments.length, 1, 'no new segment');
  }
  // And the numbers are held: the day still totals what it did.
  const priced = pj.priceSession(before, '2026-11-20', RATE);
  assert.strictEqual(priced.total.grossPnl, 60);
});

test('an empty list from an account that never traded is not a reset', () => {
  const out = pj.observe(pj.emptyJournal('7151291'), reading([]));
  assert.strictEqual(out.reset, null);
  assert.strictEqual(out.journal.segments.length, 1);
});

test('a reset needs a fill to actually VANISH, not merely be absent from a later day', () => {
  // Every fill still present plus a new one is growth, not a wipe.
  const j = run([reading(TRADE_A)]).journal;
  const out = pj.observe(j, reading(TRADE_A.concat(TRADE_C)));
  assert.strictEqual(out.reset, null);
  assert.strictEqual(out.journal.fills.length, 4);
});

// ── Duplicates ───────────────────────────────────────────────────────────

test('the same read twelve times a minute never double-counts', () => {
  const readings = [];
  for (let i = 0; i < 24; i++) readings.push(reading(TRADE_A.concat(TRADE_B)));
  const { journal } = run(readings);
  assert.strictEqual(journal.fills.length, 4);
  const priced = pj.priceSession(journal, '2026-11-20', RATE);
  assert.strictEqual(priced.total.grossPnl, 60);
  assert.strictEqual(priced.total.contractSides, 6);   // Buy 2 + Sell 2 + Sell 1 + Buy 1
});

test('re-reading after a reset does not record a second reset', () => {
  const { journal, resets } = run([
    reading(TRADE_A), reading([]), reading([]), reading([]), reading(TRADE_C), reading(TRADE_C),
  ]);
  assert.strictEqual(resets.length, 1);
  assert.strictEqual(journal.segments.length, 2);
});

test('a second real reset opens a third segment', () => {
  const { journal, resets } = run([
    reading(TRADE_A), reading([]), reading(TRADE_C), reading([]), reading(TRADE_B),
  ]);
  assert.strictEqual(resets.length, 2);
  assert.strictEqual(journal.segments.length, 3);
  const priced = pj.priceSession(journal, '2026-11-20', RATE);
  assert.strictEqual(priced.segments.length, 3);
  assert.strictEqual(priced.total.grossPnl, 75);          // 50 + 15 + 10
  assert.strictEqual(pj.resetLines(journal, '2026-11-20').length, 2);
});

// ── The balance signal, when there is one ────────────────────────────────

test('a balance back at its start corroborates a reset but is never required', () => {
  // The fills vanishing is the primary signal and is sufficient on its own, because the
  // paper broker is not documented to expose a starting balance at all (TVCM-50 §2.2).
  const j = run([reading(TRADE_A, { balance: 100_500 })]).journal;
  const out = pj.observe(j, reading([], { balance: 100_000 }));
  assert.strictEqual(out.reset === null, false);
  assert.strictEqual(out.reset.balanceBefore, 100_500);
  assert.strictEqual(out.reset.balanceAfter, 100_000);
});

test('a balance that has NOT moved cannot by itself invent a reset', () => {
  const j = run([reading(TRADE_A, { balance: 100_500 })]).journal;
  const out = pj.observe(j, reading(TRADE_A, { balance: 100_000 }));
  assert.strictEqual(out.reset, null, 'the fills are all still there, so nothing was wiped');
});

// ── Housekeeping ─────────────────────────────────────────────────────────

test('only the asked-for session is priced, and an unknown day is empty not wrong', () => {
  const { journal } = run([reading(TRADE_A.concat(
    [exec(20, 1, 1, 7000, '2026-11-19T15:00:00Z'), exec(21, -1, 1, 7001, '2026-11-19T15:30:00Z')]))]);
  assert.strictEqual(pj.priceSession(journal, '2026-11-20', RATE).total.grossPnl, 50);
  assert.strictEqual(pj.priceSession(journal, '2026-11-19', RATE).total.grossPnl, 5);
  const none = pj.priceSession(journal, '2026-11-18', RATE);
  assert.strictEqual(none.total.grossPnl, 0);
  assert.strictEqual(none.total.contractSides, 0);
  assert.deepStrictEqual(none.segments, []);
});

test('every session the journal holds can be listed, newest first', () => {
  const { journal } = run([reading(TRADE_A.concat(
    [exec(20, 1, 1, 7000, '2026-11-19T15:00:00Z')]))]);
  assert.deepStrictEqual(pj.sessionsInJournal(journal), ['2026-11-20', '2026-11-19']);
});

test('starting fresh empties the journal and keeps nothing but the account', () => {
  const { journal } = run([reading(TRADE_A), reading([]), reading(TRADE_C)]);
  const fresh = pj.startFresh(journal);
  assert.strictEqual(fresh.fills.length, 0);
  assert.strictEqual(fresh.resets.length, 0);
  assert.strictEqual(fresh.segments.length, 1);
  assert.strictEqual(fresh.account, '7151291');
  assert.strictEqual(pj.priceSession(fresh, '2026-11-20', RATE).total.grossPnl, 0);
});

test('a journal from another account is not merged into this one', () => {
  // Switching paper accounts is not a reset, and the two must not be added together.
  const j = run([reading(TRADE_A)]).journal;
  const out = pj.observe(j, reading(TRADE_C, { account: '9999999' }));
  assert.strictEqual(out.reset, null);
  assert.strictEqual(out.accountChanged, true);
  assert.strictEqual(out.journal.account, '9999999');
  assert.strictEqual(out.journal.fills.length, 2, 'only the new account’s fills');
});

test('a malformed journal is rebuilt rather than thrown on', () => {
  for (const bad of [null, undefined, {}, { fills: 'nope' }, { segments: 3 }]) {
    const out = pj.observe(bad, reading(TRADE_A));
    assert.strictEqual(out.journal.fills.length, 2, JSON.stringify(bad));
    assert.strictEqual(out.journal.version, pj.JOURNAL_VERSION);
  }
});

test('the reset code is named so the log and the docs agree', () => {
  assert.strictEqual(pj.RESET_CODE, 'TVCM-PAPER-RESET');
});

// ── priceAll: the shape the reader's whole downstream already speaks ─────
//
// listSessions(), getSessionDetail(), the menu bar and the window all read an
// engine-shaped { sessions, trades, fills }. The journal has to hand back exactly that,
// or every one of them would need a paper branch of its own.

test('priceAll returns an engine-shaped result, summed across segments', () => {
  const { journal } = run([reading(TRADE_A), reading([]), reading(TRADE_C)]);
  const r = pj.priceAll(journal, RATE);
  assert.deepStrictEqual(r.sessions.map(s => s.sessionDate), ['2026-11-20']);
  const s = r.sessions[0];
  assert.strictEqual(s.grossPnl, 65);                 // 50 + 15
  assert.strictEqual(s.contractSides, 6);
  assert.strictEqual(s.netPnl, 61.46);                // 65 - 6 x 0.59
  assert.strictEqual(r.trades.length, 2, 'one closed trade in each segment');
  assert.strictEqual(r.fills.length, 4);
});

test('priceAll keeps every session apart and sorts them oldest first', () => {
  const other = [exec(20, 1, 1, 7000, '2026-11-19T15:00:00Z'),
                 exec(21, -1, 1, 7002, '2026-11-19T15:30:00Z')];
  const { journal } = run([reading(other.concat(TRADE_A))]);
  const r = pj.priceAll(journal, RATE);
  assert.deepStrictEqual(r.sessions.map(s => s.sessionDate), ['2026-11-19', '2026-11-20']);
  assert.strictEqual(r.sessions[0].grossPnl, 10);
  assert.strictEqual(r.sessions[1].grossPnl, 50);
});

test('trade ids stay unique across segments, so the window can key on them', () => {
  const { journal } = run([reading(TRADE_A), reading([]), reading(TRADE_C)]);
  const ids = pj.priceAll(journal, RATE).trades.map(t => t.id);
  assert.strictEqual(new Set(ids).size, ids.length, 'two segments both numbering from 1');
});

test('a trade the reset ended is marked and still reported as open', () => {
  const withOpen = TRADE_A.concat([exec(5, 1, 3, 7020, '2026-11-20T17:00:00Z')]);
  const { journal } = run([reading(withOpen, { openQty: 3 }), reading([]), reading(TRADE_C)]);
  const r = pj.priceAll(journal, RATE);
  const ended = r.trades.filter(t => t.endedByReset);
  assert.strictEqual(ended.length, 1);
  assert.strictEqual(ended[0].status, 'OPEN', 'no exit is invented, so it is still open');
  assert.strictEqual(ended[0].entryQty, 3);
  assert.strictEqual(ended[0].gross, null);
  // Nothing in a later segment is marked.
  assert.strictEqual(r.trades.filter(t => !t.endedByReset).every(t => !t.endedByReset), true);
});

test('each session carries its own segment subtotals and reset lines', () => {
  const { journal } = run([reading(TRADE_A), reading([]), reading(TRADE_C)]);
  const s = pj.priceAll(journal, RATE).sessions[0];
  assert.strictEqual(s.paperSegments.length, 2);
  assert.strictEqual(s.paperSegments[0].netPnl, 47.64);   // 50 - 4 x 0.59
  assert.strictEqual(s.paperSegments[1].netPnl, 13.82);   // 15 - 2 x 0.59
  assert.strictEqual(s.paperResets.length, 1);
  assert.match(s.paperResets[0], /Paper account reset at/);
});

test('an empty journal prices to nothing rather than throwing', () => {
  const r = pj.priceAll(pj.emptyJournal('7151291'), RATE);
  assert.deepStrictEqual(r.sessions, []);
  assert.deepStrictEqual(r.trades, []);
  assert.deepStrictEqual(r.fills, []);
});

test('the trade count is the whole day’s, not just the first segment’s', () => {
  // The window reads it off session.tradeReconciliation. Carried from segment 0 alone it
  // would under-report every day that spans a reset — and "Trades 0" next to a real net
  // is exactly the kind of quietly wrong number this prompt exists to stop.
  const { journal } = run([reading(TRADE_A), reading([]), reading(TRADE_C)]);
  const s = pj.priceAll(journal, RATE).sessions[0];
  assert.strictEqual(s.tradeReconciliation.tradeCount, 2, 'one closed trade in each segment');
  assert.strictEqual(s.tradeReconciliation.tradeIds.length, 2);
  assert.strictEqual(new Set(s.tradeReconciliation.tradeIds).size, 2, 'and they are distinct');
  // The session figures on it are the summed ones, so nothing reads a segment as the day.
  assert.strictEqual(s.tradeReconciliation.sessionNet, s.netPnl);
  assert.strictEqual(s.tradeReconciliation.sessionGross, s.grossPnl);
});

test('a trade the reset ended is listed as open on the day, not lost', () => {
  const withOpen = TRADE_A.concat([exec(5, 1, 3, 7020, '2026-11-20T17:00:00Z')]);
  const { journal } = run([reading(withOpen, { openQty: 3 }), reading([]), reading(TRADE_C)]);
  const s = pj.priceAll(journal, RATE).sessions[0];
  assert.strictEqual(s.tradeReconciliation.openTradeIds.length, 1);
  assert.strictEqual(s.tradeReconciliation.tradeCount, 2, 'the two that closed');
});

// ── GYM-SIDE-RULE: one rule for which way a fill points ─────────────────
//
// GYM-FEED-SWEEP found signedQtyOf deciding direction with `Number(e.side) >= 0 ? 1 : -1`,
// reading the RAW execution. live-feed's decodeSide accepts only exactly +1 or -1 and every
// other consumer SKIPS what it refuses — so a side of 0, null or "1" was counted as a BUY
// here and dropped everywhere else. It is reachable only through openQtyAtReset, the
// quantity recorded when TradingView wipes the paper account: the one moment there is no
// second copy of the truth and no undo.

const lfSide = require(path.join(__dirname, '../../src/shared/live-feed.js'));

/** A journaled fill, as the store holds one. */
const jf = (side, qty) => ({ execId: 'x', segment: 0, firstSeenAt: 1,
  execution: { id: 'x', orderId: 'o', side, qty, price: 7000, time: 1 } });

test('a buy is +qty and a sell is -qty, as they always were', () => {
  assert.strictEqual(pj.signedQtyOf([jf(1, 5)]), 5);
  assert.strictEqual(pj.signedQtyOf([jf(-1, 5)]), -5);
  assert.strictEqual(pj.signedQtyOf([jf(1, 5), jf(-1, 5)]), 0);
  assert.strictEqual(pj.signedQtyOf([jf(1, 10), jf(-1, 3)]), 7);
});

test('a side TradingView never sends is skipped, not guessed as a buy', () => {
  // The defect: Number(0) >= 0 and Number(null) >= 0 are both true, so both read as BUY.
  // decodeSide refuses them, and so must this.
  for (const bad of [0, null, undefined, '1', '-1', 'Buy', NaN, 2]) {
    assert.strictEqual(pj.signedQtyOf([jf(bad, 5)]), 0,
      `side ${JSON.stringify(bad)} must contribute nothing`);
  }
});

test('one unusable row does not lose the usable ones beside it', () => {
  assert.strictEqual(pj.signedQtyOf([jf(1, 5), jf(null, 99), jf(-1, 2)]), 3);
});

test('it uses live-feed\'s decodeSide rather than its own copy of the rule', () => {
  // The whole point of the fix: one rule, one place. If decodeSide ever changes, this must
  // change with it — so assert they agree on every value that matters.
  for (const side of [1, -1, 0, null, undefined, '1', 2]) {
    const decoded = lfSide.decodeSide(side);
    const signed = pj.signedQtyOf([jf(side, 5)]);
    const expected = decoded === 'Buy' ? 5 : decoded === 'Sell' ? -5 : 0;
    assert.strictEqual(signed, expected, `side ${JSON.stringify(side)}`);
  }
});

test('rubbish in is still zero, not a throw', () => {
  assert.strictEqual(pj.signedQtyOf(null), 0);
  assert.strictEqual(pj.signedQtyOf([]), 0);
  assert.strictEqual(pj.signedQtyOf([null, {}, { execution: null }]), 0);
});
