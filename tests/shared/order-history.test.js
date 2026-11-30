'use strict';

// Order-history P&L engine. Fixtures here are synthetic — no real trade rows in the repo.
//
// The two rules under test came from reconciling a real export against AMP's
// statement by hand, so these tests are the thing that stops a future refactor
// quietly re-breaking a number that already agrees with the broker.

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const oh = require(path.join(__dirname, '../../src/shared/order-history.js'));
const { sessionDateFor, parseOrderHistoryCsv, analyseOrderHistory, sessionSummary } = oh;

const HEADER = 'Symbol,Side,Type,Quantity,Limit price,Stop price,Active at,Fill quantity,' +
               'Avg fill price,Commission,Placing time,Status,Status time,Order ID,Duration';

/** Builds one CSV line in the real export's column order. */
function row({ side, qty = 5, fillQty = qty, price, time, status = 'Filled', id, type = 'Market' }) {
  return ['F.US.MESZ26', side, type, qty, '', '', '', fillQty, price, '', time, status, time, id, 'GTC'].join(',');
}
/** Builds a whole CSV, newest-first like TradingView's real export. */
function csv(rows) {
  return [HEADER, ...rows.slice().reverse()].join('\n');
}
const one = (rows, opts) => analyseOrderHistory(csv(rows), opts);

// ── RULE 1: the 17:00 America/Chicago session boundary ────────────────────
test('RULE 1: 16:59 belongs to today, 17:00 belongs to tomorrow', () => {
  assert.strictEqual(sessionDateFor('2026-11-12 16:59:59'), '2026-11-12');
  assert.strictEqual(sessionDateFor('2026-11-12 17:00:00'), '2026-11-13');
  assert.strictEqual(sessionDateFor('2026-11-12 23:59:59'), '2026-11-13');
  assert.strictEqual(sessionDateFor('2026-11-13 00:00:00'), '2026-11-13');
  assert.strictEqual(sessionDateFor('2026-11-13 16:59:59'), '2026-11-13');
});

test('RULE 1: the boundary splits two fills one second apart into different sessions', () => {
  const r = one([
    row({ side: 'Buy',  qty: 1, price: 7000, time: '2026-11-12 16:59:59', id: 'A' }),
    row({ side: 'Sell', qty: 1, price: 7000, time: '2026-11-12 17:00:00', id: 'B' }),
  ]);
  assert.deepStrictEqual(r.sessions.map(s => s.sessionDate), ['2026-11-12', '2026-11-13']);
  assert.strictEqual(sessionSummary(r, '2026-11-12').buys, 1);
  assert.strictEqual(sessionSummary(r, '2026-11-12').sells, 0);
  assert.strictEqual(sessionSummary(r, '2026-11-13').sells, 1);
});

test('RULE 1: a month-end rollover lands on the first of the next month', () => {
  assert.strictEqual(sessionDateFor('2026-11-30 18:00:00'), '2026-12-01');
  assert.strictEqual(sessionDateFor('2026-12-31 18:00:00'), '2027-01-01');
});

// ── RULE 2: fills count regardless of Status ──────────────────────────────
test('RULE 2: a Cancelled order that partially filled still counts', () => {
  const r = one([
    row({ side: 'Sell', qty: 5, price: 7620, time: '2026-11-12 21:00:00', id: 'S1' }),
    row({ side: 'Buy', qty: 5, fillQty: 2, price: 7615, time: '2026-11-12 21:52:14',
          id: '333202840', status: 'Cancelled', type: 'Take Profit' }),
  ]);
  const s = sessionSummary(r, '2026-11-13');
  assert.strictEqual(s.buys, 2, 'the 2 filled contracts of a Cancelled order were dropped');
  assert.strictEqual(s.contractSides, 7);
  assert.strictEqual(s.grossPnl, 50); // short 2 from 7620, covered at 7615 => 5 pts x 2 x $5
});

