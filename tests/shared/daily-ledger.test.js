'use strict';

// The daily ledger: what each completed session was worth, written down once and
// reconciled against AMP's own cash movement the next morning.
//
// TVCM-48's finding, in one sentence: TVCM priced 11-20, 11-23 and 11-24 to AMP's own
// gross TO THE CENT and then threw all three away, because pnl-merge hard-wired past
// days to a CSV that ends 11-13. This module is the thing that writes them down.
//
// The rule that makes it trustworthy is the refusal: a session is only recorded as
// PRICED when the feed saw it from its FIRST row. Otherwise it is recorded as "not
// priced", with the reason — which is what 11-19 deserves, and what would have made that
// fault loud on the Friday instead of silent until the following Wednesday.

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const dl = require(path.join(__dirname, '../../src/shared/daily-ledger.js'));

/** A priced session as the engine hands it over. */
const sess = (over) => ({
  sessionDate: '2026-11-23', grossPnl: -6085.00, fees: 56.19, netPnl: -6141.19,
  contractSides: 91, liquidatedContracts: 1, liquidationFee: 2.50,
  openPositionAtEnd: 0, tradeCount: 11, ...over,
});

// ── Recording a session ───────────────────────────────────────────────────

test('a session seen from its first row is recorded priced, with every figure', () => {
  const e = dl.entryFor({ session: sess(), pricedFromFirstRow: true, savedAt: 1000, source: 'live-feed' });
  assert.strictEqual(e.sessionDate, '2026-11-23');
  assert.strictEqual(e.priced, true);
  assert.strictEqual(e.grossPnl, -6085.00);
  assert.strictEqual(e.fees, 56.19);
  assert.strictEqual(e.netPnl, -6141.19);
  assert.strictEqual(e.contractSides, 91);
  assert.strictEqual(e.liquidatedContracts, 1);
  assert.strictEqual(e.openPositionAtEnd, 0);
  assert.strictEqual(e.savedAt, 1000);
  assert.strictEqual(e.source, 'live-feed');
  assert.strictEqual(e.reason, null);
});

test('a session NOT seen from its first row is recorded as not priced, with the reason', () => {
  const e = dl.entryFor({
    session: sess({ sessionDate: '2026-11-19', netPnl: 2897.75 }),
    pricedFromFirstRow: false, reason: dl.OUT_OF_WINDOW_REASON, savedAt: 1,
  });
  assert.strictEqual(e.priced, false);
  assert.strictEqual(e.status, dl.STATUS.NOT_PRICED);
  assert.match(e.reason, /out of TradingView.s window/);
  // The whole point: a figure nobody can stand behind is not stored as if it were one.
  assert.strictEqual(e.netPnl, null);
  assert.strictEqual(e.grossPnl, null);
  assert.strictEqual(e.fees, null);
});

test('a session with no rows at all is "no trading", not "not priced"', () => {
  // 2026-11-22 was a Sunday: the market was shut. That is an answer, not a gap.
  const e = dl.entryFor({ sessionDate: '2026-11-22', session: null, pricedFromFirstRow: true, savedAt: 1 });
  assert.strictEqual(e.status, dl.STATUS.NO_TRADING);
  assert.strictEqual(e.priced, true, 'a day that did not trade is fully known');
  assert.strictEqual(e.netPnl, 0);
  assert.strictEqual(e.contractSides, 0);
});

// ── AMP's own number ─────────────────────────────────────────────────────

const OPENINGS = {
  '2026-11-17': 5474.29, '2026-11-18': 6252.29, '2026-11-19': 4315.09,
  '2026-11-20': 7677.50, '2026-11-22': 8737.17, '2026-11-24': 2595.98,
  '2026-11-25': 2675.45, '2026-11-26': 2189.55,
};

test('AMP net for a day is the next morning’s opening less its own', () => {
  const r = dl.ampNetFor(OPENINGS, '2026-11-17');
  assert.strictEqual(r.ampNet, 778.00);
  assert.deepStrictEqual([r.fromSession, r.toSession], ['2026-11-17', '2026-11-18']);
});

