'use strict';

/**
 * TVCM-65 — an old unpriceable session must never blank TODAY's P&L.
 *
 * On 2026-12-07 Jim had 73 live fills and the menu bar showed no figure at all. The feed
 * hard-failed every five seconds with
 *
 *     TVCM-LF-TRUNCATED: 2026-11-24 is not priced — out of TradingView's window,
 *                        and nothing older starts from a flat position
 *
 * which reads as "an old session is cut off, so you get nothing". Built on the REAL
 * payload captured from his account that lunchtime
 * (`tests/fixtures/live-feed-2026-12-07-carried-position.json`), these tests pin down
 * what was actually happening — and it was none of that.
 *
 * **2026-11-24 was a red herring.** A truncated old session has never blanked today, and
 * two tests here exist to keep it that way.
 *
 * What blanked today was **a fill AMP never reported**. Today's rows net five short while
 * the broker says flat, so the walk back from the broker's position cannot find a flat
 * point at today's open, no anchor exists anywhere, and the reader refuses the whole
 * account. TVCM can already solve that exact fill — `suggestMissingFill` returns
 * Buy 5 @ 7219.75, and with it today's gross is 817.50, which is AMP's own
 * `accountBalance − prevDayBalance` **to the cent**. It was never reached, because the
 * refusal happens first.
 */

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const lf = require(path.join(__dirname, '../../src/shared/live-feed.js'));
const corrections = require(path.join(__dirname, '../../src/shared/corrections.js'));
const { analyseFills } = require(path.join(__dirname, '../../src/shared/order-history.js'));

const PAYLOAD = require(path.join(__dirname, '../fixtures/live-feed-2026-12-07-carried-position.json'));
const TODAY = '2026-12-07';
const FEE = 0.59;

/** The fills the feed really derives from that payload, oldest first. */
function fillsOf(payload) {
  return lf.fillsFromPayload(payload, { mode: 'live' }).fills
    .slice().sort((a, b) => (String(a.fillTime) < String(b.fillTime) ? -1 : 1));
}

/** A minimal synthetic fill, so a constructed case reads as what it is testing. */
let synth = 0;
function fill(sessionDate, time, side, qty, price) {
  synth += 1;
  return {
    id: `f${synth}`, orderId: `f${synth}`, symbol: 'CME_MINI:MESZ2026',
    side, qty, price, fillTime: time, sessionDate, pointValue: 5,
  };
}

// ── What the real payload actually contains ─────────────────────────────

test('the fixture is the real shape: capped history, flat broker, 73 fills today', () => {
  assert.strictEqual(PAYLOAD.brokerId, 'amp');
  assert.strictEqual(PAYLOAD.historyTruncated, true);
  assert.strictEqual(PAYLOAD.ordersHistory.length, 500);
  assert.strictEqual(PAYLOAD.historyTotal, 650);
  assert.strictEqual(lf.sumPositionQty(PAYLOAD.positions), 0, 'the broker says flat');
  assert.strictEqual(fillsOf(PAYLOAD).filter(f => f.sessionDate === TODAY).length, 73);
});

test('no account number survives into the fixture', () => {
  const text = JSON.stringify(PAYLOAD);
  assert.ok(!/1877382/.test(text), "TradingView's account id must not be in a committed file");
  assert.ok(!/154683/.test(text), "nor AMP's");
  assert.match(PAYLOAD.account, /^…\d{4}$/);
});

// ── The premise, under test: does a truncated OLD session blank today? ──
//
// It does not. Both of these have a cut-short history whose oldest visible session is
// unreachable, and in both TODAY still prices, because the walk back passes through zero
// at today's own first fill — which is all today has ever needed.

