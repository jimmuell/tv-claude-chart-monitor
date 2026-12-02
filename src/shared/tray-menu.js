'use strict';

/**
 * The tray menu's shape, with no Electron in it, so the structure can be tested.
 * index.ts turns each `id` into a click handler; nothing here knows what the items do.
 */

/**
 * The menu as a list of items. Diagnostics live under Troubleshooting so the top
 * level stays about the two things Jim opens daily: the panel and his P&L.
 */
function trayMenuTemplate(state) {
  const s = state || {};
  return [
    // TVCM-61: which mode TVCM is in, and when it last analysed. A status line, not a
    // command — Jim often works with the panel hidden, and that is exactly when "is this
    // still running?" is hardest to answer.
    ...(s.modeLine ? [{ label: s.modeLine, enabled: false }, { type: 'separator' }] : []),
    { id: 'togglePanel', label: s.panelVisible ? 'Hide Panel' : 'Show Panel' },
    { id: 'refreshNow',  label: 'Refresh Now' },
    { type: 'separator' },
    { id: 'alwaysOnTop', label: 'Always on Top', type: 'checkbox', checked: !!s.alwaysOnTop },
    { type: 'separator' },
    { id: 'pnlWindow',   label: 'Order History & P&L' },
    // Paper mode lives at the top level because the only other in-app place to change
    // it is the analyzer panel, and showing the panel starts analyses.
    { id: 'paperMode',   label: 'Paper mode', type: 'checkbox', checked: !!s.paperMode },
    { type: 'separator' },
    {
      id: 'troubleshooting',
      label: 'Troubleshooting',
      submenu: [
        { id: 'openLogFolder', label: 'Open Log Folder' },
        { id: 'resetRecorder', label: 'Reset trade recorder data…' },
      ],
    },
    { type: 'separator' },
    { id: 'quit', label: 'Quit' },
  ];
}

/**
 * Doubles every ampersand. Electron treats a single "&" in a menu label as a mnemonic
 * marker and swallows it, which turned "Order History & P&L" into "Order History  PL".
 */
function escapeMenuLabel(label) {
  return String(label == null ? '' : label).replace(/&/g, '&&');
}

/** Every item id in the template, including nested ones, for wiring and for tests. */
function menuItemIds(template) {
  const out = [];
  for (const item of template) {
    if (item.id) out.push(item.id);
    if (item.submenu) out.push(...menuItemIds(item.submenu));
  }
  return out;
}

module.exports = { trayMenuTemplate, menuItemIds, escapeMenuLabel };