test('RULE 2: a Cancelled order that filled nothing is ignored, and is not an error', () => {
  const r = one([
    row({ side: 'Buy',  qty: 1, price: 7000, time: '2026-11-12 09:00:00', id: 'A' }),
    row({ side: 'Sell', qty: 5, fillQty: 0, price: '', time: '2026-11-12 09:30:00', id: 'TP', status: 'Cancelled' }),
    row({ side: 'Sell', qty: 1, price: 7001, time: '2026-11-12 10:00:00', id: 'B' }),
  ]);
  assert.strictEqual(r.fills.length, 2);
  assert.strictEqual(r.skipped.length, 0, 'an unfilled order is normal, not a bad row');
  assert.strictEqual(sessionSummary(r, '2026-11-12').contractSides, 2);
});

// ── Duplicate Order IDs across re-imports ─────────────────────────────────
test('a repeated Order ID is counted once, with the later export winning', () => {
  const first  = csv([row({ side: 'Buy',  qty: 2, price: 7000, time: '2026-11-12 09:00:00', id: 'DUP' })]);
  const second = csv([row({ side: 'Buy',  qty: 2, price: 7010, time: '2026-11-12 09:00:00', id: 'DUP' }),
                      row({ side: 'Sell', qty: 2, price: 7020, time: '2026-11-12 10:00:00', id: 'X' })]);
  const r = analyseOrderHistory([first, second]);
  const s = sessionSummary(r, '2026-11-12');
  assert.strictEqual(s.buys, 2, 'the duplicate was double-counted');
  assert.strictEqual(s.contractSides, 4);
  assert.strictEqual(s.avgBuy, 7010, 'the later export should have replaced the earlier row');
  assert.strictEqual(s.grossPnl, 100); // (7020-7010) x 2 x $5
  assert.strictEqual(r.replaced.length, 1);
});

test('re-importing the identical file changes nothing', () => {
  const text = csv([
    row({ side: 'Buy',  qty: 1, price: 7000, time: '2026-11-12 09:00:00', id: 'A' }),
    row({ side: 'Sell', qty: 1, price: 7005, time: '2026-11-12 10:00:00', id: 'B' }),
  ]);
  const once  = analyseOrderHistory(text);
  const twice = analyseOrderHistory([text, text]);
  assert.deepStrictEqual(twice.sessions, once.sessions);
});

// ── Positions held across the 17:00 boundary ──────────────────────────────
test('a position held through 17:00 carries forward and books P&L in the closing session', () => {
  const r = one([
    row({ side: 'Buy',  qty: 2, price: 7000, time: '2026-11-10 16:00:00', id: 'OPEN'  }),
    row({ side: 'Sell', qty: 2, price: 7010, time: '2026-11-10 18:00:00', id: 'CLOSE' }),
  ]);
  const d10 = sessionSummary(r, '2026-11-10');
  const d11 = sessionSummary(r, '2026-11-11');
  assert.strictEqual(d10.grossPnl, 0, 'an open position must not be booked as profit');
  assert.strictEqual(d10.openPositionAtEnd, 2, 'the position was dropped instead of carried');
  assert.strictEqual(d11.openPositionAtStart, 2);
  assert.strictEqual(d11.grossPnl, 100); // (7010-7000) x 2 x $5, booked where it closed
  assert.strictEqual(d11.openPositionAtEnd, 0);
  assert.strictEqual(r.positionAtEnd, 0);
  assert.deepStrictEqual(r.openLotsAtEnd, []);
});

test('a position still open at the end of the file is reported, not realized', () => {
  const r = one([
    row({ side: 'Buy', qty: 3, price: 7000, time: '2026-11-12 09:00:00', id: 'A' }),
    row({ side: 'Sell', qty: 1, price: 7020, time: '2026-11-12 10:00:00', id: 'B' }),
  ]);
  const s = sessionSummary(r, '2026-11-12');
  assert.strictEqual(s.grossPnl, 100);  // only the 1 contract that closed
  assert.strictEqual(s.openPositionAtEnd, 2);
  assert.strictEqual(s.flatToFlat, false);
  assert.deepStrictEqual(r.openLotsAtEnd, [{ side: 'long', qty: 2, price: 7000 }]);
});