test('an unreachable oldest session does not stop today pricing', () => {
  const fills = [
    fill('2026-12-03', '2026-12-03 09:00:00', 'Buy', 5, 7000),   // the window's edge
    fill('2026-12-03', '2026-12-03 09:05:00', 'Sell', 5, 7010),
    fill('2026-12-04', '2026-12-04 09:00:00', 'Buy', 5, 7020),
    fill('2026-12-04', '2026-12-04 09:05:00', 'Sell', 5, 7030),
    fill(TODAY, '2026-12-07 09:00:00', 'Buy', 5, 7040),
    fill(TODAY, '2026-12-07 09:05:00', 'Sell', 5, 7050),
  ];
  const a = lf.anchorFills(fills, 0, { historyTruncated: true, currentSession: TODAY });
  assert.strictEqual(a.anchored, true, 'the gate must not shut over an old session');
  assert.deepStrictEqual(a.outOfWindowSessions, ['2026-12-03'], 'only that one is unpriced');
  assert.ok(a.coveredSessions.includes(TODAY), `today must price: ${JSON.stringify(a.coveredSessions)}`);
  assert.strictEqual(a.todayPriceable, true);
});

test('an unreachable oldest session that carried a position still does not blank today', () => {
  // The harder shape: the dropped session leaves +5 and the next gives it back, so the
  // ledger cannot be anchored before today — but today itself opens flat.
  const fills = [
    fill('2026-12-03', '2026-12-03 09:00:00', 'Buy', 5, 7000),    // dropped: nets +5
    fill('2026-12-04', '2026-12-04 09:00:00', 'Sell', 5, 7030),   // nets -5
    fill(TODAY, '2026-12-07 09:00:00', 'Buy', 5, 7040),
    fill(TODAY, '2026-12-07 09:05:00', 'Sell', 5, 7050),
  ];
  const a = lf.anchorFills(fills, 0, { historyTruncated: true, currentSession: TODAY });
  assert.strictEqual(a.anchored, true);
  assert.strictEqual(a.todayPriceable, true, 'today still prices from its own flat open');
  assert.ok(a.droppedSessions.includes('2026-12-04'), 'the session that cannot be priced is named');
});

// ── What really blanked 2026-12-07 ──────────────────────────────────────

test("today's rows are complete as AMP reports them, and still five short of the broker", () => {
  const all = fillsOf(PAYLOAD);
  const today = all.filter(f => f.sessionDate === TODAY);

  // AMP keeps the current session in orders(), which carries no 500-row cap, so the
  // truncation cannot have hidden any of today: every row is Filled or Cancelled, none
  // is part-filled, and the feed skipped nothing.
  assert.strictEqual(PAYLOAD.orders.length, 109);
  assert.strictEqual(PAYLOAD.orders.filter(o => Number(o.filledQty) > 0).length, 73);
  assert.strictEqual(PAYLOAD.orders.filter(o =>
    Number(o.filledQty) > 0 && Number(o.filledQty) !== Number(o.qty)).length, 0);
  assert.strictEqual(lf.fillsFromPayload(PAYLOAD, { mode: 'live' }).skipped.length, 0);

  // And yet they net five short of a broker that says flat. One of the two is wrong, and
  // it is not the broker: priced from flat the book reaches -10 twice, which a trader who
  // works in five lots did not do.
  assert.strictEqual(today.reduce((n, f) => n + lf.signedQty(f), 0), -5);
  assert.strictEqual(lf.sumPositionQty(PAYLOAD.positions), 0);
  let pos = 0, beyondFiveLots = 0;
  for (const f of today) { pos += lf.signedQty(f); if (Math.abs(pos) > 5) beyondFiveLots += 1; }
  assert.strictEqual(beyondFiveLots, 2);
});

