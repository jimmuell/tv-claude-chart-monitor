'use strict';

// GYM-TAG-BUTTON — the surface the panel talks to, for setups and for tagging.
//
// Prompt 78 left the setup IPC handlers untested (its report §7.4) because TVCM has no
// harness for `ipcMain.handle`. This is that harness: every handler in index.ts is now one
// line forwarding to this object, so exercising the object exercises what the panel calls.
// Named *.electron.test.js because it drives a real SQLite store.

const test   = require('node:test');
const assert = require('node:assert');
const fs     = require('fs');
const os     = require('os');
const path   = require('path');

const { GymTradeStore } = require(path.join(__dirname, '../../dist/main/main/gym-trade-store.js'));
const { createSetupApi } = require(path.join(__dirname, '../../dist/main/main/gym-setup-api.js'));

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'gym-setup-api-'));
}

/** An api wired to a real store, with the open position under the test's control. */
function wired(over) {
  const store = new GymTradeStore(tmpDir());
  const held = { qty: 0, ...over };
  const api = createSetupApi({ store: () => store, openQty: () => held.qty });
  return { store, api, held };
}

/** One closed round trip, as paper-journal's priceAll emits it. */
function trade(over) {
  return {
    id: 1, status: 'CLOSED', direction: 'long', sessionDate: '2026-12-09',
    crossesBoundary: false,
    openTime: '2026-12-09 07:15:03', closeTime: '2026-12-09 07:46:02',
    entryQty: 5, exitQty: 5, avgEntry: 7246.5, avgExit: 7252.25,
    contractSides: 10, gross: 143.75, fees: 5.9, net: 137.85,
    orderIds: ['3914422717', '3914569439'], fillCount: 2,
    paperSegment: 0, endedByReset: false,
    ...over,
  };
}

// ── The setup list (the tests prompt 78 owed) ──────────────────────────

test('the panel is handed the active setups, and the retired ones only when it asks', () => {
  const { store, api } = wired();
  assert.strictEqual(api.listSetups().length, 1);
  const extra = api.addSetup('Opening range break', 'Break of the 08:30-08:45 range');
  assert.strictEqual(api.listSetups().length, 2);
  api.retireSetup(extra.id);
  assert.strictEqual(api.listSetups().length, 1, 'retired setups are off the list');
  assert.strictEqual(api.listSetups(true).length, 2, 'but a report can still see them');
  store.close();
});

test('the panel gets a refusal, not an exception, for a bad setup name', () => {
  const { store, api } = wired();
  assert.strictEqual(api.addSetup('', 'nothing'), null);
  assert.strictEqual(api.addSetup('Trend pullback (1-min)', 'again'), null);
  assert.strictEqual(api.renameSetup(999, 'ghost'), 0);
  store.close();
});

test('removing a setup answers with a reason the panel can show', () => {
  const { store, api } = wired();
  const spare = api.addSetup('Unused idea', 'tried once');
  assert.deepStrictEqual(api.removeSetup(spare.id), { removed: true, reason: null });

  const used = api.listSetups()[0].id;
  store.save({ trades: [trade()] }, 'acct');
  api.tagTrade(store.all()[0].trade_key, used);
  const refused = api.removeSetup(used);
  assert.strictEqual(refused.removed, false);
  assert.match(refused.reason, /retire it instead/i);
  store.close();
});

test('with no store open every call answers instead of throwing', () => {
  // The panel can be up before the record is; a dead handler must not crash the window.
  const api = createSetupApi({ store: () => null, openQty: () => 0 });
  assert.deepStrictEqual(api.listSetups(), []);
  assert.strictEqual(api.addSetup('x', 'y'), null);
  assert.strictEqual(api.renameSetup(1, 'x'), 0);
  assert.strictEqual(api.retireSetup(1), 0);
  assert.strictEqual(api.removeSetup(1).removed, false);
  assert.strictEqual(api.status().setups.length, 0);
  assert.strictEqual(api.setPendingTag(1).ok, false);
  assert.strictEqual(api.tagTrade('k', 1).tagged, false);
});

// ── Tagging, as the control drives it ──────────────────────────────────

test('with a position open the status offers the setups and no chosen one yet', () => {
  const { store, api, held } = wired();
  held.qty = 5;
  const s = api.status();
  assert.strictEqual(s.positionOpen, true);
  assert.strictEqual(s.setups.length, 1);
  assert.strictEqual(s.pendingSetupId, null, 'nothing is chosen until Jim clicks');
  assert.strictEqual(s.lastClosed, null);
  store.close();
});

test('one click sets the pending tag and the status shows which setup is applied', () => {
  const { store, api, held } = wired();
  held.qty = -2;
  const id = api.listSetups()[0].id;
  assert.strictEqual(api.setPendingTag(id).ok, true);
  assert.strictEqual(api.status().pendingSetupId, id, 'the control can highlight it');
  assert.strictEqual(api.status().pendingSetupName, 'Trend pullback (1-min)');
  // Clicking it again takes it off, which is how one button both sets and unsets.
  assert.strictEqual(api.setPendingTag(null).ok, true);
  assert.strictEqual(api.status().pendingSetupId, null);
  store.close();
});

test('when flat the status offers the last closed trade, and says it is untagged', () => {
  const { store, api } = wired();
  store.save({ trades: [trade()] }, 'acct');
  const s = api.status();
  assert.strictEqual(s.positionOpen, false);
  assert.ok(s.lastClosed, 'there is something to tag if he forgot');
  assert.strictEqual(s.lastClosed.setup_id, null);
  assert.strictEqual(s.lastClosed.setup_name, null);

  const id = api.listSetups()[0].id;
  assert.strictEqual(api.tagTrade(s.lastClosed.trade_key, id).tagged, true);
  assert.strictEqual(api.status().lastClosed.setup_name, 'Trend pullback (1-min)');
  store.close();
});

test('the status never invents a trade to tag when there is none', () => {
  const { store, api } = wired();
  assert.strictEqual(api.status().lastClosed, null);
  store.close();
});

// ── GYM-TAG-GUARD: rule 1 where the control enforces it ───────────────

test('the control refuses a pending tag while flat, and says why', () => {
  const { store, api, held } = wired();
  held.qty = 0;
  const id = api.listSetups()[0].id;
  const r = api.setPendingTag(id);
  assert.strictEqual(r.ok, false);
  assert.match(r.reason, /no position open/i);
  assert.strictEqual(api.status().pendingSetupId, null);

  // Holding five contracts, the same click is accepted.
  held.qty = 5;
  assert.strictEqual(api.setPendingTag(id).ok, true);
  assert.strictEqual(api.status().pendingSetupId, id);
  store.close();
});

test('clearing a pending tag works whatever the position is doing', () => {
  const { store, api, held } = wired();
  held.qty = 3;
  const id = api.listSetups()[0].id;
  api.setPendingTag(id);
  held.qty = 0;                       // he flattened before un-choosing
  assert.strictEqual(api.setPendingTag(null).ok, true);
  assert.strictEqual(api.status().pendingSetupId, null);
  store.close();
});