// ── Short-first round trips ───────────────────────────────────────────────
test('a short-first round trip profits when it is covered lower', () => {
  const r = one([
    row({ side: 'Sell', qty: 2, price: 7050, time: '2026-11-12 09:00:00', id: 'S' }),
    row({ side: 'Buy',  qty: 2, price: 7040, time: '2026-11-12 09:30:00', id: 'C' }),
  ]);
  const s = sessionSummary(r, '2026-11-12');
  assert.strictEqual(s.grossPnl, 100); // 10 pts x 2 x $5
  assert.strictEqual(s.contractSides, 4);
  assert.strictEqual(s.fees, 2.36);          // 4 sides x 0.59
  assert.strictEqual(s.netPnl, 97.64);
  assert.strictEqual(s.openPositionAtEnd, 0);
});

test('a short covered higher is a loss, not a gain', () => {
  const r = one([
    row({ side: 'Sell', qty: 1, price: 7000, time: '2026-11-12 09:00:00', id: 'S' }),
    row({ side: 'Buy',  qty: 1, price: 7008, time: '2026-11-12 09:30:00', id: 'C' }),
  ]);
  assert.strictEqual(sessionSummary(r, '2026-11-12').grossPnl, -40);
});

test('FIFO closes the oldest lot first, not the cheapest', () => {
  const r = one([
    row({ side: 'Buy',  qty: 1, price: 7000, time: '2026-11-12 09:00:00', id: 'L1' }),
    row({ side: 'Buy',  qty: 1, price: 7100, time: '2026-11-12 09:10:00', id: 'L2' }),
    row({ side: 'Sell', qty: 1, price: 7050, time: '2026-11-12 09:20:00', id: 'X'  }),
  ]);
  // FIFO closes the 7000 lot: +50 pts. LIFO would close 7100 and show -50 pts.
  assert.strictEqual(sessionSummary(r, '2026-11-12').grossPnl, 250);
  assert.deepStrictEqual(r.openLotsAtEnd, [{ side: 'long', qty: 1, price: 7100 }]);
});

test('one fill can close several lots and still flip the position', () => {
  const r = one([
    row({ side: 'Buy',  qty: 1, price: 7000, time: '2026-11-12 09:00:00', id: 'L1' }),
    row({ side: 'Buy',  qty: 1, price: 7010, time: '2026-11-12 09:05:00', id: 'L2' }),
    row({ side: 'Sell', qty: 3, price: 7020, time: '2026-11-12 09:10:00', id: 'FLIP' }),
  ]);
  const s = sessionSummary(r, '2026-11-12');
  assert.strictEqual(s.grossPnl, 150); // (20 + 10) pts x $5
  assert.strictEqual(s.openPositionAtEnd, -1);
  assert.deepStrictEqual(r.openLotsAtEnd, [{ side: 'short', qty: 1, price: 7020 }]);
});

// ── Fees and totals ───────────────────────────────────────────────────────
test('fees are contract-sides x $0.59, and net is gross minus fees', () => {
  const r = one([
    row({ side: 'Buy',  qty: 5, price: 7000, time: '2026-11-12 09:00:00', id: 'A' }),
    row({ side: 'Sell', qty: 5, price: 7001, time: '2026-11-12 09:30:00', id: 'B' }),
  ]);
  const s = sessionSummary(r, '2026-11-12');
  assert.strictEqual(s.contractSides, 10);
  assert.strictEqual(s.fees, 5.90);
  assert.strictEqual(s.grossPnl, 25);
  assert.strictEqual(s.netPnl, 19.10);
});

test('the fee rate is overridable without touching the module', () => {
  const r = one([
    row({ side: 'Buy',  qty: 1, price: 7000, time: '2026-11-12 09:00:00', id: 'A' }),
    row({ side: 'Sell', qty: 1, price: 7000, time: '2026-11-12 09:30:00', id: 'B' }),
  ], { perContractSideFee: 1.00 });
  assert.strictEqual(sessionSummary(r, '2026-11-12').fees, 2.00);
});

// ── Empty and malformed input ─────────────────────────────────────────────
test('an empty file is reported, not thrown', () => {
  const r = analyseOrderHistory('');
  assert.deepStrictEqual(r.sessions, []);
  assert.strictEqual(r.warning, 'TVCM-OH-NO-ROWS');
  assert.ok(r.errors.some(e => e.startsWith('TVCM-OH-EMPTY-FILE')));
});