test('the missing fill is solvable, exactly, from the balance AMP already publishes', () => {
  const today = fillsOf(PAYLOAD).filter(f => f.sessionDate === TODAY);
  const ampPl = PAYLOAD.balances.accountBalance - PAYLOAD.balances.prevDayBalance;
  assert.strictEqual(Number(ampPl.toFixed(2)), 817.50);

  const s = corrections.suggestMissingFill({
    fills: today, brokerQty: lf.sumPositionQty(PAYLOAD.positions), brokerGross: ampPl,
  });
  assert.ok(s, 'TVCM can already work out which fill is missing');
  assert.strictEqual(s.side, 'Buy');
  assert.strictEqual(s.qty, 5);
  assert.strictEqual(s.price, 7219.75);
  assert.strictEqual(s.needsPrice, false, 'the balance pins the price, so nothing is guessed');
  assert.strictEqual(s.windowFrom, '2026-12-07 10:30:07');
  assert.strictEqual(s.windowTo, '2026-12-07 11:27:32');

  // With it, the day is the broker's day.
  const added = { id: 'x', orderId: 'x', symbol: today[0].symbol, side: s.side, qty: s.qty,
                  price: s.price, fillTime: s.windowTo, sessionDate: TODAY, pointValue: 5 };
  const r = analyseFills(today.concat([added]).sort((a, b) =>
    String(a.fillTime) < String(b.fillTime) ? -1 : 1), { perContractSideFee: FEE }).sessions[0];
  assert.strictEqual(r.grossPnl, 817.50, "today's gross must match AMP to the cent");
  assert.strictEqual(r.openPositionAtEnd, 0, 'and end where the broker says it is');
  assert.strictEqual(r.contractSides, 362);
  assert.strictEqual(r.fees, 213.58);
  assert.strictEqual(r.netPnl, 603.92);
});

test('2026-11-24 is reported not priced, because the window cuts into it', () => {
  const a = lf.anchorFills(fillsOf(PAYLOAD), 0, { historyTruncated: true, currentSession: TODAY });
  assert.deepStrictEqual(a.outOfWindowSessions, ['2026-11-24']);
});

test('the refusal must blame the missing fill, not an old session', () => {
  const a = lf.anchorFills(fillsOf(PAYLOAD), 0, { historyTruncated: true, currentSession: TODAY });
  assert.strictEqual(a.todayPriceable, false, 'today genuinely cannot be priced as it stands');
  // The sentence Jim reads decides where he looks. "2026-11-24 is out of the window" sent
  // him to the wrong place; the rows disagreeing with the broker is the thing to act on.
  assert.match(a.reason, /2026-12-07/, 'it must name today');
  assert.match(a.reason, /5 contract|five contract|missing fill|disagree/i,
    `it must name the shortfall against the broker, got: ${a.reason}`);
  assert.ok(!/^2026-11-24 is not priced/.test(a.reason),
    `it must not open by blaming the old session: ${a.reason}`);
});

test('a wrong number is never published for a day whose rows do not add up', () => {
  // Priced as though the rows were complete, the engine makes +961.25 gross and ends five
  // short — $143.75 away from the broker's figure and a position the broker denies.
  const today = fillsOf(PAYLOAD).filter(f => f.sessionDate === TODAY);
  const wrong = analyseFills(today, { perContractSideFee: FEE }).sessions[0];
  assert.strictEqual(wrong.grossPnl, 961.25);
  assert.strictEqual(wrong.openPositionAtEnd, -5);

  const a = lf.anchorFills(fillsOf(PAYLOAD), 0, { historyTruncated: true, currentSession: TODAY });
  assert.deepStrictEqual(a.fills, [], 'so nothing is published');
});

test('the shortfall against the broker is reported, so the caller can offer the fix', () => {
  const a = lf.anchorFills(fillsOf(PAYLOAD), 0, { historyTruncated: true, currentSession: TODAY });
  // This is what lets the reader reach for suggestMissingFill instead of just refusing.
  assert.strictEqual(a.todayShortfall, 5,
    'today is five contracts short of the position the broker proves');
});

// ── The failure path must carry the fix, not just the refusal ───────────

