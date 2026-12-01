'use strict';

// May TVCM be restarted right now?
//
// The gate exists because on 2026-11-17 TVCM was relaunched with 5 open contracts —
// "flat" had been checked by reading a number and deciding it looked fine. A quit that
// depends on a process exiting zero cannot be talked out of.
//
// TVCM-56 widens it. It only ever passed on AMP Live, so while Jim practises on Paper
// Trading the app can never be updated at all: v0.2.7 merged and could not load. What
// the gate protects is the monitoring of REAL money; a sixty-second gap while flat on a
// paper account risks nothing. So paper passes too — but only when flat, and everything
// else it refused it still refuses.
//
// The decision lives here, as a pure function, so all six cases can be tested without a
// CDP connection and without restarting anything.

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const gate = require(path.join(__dirname, '../../src/shared/restart-gate.js'));

/** A payload in the shape the page expression ships. */
const payload = (over) => ({
  brokerId: 'amp', account: '1877382',
  positions: [], positionsAvailable: true, ...over,
});
/** The real AMP flat row: a row that still exists, with no side (TVCM-54). */
const FLAT_ROW = { symbol: 'CME_MINI:MESZ2026', qty: 0, side: null, profit: -46.25, openCount: 0 };
/** The real paper short-10 row (TVCM-52). */
const SHORT_10 = { symbol: 'CME_MINI:MESZ2026', qty: 10, side: -1, profit: null };

// ── The six the prompt names ─────────────────────────────────────────────

test('paper + flat passes, and says it is paper', () => {
  const r = gate.decide(payload({ brokerId: 'paper', account: '7151291', positions: [FLAT_ROW] }));
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.broker, 'paper');
  assert.strictEqual(r.openQty, 0);
  assert.match(r.message, /paper/i);
});

test('paper + short 10 refuses', () => {
  const r = gate.decide(payload({ brokerId: 'paper', account: '7151291', positions: [SHORT_10] }));
  assert.strictEqual(r.ok, false);
  assert.match(r.reason, /NOT flat/);
  assert.match(r.reason, /-10/, 'the sign must be honoured — {qty:10, side:-1} is SHORT ten');
});

test('amp + flat passes, and says it is live', () => {
  const r = gate.decide(payload({ positions: [FLAT_ROW] }));
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.broker, 'amp');
  assert.match(r.message, /amp/i);
});

test('amp + a short position refuses', () => {
  const r = gate.decide(payload({ positions: [{ symbol: 'MES', qty: 3, side: -1 }] }));
  assert.strictEqual(r.ok, false);
  assert.match(r.reason, /NOT flat/);
  assert.match(r.reason, /-3/);
});

test('Bar Replay refuses — it is not an account', () => {
  const r = gate.decide(payload({ brokerId: 'replaybroker', positions: [FLAT_ROW] }));
  assert.strictEqual(r.ok, false);
  assert.match(r.reason, /replaybroker|replay/i);
});

test('no broker refuses', () => {
  for (const b of [null, undefined, '']) {
    const r = gate.decide(payload({ brokerId: b, positions: [FLAT_ROW] }));
    assert.strictEqual(r.ok, false, String(b));
    assert.match(r.reason, /broker/i);
  }
});

// ── Everything else it refused, it still refuses ─────────────────────────

test('an unknown broker refuses', () => {
  const r = gate.decide(payload({ brokerId: 'someotherbroker', positions: [FLAT_ROW] }));
  assert.strictEqual(r.ok, false);
  assert.match(r.reason, /someotherbroker/);
});

test('a position nobody reported is never read as flat', () => {
  // Number(null) is 0, which would read as flat — the trap TVCM-36 found. "I could not
  // tell" and "you are flat" must not share an exit code.
  for (const over of [{ positionsAvailable: false }, { positions: null }, { positions: 'nope' }]) {
    const r = gate.decide(payload(over));
    assert.strictEqual(r.ok, false, JSON.stringify(over));
    assert.match(r.reason, /gave no answer|could not be read/i);
  }
});

test('an unreadable payload refuses rather than passing', () => {
  for (const bad of [null, undefined, 'nope', 42, {}]) {
    assert.strictEqual(gate.decide(bad).ok, false, JSON.stringify(bad));
  }
  assert.strictEqual(gate.decide({ error: 'TVCM-LF-NO-API', message: 'x' }).ok, false);
});

test('an empty positions list is flat — some brokers send no row at all', () => {
  assert.strictEqual(gate.decide(payload({ positions: [] })).ok, true);
  assert.strictEqual(gate.decide(payload({ brokerId: 'paper', positions: [] })).ok, true);
});

test('the flat row AMP really sends is accepted, side and all', () => {
  // TVCM-54: {qty: 0, side: null}. A flat position has no direction and needs none.
  assert.strictEqual(gate.decide(payload({ positions: [FLAT_ROW] })).ok, true);
  // ...but an OPEN row with no readable side is refused, not guessed at as a long.
  const r = gate.decide(payload({ positions: [{ symbol: 'MES', qty: 5, side: null }] }));
  assert.strictEqual(r.ok, false);
});

test('two symbols that net to zero are still flat, and one that does not is not', () => {
  assert.strictEqual(gate.decide(payload({
    positions: [{ symbol: 'A', qty: 3, side: 1 }, { symbol: 'B', qty: 3, side: -1 }] })).ok, true);
  assert.strictEqual(gate.decide(payload({
    positions: [{ symbol: 'A', qty: 3, side: 1 }, { symbol: 'B', qty: 1, side: -1 }] })).ok, false);
});

test('the brokers it will restart on are exactly amp and paper', () => {
  assert.deepStrictEqual(gate.RESTARTABLE_BROKERS.slice().sort(), ['amp', 'paper']);
});