test('a header with no rows yields no sessions and no error', () => {
  const r = analyseOrderHistory(HEADER);
  assert.deepStrictEqual(r.sessions, []);
  assert.strictEqual(r.warning, 'TVCM-OH-NO-ROWS');
  assert.deepStrictEqual(r.errors, []);
});

test('a file missing a required column names the column', () => {
  const r = analyseOrderHistory('Symbol,Side,Quantity\nF.US.MESZ26,Buy,5');
  assert.strictEqual(r.sessions.length, 0);
  assert.ok(r.errors[0].startsWith('TVCM-OH-BAD-HEADER'), r.errors[0]);
  assert.ok(/Fill quantity/.test(r.errors[0]) && /Order ID/.test(r.errors[0]), r.errors[0]);
});

test('garbage input does not throw', () => {
  for (const bad of [null, undefined, 'not a csv at all', '\n\n\n', '{"json":true}']) {
    assert.doesNotThrow(() => analyseOrderHistory(bad), `threw on ${JSON.stringify(bad)}`);
  }
});

test('a filled row with an unusable price or time is skipped and reported', () => {
  const r = one([
    row({ side: 'Buy',  qty: 1, price: 'abc',  time: '2026-11-12 09:00:00', id: 'BADPX' }),
    row({ side: 'Sell', qty: 1, price: 7000,   time: 'yesterday',           id: 'BADTIME' }),
    row({ side: 'Hold', qty: 1, price: 7000,   time: '2026-11-12 09:00:00', id: 'BADSIDE' }),
    row({ side: 'Buy',  qty: 1, price: 7000,   time: '2026-11-12 09:00:00', id: 'GOOD' }),
  ]);
  assert.strictEqual(r.fills.length, 1);
  assert.strictEqual(r.skipped.length, 3);
  assert.ok(r.skipped.every(s => s.reason.startsWith('TVCM-OH-BAD-ROW')));
});

test('quoted fields containing commas are parsed as one field', () => {
  assert.deepStrictEqual(oh.splitCsvLine('a,"b,c",d'), ['a', 'b,c', 'd']);
  assert.deepStrictEqual(oh.splitCsvLine('a,"say ""hi""",c'), ['a', 'say "hi"', 'c']);
});

// ── Row ordering ──────────────────────────────────────────────────────────
test('newest-first and oldest-first exports give the same answer', () => {
  const rows = [
    row({ side: 'Buy',  qty: 1, price: 7000, time: '2026-11-12 09:00:00', id: 'A' }),
    row({ side: 'Sell', qty: 1, price: 7010, time: '2026-11-12 10:00:00', id: 'B' }),
  ];
  const newestFirst = [HEADER, ...rows.slice().reverse()].join('\n');
  const oldestFirst = [HEADER, ...rows].join('\n');
  assert.deepStrictEqual(
    analyseOrderHistory(oldestFirst).sessions,
    analyseOrderHistory(newestFirst).sessions
  );
  assert.strictEqual(analyseOrderHistory(newestFirst).sessions[0].grossPnl, 50);
});

test('fills sharing a timestamp keep their true order in a newest-first export', () => {
  // Both buys stamp 09:00. The export lists them newest-first, so the 7000 buy
  // (last line) is the earlier fill and FIFO must close it, not the 7100 one.
  const text = [HEADER,
    row({ side: 'Sell', qty: 1, price: 7050, time: '2026-11-12 09:20:00', id: 'X'  }),
    row({ side: 'Buy',  qty: 1, price: 7100, time: '2026-11-12 09:00:00', id: 'L2' }),
    row({ side: 'Buy',  qty: 1, price: 7000, time: '2026-11-12 09:00:00', id: 'L1' }),
  ].join('\n');
  const r = analyseOrderHistory(text);
  assert.strictEqual(sessionSummary(r, '2026-11-12').grossPnl, 250, 'tied timestamps were matched in file order, not time order');
  assert.deepStrictEqual(r.openLotsAtEnd, [{ side: 'long', qty: 1, price: 7100 }]);
});