test('the formula spans the sessions in between, and says which ones', () => {
  // 2026-11-21 is a Saturday with no entry and 2026-11-23 was never recorded, so
  // 11-22's next KNOWN opening is 11-24's. The span is reported so nobody reads the
  // result as one day's trading when it covers two.
  const r = dl.ampNetFor(OPENINGS, '2026-11-22');
  assert.strictEqual(r.ampNet, -6141.19);
  assert.deepStrictEqual([r.fromSession, r.toSession], ['2026-11-22', '2026-11-24']);
  assert.deepStrictEqual(r.spans, ['2026-11-22', '2026-11-24']);
  assert.strictEqual(r.spansOneSession, false, 'two sessions share this figure');
});

test('AMP net is unknown rather than zero when a morning is missing', () => {
  // Today's own day can never have one: tomorrow has not happened.
  for (const d of ['2026-11-26', '2026-11-27', '2026-11-30']) {
    const r = dl.ampNetFor(OPENINGS, d);
    assert.strictEqual(r.ampNet, null, d);
    assert.match(r.reason, /no opening balance/);
  }
  assert.strictEqual(dl.ampNetFor({}, '2026-11-17').ampNet, null);
  assert.strictEqual(dl.ampNetFor(null, '2026-11-17').ampNet, null);
});

test('an unknown opening for the day itself is also unknown, not a guess', () => {
  const r = dl.ampNetFor({ ...OPENINGS, '2026-11-20': null }, '2026-11-20');
  assert.strictEqual(r.ampNet, null);
});

// ── Reconciling the two ──────────────────────────────────────────────────

test('agreement to the cent is a tick, and the difference is recorded as zero', () => {
  const e = dl.reconcile(
    dl.entryFor({ session: sess(), pricedFromFirstRow: true, savedAt: 1 }),
    { ampNet: -6141.19, fromSession: '2026-11-23', toSession: '2026-11-24' });
  assert.strictEqual(e.ampNet, -6141.19);
  assert.strictEqual(e.difference, 0);
  assert.strictEqual(e.status, dl.STATUS.OK);
  assert.strictEqual(e.code, null);
});

test('a difference over five cents is flagged with a code', () => {
  const e = dl.reconcile(
    dl.entryFor({ session: sess(), pricedFromFirstRow: true, savedAt: 1 }),
    { ampNet: -6139.60, fromSession: '2026-11-23', toSession: '2026-11-24' });
  assert.strictEqual(e.difference, -1.59);
  assert.strictEqual(e.status, dl.STATUS.DIFFERS);
  assert.strictEqual(e.code, dl.DIFFERS_CODE);
  assert.strictEqual(dl.DIFFERS_CODE, 'TVCM-LEDGER-DIFFERS');
});

test('five cents or less is arithmetic, not a discrepancy', () => {
  for (const amp of [-6141.19, -6141.24, -6141.14]) {
    const e = dl.reconcile(
      dl.entryFor({ session: sess(), pricedFromFirstRow: true, savedAt: 1 }),
      { ampNet: amp, fromSession: 'a', toSession: 'b' });
    assert.strictEqual(e.status, dl.STATUS.OK, String(amp));
  }
  assert.strictEqual(dl.DIFFERENCE_TOLERANCE, 0.05);
});

test('a day TVCM could not price is never flagged as a difference', () => {
  // There is nothing to compare, so there is nothing to disagree about. Flagging it
  // would teach Jim that the flag means "a day is missing" rather than "a day is wrong".
  const e = dl.reconcile(
    dl.entryFor({ sessionDate: '2026-11-19', session: sess(), pricedFromFirstRow: false,
                  reason: dl.OUT_OF_WINDOW_REASON, savedAt: 1 }),
    { ampNet: 3362.41, fromSession: '2026-11-19', toSession: '2026-11-20' });
  assert.strictEqual(e.ampNet, 3362.41, "AMP's own figure is still worth keeping");
  assert.strictEqual(e.difference, null);
  assert.strictEqual(e.status, dl.STATUS.NOT_PRICED);
  assert.strictEqual(e.code, null);
});

test('a priced day with no AMP figure yet is awaiting AMP, not wrong', () => {
  const e = dl.reconcile(
    dl.entryFor({ session: sess(), pricedFromFirstRow: true, savedAt: 1 }),
    { ampNet: null, reason: 'no opening balance for 2026-11-24' });
  assert.strictEqual(e.status, dl.STATUS.AWAITING_AMP);
  assert.strictEqual(e.difference, null);
  assert.strictEqual(e.code, null);
});

