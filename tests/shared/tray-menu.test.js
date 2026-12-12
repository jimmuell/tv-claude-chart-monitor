'use strict';

// The tray menu's structure. Pure template, no Electron — index.ts attaches the
// click handlers by id.

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');

const { trayMenuTemplate, menuItemIds, escapeMenuLabel } = require(path.join(__dirname, '../../src/shared/tray-menu.js'));

const labels = (items) => items.filter(i => i.label).map(i => i.label);

test('the top level offers the panel, P&L and Troubleshooting', () => {
  const t = trayMenuTemplate({ panelVisible: false, alwaysOnTop: true });
  assert.deepStrictEqual(labels(t), [
    'Show Panel', 'Refresh Now', 'Always on Top',
    'Order History & P&L', 'Paper mode', 'Save trading record now',
    'Troubleshooting', 'Quit',
  ]);
});

test('Order History & P&L is present and opens from the tray', () => {
  const ids = menuItemIds(trayMenuTemplate({}));
  assert.ok(ids.includes('pnlWindow'), 'the window must be reachable from the tray menu');
});

test('Troubleshooting holds the log folder and the recorder reset', () => {
  const t = trayMenuTemplate({});
  assert.ok(!labels(t).includes('Open Log Folder'), 'it must not be at the top level');
  const trouble = t.find(i => i.id === 'troubleshooting');
  assert.ok(trouble, 'a Troubleshooting item must exist');
  assert.deepStrictEqual(labels(trouble.submenu), ['Open Log Folder', 'Reset trade recorder data…']);
});

test('the reset item is worded as a dialog, not an instant action', () => {
  const reset = trayMenuTemplate({}).find(i => i.id === 'troubleshooting')
    .submenu.find(i => i.id === 'resetRecorder');
  assert.ok(reset.label.endsWith('…'), 'an ellipsis promises a confirmation step');
});

test('the journal is gone from the menu', () => {
  const ids = menuItemIds(trayMenuTemplate({}));
  assert.ok(!ids.includes('openJournal'), 'the journal has been retired');
  assert.ok(!labels(trayMenuTemplate({})).some(l => /journal/i.test(l)));
});

test('the panel item reflects whether the panel is showing', () => {
  assert.strictEqual(trayMenuTemplate({ panelVisible: true }).find(i => i.id === 'togglePanel').label, 'Hide Panel');
  assert.strictEqual(trayMenuTemplate({ panelVisible: false }).find(i => i.id === 'togglePanel').label, 'Show Panel');
});

test('Always on Top is a checkbox that reflects the window', () => {
  const on  = trayMenuTemplate({ alwaysOnTop: true }).find(i => i.id === 'alwaysOnTop');
  const off = trayMenuTemplate({ alwaysOnTop: false }).find(i => i.id === 'alwaysOnTop');
  assert.strictEqual(on.type, 'checkbox');
  assert.strictEqual(on.checked, true);
  assert.strictEqual(off.checked, false);
});

test('every item carries an id so a handler can be attached, and ids are unique', () => {
  const ids = menuItemIds(trayMenuTemplate({}));
  assert.deepStrictEqual(ids, [...new Set(ids)], 'duplicate ids would cross-wire two menu items');
  const t = trayMenuTemplate({});
  for (const item of t) {
    if (item.type === 'separator') continue;
    assert.ok(item.id, `"${item.label}" has no id`);
  }
});

test('missing state still produces a usable menu', () => {
  assert.doesNotThrow(() => trayMenuTemplate(undefined));
  assert.ok(trayMenuTemplate(undefined).length > 0);
});

test('ampersands are doubled, or Electron eats them as mnemonics', () => {
  // Seen for real: "Order History & P&L" rendered as "Order History  PL".
  assert.strictEqual(escapeMenuLabel('Order History & P&L'), 'Order History && P&&L');
  assert.strictEqual(escapeMenuLabel('Quit'), 'Quit');
  assert.strictEqual(escapeMenuLabel(undefined), '');
});

test('every label with an ampersand survives escaping intact', () => {
  const walk = (items) => items.forEach(i => {
    if (i.label) {
      const rendered = escapeMenuLabel(i.label).replace(/&&/g, '&');
      assert.strictEqual(rendered, i.label, `"${i.label}" would not render as written`);
    }
    if (i.submenu) walk(i.submenu);
  });
  walk(trayMenuTemplate({}));
});

// ── Paper mode (TVCM-26) ──────────────────────────────────────────────────
// One setting, three places. The tray is the one Jim can reach without opening
// the analyzer panel, which starts analyses just by being shown.

test('Paper mode is a checkbox in the tray menu, reflecting the setting', () => {
  const off = trayMenuTemplate({ paperMode: false });
  const on  = trayMenuTemplate({ paperMode: true });
  const find = (t) => t.find(i => i.id === 'paperMode');
  assert.ok(find(off), 'the tray must offer Paper mode');
  assert.strictEqual(find(off).type, 'checkbox');
  assert.strictEqual(find(off).checked, false);
  assert.strictEqual(find(on).checked, true);
  assert.strictEqual(find(on).label, 'Paper mode');
});