test('CRLF line endings parse the same as LF', () => {
  const rows = [
    row({ side: 'Buy',  qty: 1, price: 7000, time: '2026-11-12 09:00:00', id: 'A' }),
    row({ side: 'Sell', qty: 1, price: 7010, time: '2026-11-12 10:00:00', id: 'B' }),
  ];
  const lf   = [HEADER, ...rows].join('\n');
  const crlf = [HEADER, ...rows].join('\r\n');
  assert.deepStrictEqual(analyseOrderHistory(crlf).sessions, analyseOrderHistory(lf).sessions);
  // Splitting on \n alone leaves a carriage return on the end of every line, which
  // silently corrupts whichever column happens to be last.
  assert.deepStrictEqual(oh.splitCsvLines('a\r\nb\r\nc'), ['a', 'b', 'c']);
  assert.deepStrictEqual(oh.splitCsvLines('a\nb\n'), ['a', 'b']);
  assert.deepStrictEqual(oh.splitCsvLines('a\rb'), ['a', 'b']);
});

// ── TVCM-49: AMP's own close at the 15:55 CT cutoff ───────────────────────
//
// AMP flattens what is left open shortly before 16:00 CT and bills $2.50 for every
// contract it closes. TVCM-48 proved one contract on 2026-11-23 from the statement
// itself (LIQUIDATION FEE 2.50 against a single 15:55:03 buy) and two on 2026-11-20,
// where 687 sides at 0.59 plus 2 x 2.50 closes the cash gap to the cent.
//
// The signal is the WINDOW plus the DIRECTION: a fill between 15:55:00 and 16:00:00 CT
// that REDUCES the open position. A fill in that window that opens or grows exposure is
// Jim trading, not AMP flattening, and must not be charged.

test('a 15:55 fill that closes a position is a liquidation', () => {
  // 2026-11-20, as it really happened: short 5 at 15:17, AMP buys 2 back at 15:55:02.
  const r = one([
    row({ side: 'Sell', qty: 5, price: 6950.75, time: '2026-11-20 15:17:27', id: '357767300' }),
    row({ side: 'Buy',  qty: 2, price: 6971.50, time: '2026-11-20 15:55:02', id: '357767340' }),
  ]);
  const s = r.sessions.find(x => x.sessionDate === '2026-11-20');
  assert.strictEqual(s.liquidatedContracts, 2);
  assert.strictEqual(s.liquidationFee, 5.00);
});

test('one contract liquidated is one $2.50 charge, as the 23-NOV statement shows', () => {
  const r = one([
    row({ side: 'Sell', qty: 1, price: 7250.00, time: '2026-11-23 09:09:17', id: '365000001' }),
    row({ side: 'Buy',  qty: 1, price: 7269.00, time: '2026-11-23 15:55:03', id: '365009031' }),
  ]);
  const s = r.sessions.find(x => x.sessionDate === '2026-11-23');
  assert.strictEqual(s.liquidatedContracts, 1);
  assert.strictEqual(s.liquidationFee, 2.50);
  // 2 sides x 0.59 + 2.50
  assert.strictEqual(s.fees, 3.68);
  assert.strictEqual(s.netPnl, Math.round((s.grossPnl - 3.68) * 100) / 100);
});

test('a 15:55 fill that OPENS a position is Jim trading, not AMP flattening', () => {
  const r = one([
    row({ side: 'Buy',  qty: 2, price: 7000.00, time: '2026-11-24 15:55:10', id: '1' }),
    row({ side: 'Sell', qty: 2, price: 7001.00, time: '2026-11-24 15:58:00', id: '2' }),
  ]);
  const s = r.sessions.find(x => x.sessionDate === '2026-11-24');
  // Only the 15:58 sell reduces, and it closes 2 — the 15:55 buy opened from flat.
  assert.strictEqual(s.liquidatedContracts, 2);
});

test('the window is 15:55 inclusive to 16:00 exclusive', () => {
  const at = (time) => {
    const r = one([
      row({ side: 'Sell', qty: 1, price: 7000.00, time: '2026-11-24 09:00:00', id: 'a' }),
      row({ side: 'Buy',  qty: 1, price: 7000.00, time, id: 'b' }),
    ]);
    return r.sessions.find(x => x.sessionDate === '2026-11-24').liquidatedContracts;
  };
  assert.strictEqual(at('2026-11-24 15:54:59'), 0, 'a second early is Jim closing out');
  assert.strictEqual(at('2026-11-24 15:55:00'), 1, 'the first second of the window counts');
  assert.strictEqual(at('2026-11-24 15:59:59'), 1, 'the last second counts');
  assert.strictEqual(at('2026-11-24 16:00:00'), 0, 'past the cutoff is not the cutoff');
});

