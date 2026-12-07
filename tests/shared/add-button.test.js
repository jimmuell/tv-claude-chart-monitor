'use strict';

/**
 * TVCM-66 — pressing "Add" on the missing-fill banner did nothing.
 *
 * Jim, 2026-12-07 12:42 CT. It was not silent and it was not a validation refusal: the
 * correction WAS written, and it is still in `corrections-live.json` —
 *
 *     c-2026-12-07-12:38:17-Buy-5  [added]  Buy 5 @ 7219.75  on 2026-12-07
 *
 * — and the feed went on refusing the whole account, so the banner stayed up, today stayed
 * unpriced and the window stayed on 2026-11-30.
 *
 * The cause is an ORDER, and it is circular:
 *
 *     anchorFills(raw fills)        -> no anchor, because a fill is missing
 *     ...hard fail, return...       <- corrections are applied BELOW this line
 *     analyseWithCorrections(...)   <- never reached
 *
 * A correction can only be applied after the ledger anchors, and the ledger can only
 * anchor once the correction is applied. Before TVCM-65 the suggestion was raised only
 * on the path where anchoring had already succeeded, so the loop could not be entered.
 * TVCM-65 made the suggestion reachable from the refusal path without making the
 * acceptance reachable — half a feature, and this is the other half.
 *
 * Jim's accepted corrections are now folded in BEFORE the walk back. The rules that
 * decide whether a correction may be applied are untouched: same tick check, same bar
 * range, same "never invent a session" guard.
 */

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const lf = require(path.join(__dirname, '../../src/shared/live-feed.js'));
const c  = require(path.join(__dirname, '../../src/shared/corrections.js'));
const { analyseFills } = require(path.join(__dirname, '../../src/shared/order-history.js'));

const PAYLOAD = require(path.join(__dirname, '../fixtures/live-feed-2026-12-07-carried-position.json'));
const TODAY = '2026-12-07';
const FEE = 0.59;

/** Exactly the correction Jim's Add wrote, as the store holds it. */
const JIMS = {
  id: 'c-2026-12-07-12:38:17-Buy-5', mode: 'live',
  side: 'Buy', qty: 5, price: 7219.75,
  fillTime: '2026-12-07 12:38:17', sessionDate: TODAY, symbol: '',
  reason: 'closed by the broker but absent from TradingView’s records',
  source: 'inferred from balance', status: 'added',
  windowFrom: '2026-12-07 12:38:17', windowTo: null, createdAt: 1796669303522,
};

const fillsOf = (p) => lf.fillsFromPayload(p, { mode: 'live' }).fills
  .slice().sort((a, b) => (String(a.fillTime) < String(b.fillTime) ? -1 : 1));

const anchorOpts = (over) => ({
  historyTruncated: PAYLOAD.historyTruncated === true,
  currentSession: TODAY, mode: 'live',
  apply: c.applyCorrections,
  ...over,
});

// ── The cause, pinned ───────────────────────────────────────────────────

test('anchoring the RAW fills refuses — which is the loop Add could never break', () => {
  const a = lf.anchorFills(fillsOf(PAYLOAD), 0,
    { historyTruncated: true, currentSession: TODAY });
  assert.strictEqual(a.anchored, false);
  assert.strictEqual(a.todayPriceable, false);
});

test("Jim's correction was always valid — nothing ever asked it to apply", () => {
  const out = c.applyCorrections(fillsOf(PAYLOAD), [JIMS], { mode: 'live' });
  assert.deepStrictEqual(out.appliedIds, [JIMS.id], 'the rules accept it as it stands');
  assert.deepStrictEqual(out.superseded, []);
  assert.deepStrictEqual(out.withheld, []);
});

// ── The fix: fold them in before the walk back ──────────────────────────

test('with the correction folded in first, today anchors and prices', () => {
  const out = lf.anchorWithCorrections(fillsOf(PAYLOAD), 0, anchorOpts({ corrections: [JIMS] }));
  assert.strictEqual(out.anchored, true);
  assert.strictEqual(out.todayPriceable, true);
  assert.deepStrictEqual(out.appliedIds, [JIMS.id]);
  assert.ok(out.coveredSessions.includes(TODAY));
});

test("and the day it prices is the broker's day, to the cent", () => {
  const out = lf.anchorWithCorrections(fillsOf(PAYLOAD), 0, anchorOpts({ corrections: [JIMS] }));
  const today = analyseFills(out.fills, { perContractSideFee: FEE })
    .sessions.find(s => s.sessionDate === TODAY);
  const amp = PAYLOAD.balances.accountBalance - PAYLOAD.balances.prevDayBalance;
  assert.strictEqual(today.grossPnl, 817.50);
  assert.strictEqual(Number(amp.toFixed(2)), today.grossPnl, 'gross must equal AMP exactly');
  assert.strictEqual(today.fees, 213.58);
  assert.strictEqual(today.netPnl, 603.92);
  assert.strictEqual(today.contractSides, 362);
  assert.strictEqual(today.openPositionAtEnd, 0, 'and end where the broker says it is');
});

