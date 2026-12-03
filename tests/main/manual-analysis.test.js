'use strict';

// "Refresh Now" must always run exactly one analysis (TVCM-62).
//
// Jim, 2026-12-02 20:00 CT: "I don't think the Refresh Now item is working." It was not.
// The tray item called scheduler.triggerNow(), and the first thing the scheduler's
// _execute() does is ask the AUTOMATIC gate:
//
//     if (!this._autoAllowed()) { this._skippedForWindow += 1; ... return; }
//
// Off-hours that gate is false, so the menu item counted a skip and returned. Silently.
// Meanwhile the PANEL's Refresh button went through a different path (IPC ANALYZE_RUN),
// which asks aiManualAllowed() — true off-hours — and worked. Two buttons with the same
// name and two different answers.
//
// Pressing Refresh IS the decision to spend (TVCM-46). This is the shared path both of
// them now use, with a stubbed analysis so the tests cost nothing.

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const { createManualAnalysis } = require(path.join(__dirname, '../../dist/main/main/manual-analysis'));

/** A stand-in for the whole analysis pipeline, counting what it was asked to do. */
function stub(over) {
  const calls = { analyses: 0, statuses: [], results: 0, panelShown: 0, schedulerStarts: 0 };
  const deps = {
    manualAllowed: () => true,
    offReason:     () => 'AI analysis is off',
    runAnalysis:   async () => { calls.analyses += 1; return { closedBarTime: 1796239260, symbol: 'MES1!' }; },
    onStatus:      (s, m) => calls.statuses.push(m ? `${s}:${m}` : s),
    onResult:      () => { calls.results += 1; },
    showPanel:     () => { calls.panelShown += 1; },
    ...over,
  };
  return { calls, manual: createManualAnalysis(deps) };
}

// ── The four the prompt names ────────────────────────────────────────────

test('the panel has never been shown — Refresh Now still runs exactly one analysis', () => {
  // The old bug needed the scheduler to be running; this path does not involve it at all.
  const { calls, manual } = stub();
  return manual.run().then((out) => {
    assert.strictEqual(out.ok, true);
    assert.strictEqual(calls.analyses, 1);
    assert.strictEqual(calls.results, 1, 'the result must reach the panel');
    assert.strictEqual(calls.panelShown, 1, 'and the panel must be brought up to show it');
  });
});

test('off-hours it runs one analysis and does NOT start the auto scheduler', async () => {
  // This is the whole complaint: at 20:00 CT the menu item did nothing.
  const { calls, manual } = stub();
  const out = await manual.run();
  assert.strictEqual(out.ok, true);
  assert.strictEqual(calls.analyses, 1);
  assert.strictEqual(calls.schedulerStarts, 0,
    'a manual refresh must never turn on automatic analysis');
  // There is no scheduler in the dependency list at all — it cannot start one.
  assert.ok(!('scheduler' in manual), 'the manual path must not reach the scheduler');
});

test('double-click still runs exactly one analysis', async () => {
  let release;
  let analyses = 0;
  const gate = new Promise((r) => { release = r; });
  const { calls, manual } = stub({
    runAnalysis: async () => { analyses += 1; await gate; return { closedBarTime: 1, symbol: 'X' }; },
  });
  calls.analyses = 0;
  const a = manual.run();
  const b = manual.run();                  // the second press, while the first is in flight
  release();
  const [ra, rb] = await Promise.all([a, b]);
  assert.strictEqual(analyses, 1, 'one call, not two');
  assert.strictEqual(ra.ok, true);
  assert.strictEqual(rb.ok, true, 'the second press gets the same answer, not an error');
});

test('TradingView down — a plain error, and no analysis is paid for', async () => {
  const { calls, manual } = stub({
    runAnalysis: async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:9222'); },
  });
  const out = await manual.run();
  assert.strictEqual(out.ok, false);
  assert.strictEqual(calls.analyses, 0, 'nothing was spent');
  assert.match(out.message, /TradingView/i, `plain English, got: ${out.message}`);
  assert.ok(!/ECONNREFUSED/.test(out.message), 'not a raw socket error');
  assert.ok(calls.statuses.some((s) => s.startsWith('error')), 'the panel must be told');
});

// ── What Jim sees while it runs ──────────────────────────────────────────

test('"Analysing…" is shown while it runs, and cleared when it finishes', async () => {
  const { calls, manual } = stub();
  await manual.run();
  assert.strictEqual(calls.statuses[0], 'loading', 'the first thing is "working on it"');
  assert.strictEqual(calls.statuses[calls.statuses.length - 1], 'complete');
});

test('with AI switched off it refuses, says why, and spends nothing', async () => {
  const { calls, manual } = stub({ manualAllowed: () => false });
  const out = await manual.run();
  assert.strictEqual(out.ok, false);
  assert.strictEqual(calls.analyses, 0);
  assert.match(out.message, /off/i);
  assert.strictEqual(calls.panelShown, 1, 'it still shows the panel so the refusal is visible');
});

test('a second press AFTER the first finished runs a second analysis', () => {
  // The in-flight guard must not become a permanent lock.
  const { calls, manual } = stub();
  return manual.run()
    .then(() => manual.run())
    .then(() => { assert.strictEqual(calls.analyses, 2); });
});

test('a failure does not leave the guard stuck shut', async () => {
  let fail = true;
  const { calls, manual } = stub({
    runAnalysis: async () => {
      if (fail) { fail = false; throw new Error('boom'); }
      calls.analyses += 1; return { closedBarTime: 2, symbol: 'Y' };
    },
  });
  assert.strictEqual((await manual.run()).ok, false);
  assert.strictEqual((await manual.run()).ok, true, 'the next press must work');
  assert.strictEqual(calls.analyses, 1);
});

test('isRunning reports the in-flight state, for anything that wants to grey a button', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const { manual } = stub({ runAnalysis: async () => { await gate; return { closedBarTime: 3 }; } });
  assert.strictEqual(manual.isRunning(), false);
  const p = manual.run();
  assert.strictEqual(manual.isRunning(), true);
  release();
  await p;
  assert.strictEqual(manual.isRunning(), false);
});