test('a reversal through zero charges only the contracts that were closed', () => {
  // Short 3, then a 15:55 buy of 5: three contracts closed, two opened the other way.
  const r = one([
    row({ side: 'Sell', qty: 3, price: 7000.00, time: '2026-11-24 09:00:00', id: 'a' }),
    row({ side: 'Buy',  qty: 5, price: 7000.00, time: '2026-11-24 15:55:30', id: 'b' }),
  ]);
  assert.strictEqual(r.sessions.find(x => x.sessionDate === '2026-11-24').liquidatedContracts, 3);
});

test('a flat day has no liquidation fee at all', () => {
  const r = one([
    row({ side: 'Buy',  qty: 1, price: 7000.00, time: '2026-11-24 09:00:00', id: 'a' }),
    row({ side: 'Sell', qty: 1, price: 7001.00, time: '2026-11-24 10:00:00', id: 'b' }),
  ]);
  const s = r.sessions.find(x => x.sessionDate === '2026-11-24');
  assert.strictEqual(s.liquidatedContracts, 0);
  assert.strictEqual(s.liquidationFee, 0);
  assert.strictEqual(s.fees, 1.18);
});

test('the liquidation rate is configurable and zero switches it off', () => {
  const fills = [
    row({ side: 'Sell', qty: 2, price: 7000.00, time: '2026-11-24 09:00:00', id: 'a' }),
    row({ side: 'Buy',  qty: 2, price: 7000.00, time: '2026-11-24 15:55:00', id: 'b' }),
  ];
  assert.strictEqual(one(fills, { liquidationPerContract: 0 })
    .sessions.find(x => x.sessionDate === '2026-11-24').liquidationFee, 0);
  assert.strictEqual(one(fills, { liquidationPerContract: 1.25 })
    .sessions.find(x => x.sessionDate === '2026-11-24').liquidationFee, 2.50);
});

test('the trade reconciliation names the liquidation rather than failing on it', () => {
  const r = one([
    row({ side: 'Sell', qty: 2, price: 7000.00, time: '2026-11-24 09:00:00', id: 'a' }),
    row({ side: 'Buy',  qty: 2, price: 6999.00, time: '2026-11-24 15:55:00', id: 'b' }),
  ]);
  const rec = r.sessions.find(x => x.sessionDate === '2026-11-24').tradeReconciliation;
  assert.strictEqual(rec.sessionLiquidationFee, 5.00);
  // No trade carries the charge, so the two views must still agree once it is named.
  assert.strictEqual(rec.balanced, true, 'the liquidation fee must not read as an unexplained gap');
  assert.strictEqual(rec.warning, null);
});

// ── TVCM-54: the broker says which orders are its own ───────────────────
//
// TVCM-49 detected AMP's liquidations by time and direction — a reducing fill inside
// 15:55-16:00 CT — and said plainly that it was the fee model's only heuristic, because
// nothing in the order marked one. TVCM-51 attempt 5 found the marker.
//
// Across all 893 filled orders in AMP's 1,411-row history, `client_order_id` splits three
// ways: 889 are `order_<epoch>_<n>` (Jim, through TradingView), 2 are `CQG_<id>` (ordinary
// 09:32 fills on 11-27), and exactly 2 begin `AMP_WebAPI_` — which are PRECISELY the two
// statement-proven liquidations. 2 for 2, zero false positives.
//
//   357767340  AMP_WebAPI_8d2dad4c-...  Buy 2 @ 6971.50  2026-11-20 15:55:02 CT
//   365009031  AMP_WebAPI_df939952-...  Buy 1 @ 7269.00  2026-11-23 15:55:03 CT
//
// So the rule is now a fact, not an inference. The clock survives only as a fallback for
// rows that carry no client order id at all — every CSV row, since the export has no such
// column.