test('the correction is counted once, never twice', () => {
  const out = lf.anchorWithCorrections(fillsOf(PAYLOAD), 0, anchorOpts({ corrections: [JIMS] }));
  const added = out.fills.filter(f => f.correctionId === JIMS.id);
  assert.strictEqual(added.length, 1);
  // And the caller must not be tempted to apply them a second time: the merged fills are
  // handed back already corrected, which is why the reader analyses THESE.
  assert.strictEqual(out.fills.filter(f => f.isCorrection).length, 1);
});

test('no corrections at all behaves exactly as anchorFills did', () => {
  const plain = lf.anchorFills(fillsOf(PAYLOAD), 0, { historyTruncated: true, currentSession: TODAY });
  for (const corrections of [[], null, undefined]) {
    const out = lf.anchorWithCorrections(fillsOf(PAYLOAD), 0, anchorOpts({ corrections }));
    assert.strictEqual(out.anchored, plain.anchored);
    assert.strictEqual(out.reason, plain.reason);
    assert.deepStrictEqual(out.appliedIds, []);
  }
});

test('a suggestion is never applied — only Add makes one real', () => {
  const merelySuggested = { ...JIMS, status: 'suggested' };
  const out = lf.anchorWithCorrections(fillsOf(PAYLOAD), 0,
    anchorOpts({ corrections: [merelySuggested] }));
  assert.deepStrictEqual(out.appliedIds, []);
  assert.strictEqual(out.anchored, false, 'the day is still short until Jim accepts it');
});

test("a correction for a day the rows do not cover is withheld, and says so", () => {
  // TVCM-CORR-NO-DAY: a correction must never become a session of its own.
  const strayDay = { ...JIMS, id: 'c-stray', sessionDate: '2026-10-01',
                     fillTime: '2026-10-01 09:00:00' };
  const out = lf.anchorWithCorrections(fillsOf(PAYLOAD), 0,
    anchorOpts({ corrections: [JIMS, strayDay] }));
  assert.deepStrictEqual(out.appliedIds, [JIMS.id]);
  assert.deepStrictEqual(out.withheld, ['c-stray'], 'the caller must be able to say why');
  assert.strictEqual(out.anchored, true, 'and one bad correction must not lose the good one');
});

test('a correction a real fill has overtaken is dropped, not double counted', () => {
  const today = fillsOf(PAYLOAD).filter(f => f.sessionDate === TODAY);
  const real = today[today.length - 1];
  const dupe = { ...JIMS, id: 'c-dupe', side: real.side, qty: real.qty,
                 price: real.price, fillTime: real.fillTime };
  const out = lf.anchorWithCorrections(fillsOf(PAYLOAD), 0,
    anchorOpts({ corrections: [dupe] }));
  assert.deepStrictEqual(out.superseded, ['c-dupe']);
  assert.deepStrictEqual(out.appliedIds, []);
});

test('a broken apply function leaves the refusal standing rather than taking the read down', () => {
  const out = lf.anchorWithCorrections(fillsOf(PAYLOAD), 0, anchorOpts({
    corrections: [JIMS], apply: () => { throw new Error('boom'); },
  }));
  assert.strictEqual(out.anchored, false);
  assert.deepStrictEqual(out.appliedIds, []);
  assert.ok(out.reason, 'and it still says why');
});

// ── What the refusal path must solve against ───────────────────────────

test('a refusal hands back the CORRECTED rows, so the next suggestion is not the last one', () => {
  // If the solver were re-run on the raw rows it would suggest the fill Jim has already
  // accepted, for ever — the banner would never clear even once Add worked.
  const out = lf.anchorWithCorrections(fillsOf(PAYLOAD), 0,
    anchorOpts({ corrections: [{ ...JIMS, qty: 2 }] }));   // a partial fix: still short
  assert.strictEqual(out.anchored, false, 'two of the five contracts is not enough');
  assert.ok(Array.isArray(out.correctedFills));
  assert.strictEqual(out.correctedFills.filter(f => f.isCorrection).length, 1,
    'and the rows it hands back already contain what Jim accepted');
  const stillShort = out.correctedFills
    .filter(f => f.sessionDate === TODAY)
    .reduce((n, f) => n + lf.signedQty(f), 0);
  assert.strictEqual(stillShort, -3, 'three contracts short now, not five');
});

test('an anchored read hands back the corrected rows too', () => {
  const out = lf.anchorWithCorrections(fillsOf(PAYLOAD), 0, anchorOpts({ corrections: [JIMS] }));
  assert.strictEqual(out.anchored, true);
  assert.ok(out.correctedFills.length >= out.fills.length);
});