test('a figure that spans two sessions is compared against both their nets together', () => {
  // AMP's cash moved once across 11-22 and 11-23. Comparing one TVCM day against it
  // would show a "difference" that is only the other day.
  const weekend = dl.entryFor({ sessionDate: '2026-11-22', session: null, pricedFromFirstRow: true, savedAt: 1 });
  const monday  = dl.entryFor({ session: sess(), pricedFromFirstRow: true, savedAt: 1 });
  const out = dl.reconcileSpan([weekend, monday], { ampNet: -6141.19, spans: ['2026-11-22', '2026-11-23'] });
  assert.strictEqual(out.tvcmNet, -6141.19, '0.00 + -6141.19');
  assert.strictEqual(out.difference, 0);
  assert.strictEqual(out.status, dl.STATUS.OK);
});

// ── What the window shows ────────────────────────────────────────────────

test('the ledger owns a day it has priced; the export owns one it lacks', () => {
  const ledger = [
    dl.reconcile(dl.entryFor({ session: sess(), pricedFromFirstRow: true, savedAt: 1 }),
                 { ampNet: -6141.19, fromSession: 'a', toSession: 'b' }),
  ];
  const exported = [
    { sessionDate: '2026-11-23', netPnl: -1, grossPnl: -1, fees: 1, contractSides: 1, tradeCount: 1, openPositionAtEnd: 0 },
    { sessionDate: '2026-11-13', netPnl: 1296.25, grossPnl: 1300, fees: 3.75, contractSides: 5, tradeCount: 2, openPositionAtEnd: 0 },
  ];
  const rows = dl.mergeDayList(ledger, exported);
  assert.deepStrictEqual(rows.map(r => r.sessionDate), ['2026-11-23', '2026-11-13'], 'newest first');
  assert.strictEqual(rows[0].netPnl, -6141.19, 'the ledger won the day it has');
  assert.strictEqual(rows[0].ledgerStatus, dl.STATUS.OK);
  assert.strictEqual(rows[0].ampNet, -6141.19);
  assert.strictEqual(rows[1].netPnl, 1296.25, 'the export kept the day the ledger lacks');
  assert.strictEqual(rows[1].ledgerStatus, null);
});

test('a not-priced ledger day shows the reason rather than the export’s guess', () => {
  // The export does not have 11-19 either, but if it ever did, the LEDGER's refusal is
  // the more honest answer: it is the thing that knows the window was cut.
  const ledger = [dl.entryFor({ sessionDate: '2026-11-19', session: sess({ sessionDate: '2026-11-19' }),
                                pricedFromFirstRow: false, reason: dl.OUT_OF_WINDOW_REASON, savedAt: 1 })];
  const rows = dl.mergeDayList(ledger, []);
  assert.strictEqual(rows[0].netPnl, null);
  assert.strictEqual(rows[0].ledgerStatus, dl.STATUS.NOT_PRICED);
  assert.match(rows[0].ledgerNote, /out of TradingView.s window/);
});

test('mergeDayList survives empty and absent inputs', () => {
  assert.deepStrictEqual(dl.mergeDayList([], []), []);
  assert.deepStrictEqual(dl.mergeDayList(null, null), []);
  assert.strictEqual(dl.mergeDayList(null, [{ sessionDate: '2026-11-13', netPnl: 1 }]).length, 1);
});

// ── The sentence a person reads ──────────────────────────────────────────

test('each status says what it means in words', () => {
  const of = (e) => dl.entryText(e);
  assert.match(of({ status: dl.STATUS.OK, netPnl: 1, ampNet: 1, difference: 0 }), /matches AMP/);
  assert.match(of({ status: dl.STATUS.DIFFERS, netPnl: 1, ampNet: 2, difference: -1 }), /AMP says/);
  assert.match(of({ status: dl.STATUS.NOT_PRICED, reason: 'out of the window' }), /out of the window/);
  assert.match(of({ status: dl.STATUS.AWAITING_AMP }), /not rolled|waiting/i);
  assert.match(of({ status: dl.STATUS.NO_TRADING }), /did not trade|no trading/i);
});