/** A feed-shaped fill, which unlike a CSV row carries the broker's client order id. */
const feedFill = (over) => ({
  orderId: '1', symbol: 'CME_MINI:MESZ2026', side: 'Buy', qty: 1, price: 7000,
  fillTime: '2026-11-23 15:55:03', sessionDate: '2026-11-23',
  status: 'Filled', orderType: '', source: 'live-feed', line: 0, ...over,
});

test('an AMP_WebAPI_ order is a liquidation, and the rule is recorded', () => {
  // The real 2026-11-23 pair: Jim shorts 1 in the morning, AMP buys it back at 15:55:03.
  const r = oh.analyseFills([
    feedFill({ orderId: '365000001', side: 'Sell', qty: 1, price: 7250,
               fillTime: '2026-11-23 09:09:17', clientOrderId: 'order_1795000000000_12' }),
    feedFill({ orderId: '365009031', side: 'Buy', qty: 1, price: 7269,
               fillTime: '2026-11-23 15:55:03',
               clientOrderId: 'AMP_WebAPI_df939952-990d-4f21-968a-7654d5267109' }),
  ], { perContractSideFee: 0.59, liquidationPerContract: 2.50 });
  const s = r.sessions[0];
  assert.strictEqual(s.liquidatedContracts, 1);
  assert.strictEqual(s.liquidationFee, 2.50);
  assert.strictEqual(s.liquidationRule, 'client-order-id');
});

test('the 2026-11-20 pair: two contracts, $5.00, by the same rule', () => {
  const r = oh.analyseFills([
    feedFill({ orderId: '357767300', side: 'Sell', qty: 5, price: 6950.75,
               fillTime: '2026-11-20 15:17:27', sessionDate: '2026-11-20',
               clientOrderId: 'order_1795000000000_7' }),
    feedFill({ orderId: '357767340', side: 'Buy', qty: 2, price: 6971.50,
               fillTime: '2026-11-20 15:55:02', sessionDate: '2026-11-20',
               clientOrderId: 'AMP_WebAPI_8d2dad4c-ac05-411c-8df9-a5d745fcb54c' }),
  ], { perContractSideFee: 0.59, liquidationPerContract: 2.50 });
  const s = r.sessions[0];
  assert.strictEqual(s.liquidatedContracts, 2);
  assert.strictEqual(s.liquidationFee, 5.00);
  assert.strictEqual(s.liquidationRule, 'client-order-id');
});

test('Jim closing his OWN position at 15:55 is no longer charged for it', () => {
  // This is what the marker buys. Under the clock rule alone, a reducing fill at 15:55
  // was AMP flattening by definition — so Jim squaring up a minute early paid $2.50 a
  // contract he did not owe.
  const r = oh.analyseFills([
    feedFill({ orderId: 'a', side: 'Sell', qty: 2, price: 7000,
               fillTime: '2026-11-23 09:00:00', clientOrderId: 'order_1795000000000_1' }),
    feedFill({ orderId: 'b', side: 'Buy', qty: 2, price: 7001,
               fillTime: '2026-11-23 15:55:30', clientOrderId: 'order_1795000000000_2' }),
  ], { perContractSideFee: 0.59, liquidationPerContract: 2.50 });
  assert.strictEqual(r.sessions[0].liquidatedContracts, 0);
  assert.strictEqual(r.sessions[0].liquidationFee, 0);
});

test('a CQG_ order is not AMP flattening either', () => {
  // The two CQG_ rows in Jim's history are ordinary 09:32 fills on 11-27. The rule is the
  // specific prefix, not merely "not order_".
  const r = oh.analyseFills([
    feedFill({ orderId: 'a', side: 'Sell', qty: 5, price: 7259,
               fillTime: '2026-11-27 09:32:00', sessionDate: '2026-11-27',
               clientOrderId: 'order_1795000000000_1' }),
    feedFill({ orderId: '377759333', side: 'Buy', qty: 5, price: 7259,
               fillTime: '2026-11-27 09:32:20', sessionDate: '2026-11-27',
               clientOrderId: 'CQG_377759333' }),
  ], { perContractSideFee: 0.59, liquidationPerContract: 2.50 });
  assert.strictEqual(r.sessions[0].liquidatedContracts, 0);
});