test('a refusal caused by a short day offers the missing fill', () => {
  const fills = fillsOf(PAYLOAD);
  const a = lf.anchorFills(fills, 0, { historyTruncated: true, currentSession: TODAY });
  const offered = lf.suggestOnFailure(a, fills, {
    currentSession: TODAY,
    brokerQty: lf.sumPositionQty(PAYLOAD.positions),
    brokerGross: PAYLOAD.balances.accountBalance - PAYLOAD.balances.prevDayBalance,
    suggest: corrections.suggestMissingFill,
    describe: corrections.suggestionText,
  });
  assert.ok(offered, 'the one thing Jim can act on must survive the refusal');
  assert.strictEqual(offered.side, 'Buy');
  assert.strictEqual(offered.qty, 5);
  assert.strictEqual(offered.price, 7219.75);
  assert.match(offered.text, /Buy 5 @ 7219\.75/);
});

test('a refusal with nothing to suggest offers nothing, and does not throw', () => {
  const a = lf.anchorFills([], null, { currentSession: TODAY });
  assert.strictEqual(lf.suggestOnFailure(a, [], {
    currentSession: TODAY, brokerQty: null, brokerGross: null,
    suggest: corrections.suggestMissingFill, describe: corrections.suggestionText,
  }), null);
  // A solver that blows up must not take the read down with it: the refusal still stands.
  assert.strictEqual(lf.suggestOnFailure(a, [], {
    currentSession: TODAY, brokerQty: 0, brokerGross: 0,
    suggest: () => { throw new Error('boom'); }, describe: () => 'x',
  }), null);
});

test('a day that is merely unanchored for other reasons is not blamed on a missing fill', () => {
  // Today agrees with the broker; the ledger simply cannot be anchored further back.
  const fills = [
    fill('2026-12-03', '2026-12-03 09:00:00', 'Buy', 5, 7000),
    fill(TODAY, '2026-12-07 09:00:00', 'Buy', 5, 7040),
    fill(TODAY, '2026-12-07 09:05:00', 'Sell', 5, 7050),
  ];
  const a = lf.anchorFills(fills, 5, { historyTruncated: true, currentSession: TODAY });
  assert.strictEqual(a.todayShortfall, 5, 'the carry is real, not a missing fill');
  assert.strictEqual(lf.suggestOnFailure(a, fills, {
    currentSession: TODAY, brokerQty: 5, brokerGross: null,
    suggest: corrections.suggestMissingFill, describe: corrections.suggestionText,
  }), null, 'with no broker gross there is nothing to solve the price from');
});

// ── TVCM-65 Task 2: two numbers, one account ────────────────────────────
//
// `currentAccount()` answers 1877382; Jim's AMP account is 154683. Probed read-only on
// 2026-12-07, the broker settles it in one line:
//
//     accountsMetainfo() -> [{ id: 1877382, name: "154683", currency: "USD" }]
//
// TradingView's internal broker-account id, and AMP's own account number as its name.
// One account. Wherever TVCM says which account it is reading, it must lead with the
// number Jim's statements use.

test('the account is named by AMP first, with TradingView\'s id after it', () => {
  assert.strictEqual(lf.accountLabel({ account: '1877382', accountName: '154683' }),
    '154683 (TradingView 1877382)');
});

test('a broker that offers only one of the two still reads sensibly', () => {
  assert.strictEqual(lf.accountLabel({ account: '1877382', accountName: null }), '1877382');
  assert.strictEqual(lf.accountLabel({ account: null, accountName: '154683' }), '154683');
  assert.strictEqual(lf.accountLabel({ account: null, accountName: null }), '?');
  assert.strictEqual(lf.accountLabel(null), '?');
  // Paper reports the same string twice; saying it twice would be noise.
  assert.strictEqual(lf.accountLabel({ account: '9', accountName: '9' }), '9');
});

test('the page expression asks for the account name as well as the id', () => {
  const expr = lf.liveFeedExpression();
  assert.match(expr, /accountsMetainfo/, 'the mapping only exists there');
  assert.match(expr, /out\.accountName/);
});