test('Paper mode sits at the top level, not buried in Troubleshooting', () => {
  const top = trayMenuTemplate({}).filter(i => i.id).map(i => i.id);
  assert.ok(top.includes('paperMode'), 'it must be reachable in one click: ' + top.join(', '));
});

test('a missing paperMode state reads as off, never as on', () => {
  assert.strictEqual(trayMenuTemplate({}).find(i => i.id === 'paperMode').checked, false);
  assert.strictEqual(trayMenuTemplate().find(i => i.id === 'paperMode').checked, false);
});

// ── TVCM-61: the tray says which mode TVCM is in ────────────────────────
//
// The panel strip is the main place, but Jim often has the panel hidden — and a hidden
// panel is exactly when "is this thing still running?" is hardest to answer. The tray
// carries the same sentence in one line.

test('the mode line is the first thing in the menu, and is not clickable', () => {
  const items = trayMenuTemplate({ modeLine: 'AUTO · every bar · until 4:30 PM CT · last 9:17 AM CT' });
  assert.strictEqual(items[0].label, 'AUTO · every bar · until 4:30 PM CT · last 9:17 AM CT');
  assert.strictEqual(items[0].enabled, false, 'it is a status line, not a command');
  assert.ok(!items[0].id, 'nothing to click means no id to wire');
  assert.strictEqual(items[1].type, 'separator');
});

test('with no mode line the menu is exactly as it was', () => {
  const before = trayMenuTemplate({});
  assert.notStrictEqual(before[0].label, undefined);
  assert.strictEqual(before[0].id, 'togglePanel', 'the old first item stays first');
});

test('the mode line never swallows an ampersand', () => {
  const items = trayMenuTemplate({ modeLine: 'MARKET CLOSED · weekend & holiday' });
  assert.strictEqual(escapeMenuLabel(items[0].label), 'MARKET CLOSED · weekend && holiday');
});

// ── TVCM-62: every item in the menu actually does something ─────────────
//
// The menu had never been audited. Items have been added by seven different prompts
// since 11-14 (the P&L window, paper mode, troubleshooting, the mode line, the off-hours
// switch), and an item whose id has no handler renders perfectly and does nothing when
// clicked — which is exactly the complaint that started TVCM-62.

const fs = require('fs');

/** Ids of items that actually get clicked — a submenu parent only opens its submenu. */
function clickableIds(items) {
  const out = [];
  for (const item of items) {
    if (item.submenu) { out.push(...clickableIds(item.submenu)); continue; }
    if (item.id) out.push(item.id);
  }
  return out;
}

test('every clickable menu id has a handler wired in index.ts', () => {
  const index = fs.readFileSync(path.join(__dirname, '../../src/main/index.ts'), 'utf8');
  const actions = index.slice(index.indexOf('function trayMenuActions'));
  const body = actions.slice(0, actions.indexOf('\n}'));

  // Both shapes of the menu: with the off-hours switch offered and without it.
  for (const state of [{ canAutoOffHours: true }, { canAutoOffHours: false }]) {
    const ids = clickableIds(trayMenuTemplate(state));
    assert.ok(ids.length >= 8, `expected a full menu, got ${ids.length}`);
    for (const id of ids) {
      assert.match(body, new RegExp(`\\b${id}\\s*:`), `"${id}" is in the menu with no handler`);
    }
  }
});

test('a submenu parent is allowed to do nothing, because it opens the submenu', () => {
  const ids = menuItemIds(trayMenuTemplate({}));
  assert.ok(ids.includes('troubleshooting'));
  assert.ok(ids.includes('openLogFolder') && ids.includes('resetRecorder'),
    'its children are the things that act');
});

test('Refresh Now goes through the manual path, not the scheduler', () => {
  // The TVCM-62 bug exactly: scheduler.triggerNow() asks the AUTOMATIC gate, so the item
  // did nothing off-hours while the panel's identically-named button worked.
  const index = fs.readFileSync(path.join(__dirname, '../../src/main/index.ts'), 'utf8');
  assert.ok(!/refreshNow:\s*\(\)\s*=>\s*scheduler\?\.triggerNow\(\)/.test(index),
    'Refresh Now must never be wired straight to the scheduler again');
  assert.match(index, /refreshNow:\s*\(\)\s*=>\s*\{\s*void manualAnalysis\.run\(\)/);
});

// ── GYM-BACKUP: one click copies the trading record ───────────────────

test('the menu offers a one-click copy of the trading record', () => {
  // It sits beside Order History & P&L rather than under Troubleshooting: protecting the
  // record is something Jim does on purpose, not something he does when something is wrong.
  const ids = menuItemIds(trayMenuTemplate({}));
  assert.ok(ids.includes('saveRecord'), 'the item must exist at the top level');
  const item = trayMenuTemplate({}).find(i => i.id === 'saveRecord');
  assert.match(item.label, /save trading record now/i);
});

test('the copy item is never hidden by state, because a backup is always allowed', () => {
  for (const state of [{}, { paperMode: true }, { panelVisible: true }, { modeLine: 'x' }]) {
    assert.ok(menuItemIds(trayMenuTemplate(state)).includes('saveRecord'), JSON.stringify(state));
  }
});