// ── The window must open on today, even when today has no figure ────────
//
// Jim's window was showing 2026-11-30 — a day a fortnight old, with "no file" and a
// TVCM-LF-TRUNCATED badge — because the list is built from the sources that HAVE a day
// and none of them had today. The window picks list[0], so the fix is that today is
// always in the list, and first, with the reason attached instead of a figure.

const merge = require(path.join(__dirname, '../../src/shared/pnl-merge.js'));

const past = [
  { sessionDate: '2026-11-30', netPnl: -47.43, grossPnl: -40, fees: 7.43,
    contractSides: 2, tradeCount: 1, openPositionAtEnd: 0 },
  { sessionDate: '2026-11-27', netPnl: 12, grossPnl: 20, fees: 8,
    contractSides: 4, tradeCount: 2, openPositionAtEnd: 0 },
];

test('today is put at the head of the list when no source holds it', () => {
  const out = merge.withTodayRow(past, TODAY, 'a fill is missing from TradingView’s records');
  assert.strictEqual(out[0].sessionDate, TODAY, 'the window picks list[0]');
  assert.strictEqual(out.length, 3, 'and nothing is lost');
  assert.strictEqual(out[1].sessionDate, '2026-11-30');
});

test('a today with no figure carries nulls and the reason, never a zero', () => {
  const [today] = merge.withTodayRow(past, TODAY, 'a fill is missing');
  for (const k of ['netPnl', 'grossPnl', 'fees', 'contractSides', 'tradeCount', 'openPositionAtEnd']) {
    assert.strictEqual(today[k], null, `${k} must be null, never a stand-in for zero`);
  }
  assert.strictEqual(today.ledgerStatus, 'not-priced');
  assert.strictEqual(today.ledgerNote, 'a fill is missing');
});

test('a list that already has today is left exactly as it is', () => {
  const withToday = [{ sessionDate: TODAY, netPnl: 603.92, grossPnl: 817.5, fees: 213.58,
                       contractSides: 362, tradeCount: 36, openPositionAtEnd: 0 }, ...past];
  assert.strictEqual(merge.withTodayRow(withToday, TODAY, 'ignored'), withToday,
    'once today prices, nothing here interferes');
});

test('no session date, no row — and rubbish in does not throw', () => {
  assert.deepStrictEqual(merge.withTodayRow(past, null, 'x'), past);
  assert.deepStrictEqual(merge.withTodayRow(past, '', 'x'), past);
  assert.deepStrictEqual(merge.withTodayRow(null, TODAY, 'x').map(s => s.sessionDate), [TODAY]);
});

// ── Add must never fail silently ───────────────────────────────────────
//
// It did, for half an hour: the correction was written, nothing applied it, and the
// banner looked exactly as it had before the press. Whatever happens, the button now
// answers — and when a rule refuses the correction it says which rule.

const made = { id: 'c-new', sessionDate: TODAY };

test('a correction that applied reports success', () => {
  const out = c.correctionOutcome({ appliedCorrections: ['c-new'] }, made);
  assert.strictEqual(out.ok, true);
  assert.strictEqual(out.reason, null);
});

test('a correction withheld for having no day to correct says exactly that', () => {
  const out = c.correctionOutcome(
    { appliedCorrections: [], correctionsWithheld: ['c-new'] }, made);
  assert.strictEqual(out.ok, false);
  assert.match(out.reason, /no rows/i);
  assert.match(out.reason, /2026-12-07/, 'and names the day it could not attach to');
  assert.match(out.reason, /invent/i, 'the rule itself is worth saying out loud');
});

test('a correction TradingView has since reported itself says so', () => {
  const out = c.correctionOutcome(
    { appliedCorrections: [], correctionsSuperseded: ['c-new'] }, made);
  assert.strictEqual(out.ok, false);
  assert.match(out.reason, /TradingView/);
  assert.ok(!/invent/i.test(out.reason), 'a different refusal needs different words');
});

test('a correction that applied but left the day still unpriceable says the day is still short', () => {
  const out = c.correctionOutcome({
    appliedCorrections: ['c-new'], available: false,
    reason: '2026-12-07 cannot be priced: its fills disagree with the broker by 3 contracts',
  }, made);
  assert.strictEqual(out.ok, false);
  assert.match(out.reason, /3 contracts/, 'the remaining shortfall is the useful part');
});

test('nothing recorded at all is still an answer, not a shrug', () => {
  const out = c.correctionOutcome({ appliedCorrections: [] }, null);
  assert.strictEqual(out.ok, false);
  assert.ok(out.reason && out.reason.length > 0);
});

test('a feed that answered nothing does not crash the button', () => {
  for (const state of [null, undefined, {}]) {
    const out = c.correctionOutcome(state, made);
    assert.strictEqual(out.ok, false);
    assert.ok(out.reason);
  }
});