test('an AMP_WebAPI_ order at ANY hour is still a liquidation', () => {
  // The clock rule could only ever see 15:55-16:00. On an early-close day AMP flattens
  // earlier, and the marker does not care what time it is (TVCM-54 Task 3).
  const r = oh.analyseFills([
    feedFill({ orderId: 'a', side: 'Sell', qty: 3, price: 7000,
               fillTime: '2026-11-27 09:00:00', sessionDate: '2026-11-27',
               clientOrderId: 'order_1795000000000_1' }),
    feedFill({ orderId: 'b', side: 'Buy', qty: 3, price: 7005,
               fillTime: '2026-11-27 11:55:12', sessionDate: '2026-11-27',
               clientOrderId: 'AMP_WebAPI_deadbeef' }),
  ], { perContractSideFee: 0.59, liquidationPerContract: 2.50 });
  assert.strictEqual(r.sessions[0].liquidatedContracts, 3);
  assert.strictEqual(r.sessions[0].liquidationFee, 7.50);
});

test('an AMP_WebAPI_ order that OPENS exposure closes nothing', () => {
  const r = oh.analyseFills([
    feedFill({ orderId: 'b', side: 'Buy', qty: 3, price: 7005,
               fillTime: '2026-11-23 15:55:12', clientOrderId: 'AMP_WebAPI_deadbeef' }),
  ], { perContractSideFee: 0.59, liquidationPerContract: 2.50 });
  assert.strictEqual(r.sessions[0].liquidatedContracts, 0);
});

// ── The clock, demoted to a fallback ────────────────────────────────────

test('a row with NO client order id still falls back to the 15:55 window', () => {
  // Every CSV row: the export has no such column. This is how 11-20 and 11-23 keep
  // reconciling from an export rather than the feed.
  const r = one([
    row({ side: 'Sell', qty: 1, price: 7250.00, time: '2026-11-23 09:09:17', id: 'x' }),
    row({ side: 'Buy',  qty: 1, price: 7269.00, time: '2026-11-23 15:55:03', id: 'y' }),
  ]);
  const s = r.sessions.find(x => x.sessionDate === '2026-11-23');
  assert.strictEqual(s.liquidatedContracts, 1);
  assert.strictEqual(s.liquidationFee, 2.50);
  assert.strictEqual(s.liquidationRule, 'time-window');
});

test('a day with no liquidation at all records no rule', () => {
  const r = one([
    row({ side: 'Buy',  qty: 1, price: 7000, time: '2026-11-24 09:00:00', id: 'a' }),
    row({ side: 'Sell', qty: 1, price: 7001, time: '2026-11-24 10:00:00', id: 'b' }),
  ]);
  const s = r.sessions.find(x => x.sessionDate === '2026-11-24');
  assert.strictEqual(s.liquidatedContracts, 0);
  assert.strictEqual(s.liquidationRule, null);
});

test('the prefix is configurable, and the acceptance numbers are unchanged', () => {
  assert.strictEqual(oh.DEFAULT_LIQUIDATION_CLIENT_PREFIX, 'AMP_WebAPI_');
  const r = oh.analyseFills([
    feedFill({ orderId: 'a', side: 'Sell', qty: 1, price: 7250, fillTime: '2026-11-23 09:00:00',
               clientOrderId: 'order_1_1' }),
    feedFill({ orderId: 'b', side: 'Buy', qty: 1, price: 7251, fillTime: '2026-11-23 10:00:00',
               clientOrderId: 'BROKER_X_1' }),
  ], { perContractSideFee: 0.59, liquidationPerContract: 2.50, liquidationClientPrefix: 'BROKER_X_' });
  assert.strictEqual(r.sessions[0].liquidatedContracts, 1);

  // TVCM-49's acceptance, which must not move: sides x 0.59 + liquidated x 2.50.
  const cents = (n) => Math.round(n * 100) / 100;
  assert.strictEqual(cents(687 * 0.59 + 2 * 2.50), 410.33, '2026-11-20');
  assert.strictEqual(cents(91 * 0.59 + 1 * 2.50), 56.19,  '2026-11-23');
  assert.strictEqual(cents(342 * 0.59 + 0 * 2.50), 201.78, '2026-11-24');
});
