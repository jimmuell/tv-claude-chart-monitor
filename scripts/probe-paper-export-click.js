#!/usr/bin/env node
/**
 * TVCM-25 Task 3, Route B — press the account manager's Download-data button and
 * describe whatever dialog appears.
 *
 * It clicks exactly one control: button[data-qa-id="download-data"]. It does not touch
 * the order ticket, and it re-reads the safety gate before clicking. Pass `describe` to
 * dump the currently-open dialog without clicking anything at all.
 *
 * Usage:
 *   node scripts/probe-paper-export-click.js open          — click Download data
 *   node scripts/probe-paper-export-click.js describe      — dump the open dialog, no click
 *   node scripts/probe-paper-export-click.js options       — open the source dropdown, list it
 *   node scripts/probe-paper-export-click.js select:<text> — pick that source from the dropdown
 *   node scripts/probe-paper-export-click.js download      — press Download
 *   node scripts/probe-paper-export-click.js cancel        — press Cancel, leaving nothing open
 */
const CDP = require('chrome-remote-interface');
const PORT = Number(process.env.CDP_PORT || 9222);
const MODE = process.argv[2] || 'describe';

const EXPR = `(async () => {
  const mode = ${JSON.stringify(MODE)};
  const o = { ts: new Date().toISOString(), mode };
  const api = window.TradingViewApi;
  const ci = api && api._chartApiInstance;
  o.brokerId = ci ? (ci._brokerId ?? '<<absent>>') : '<<no _chartApiInstance>>';
  if (o.brokerId !== 'paper') { o.aborted = 'gate failed — nothing was clicked'; return JSON.stringify(o); }

  const activeTab = () => {
    const t = Array.from(document.querySelectorAll(
      '[class*="tabsContainer"] [role="tab"], [class*="accountManager"] [role="tab"]'))
      .find(e => e.getAttribute('aria-selected') === 'true');
    return t ? (t.textContent || '').trim() : null;
  };
  o.activeTab = activeTab();

  const dialogEl = () => document.querySelector('[data-dialog-name="Download data"], [data-name="data-export-dialog"]');

  if (mode === 'options') {
    const combo = dialogEl() && dialogEl().querySelector('[role="combobox"]');
    o.comboFound = !!combo;
    o.comboValue = combo ? (combo.textContent || '').trim() : null;
    if (combo) { combo.click(); await new Promise(res => setTimeout(res, 600)); }
    const opts = [];
    document.querySelectorAll('[role="option"], [data-name="menu-inner"] [role="menuitem"], [class*="dropdown" i] [role="option"]')
      .forEach(el => opts.push({
        text: (el.textContent || '').trim().slice(0, 40),
        qa: el.getAttribute('data-qa-id'),
        value: el.getAttribute('data-value'),
        selected: el.getAttribute('aria-selected'),
      }));
    o.options = opts;
  }

  if (mode.startsWith('select:')) {
    const want = mode.slice('select:'.length);
    const opts = Array.from(document.querySelectorAll('[role="option"]'));
    const target = opts.find(el => (el.textContent || '').trim().toLowerCase() === want.toLowerCase());
    o.optionTexts = opts.map(el => (el.textContent || '').trim());
    o.selected = !!target;
    if (target) { target.click(); await new Promise(res => setTimeout(res, 500)); }
    const combo = dialogEl() && dialogEl().querySelector('[role="combobox"]');
    o.comboValueAfter = combo ? (combo.textContent || '').trim() : null;
  }

  if (mode === 'download' || mode === 'cancel') {
    const d = dialogEl();
    o.dialogPresent = !!d;
    if (d) {
      const btn = mode === 'download'
        ? d.querySelector('[data-qa-id="submit-button"], [data-name="submit-button"]')
        : Array.from(d.querySelectorAll('button')).find(b => (b.textContent || '').trim() === 'Cancel');
      o.pressed = !!btn;
      o.pressedAtMs = Date.now();
      if (btn) btn.click();
      await new Promise(res => setTimeout(res, 800));
      o.dialogStillOpen = !!dialogEl();
    }
  }

  if (mode === 'open') {
    const btn = document.querySelector('button[data-qa-id="download-data"]');
    o.buttonFound = !!btn;
    if (!btn) return JSON.stringify(o);
    const r = btn.getBoundingClientRect();
    o.buttonRect = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    o.buttonAria = btn.getAttribute('aria-label');
    btn.click();
    await new Promise(res => setTimeout(res, 1500));   // the dialog is lazily code-split
  }

  // --- describe every dialog-ish container now on screen --------------------
  const dialogs = [];
  document.querySelectorAll('[role="dialog"], [data-dialog-name], [class*="dialog" i][class*="wrapper" i], [data-name*="dialog" i]')
    .forEach(d => {
      if (!d.offsetParent && d.getClientRects().length === 0) return;
      const controls = [];
      d.querySelectorAll('button, input, select, [role="button"], [role="radio"], [role="checkbox"], [role="combobox"], [role="option"], label')
        .forEach(el => controls.push({
          tag: el.tagName.toLowerCase(),
          qa: el.getAttribute('data-qa-id'),
          name: el.getAttribute('data-name'),
          role: el.getAttribute('role'),
          type: el.getAttribute('type'),
          value: el.tagName === 'INPUT' ? el.value : undefined,
          checked: el.tagName === 'INPUT' ? el.checked : undefined,
          aria: el.getAttribute('aria-label'),
          text: (el.textContent || '').trim().slice(0, 50),
        }));
      dialogs.push({
        qa: d.getAttribute('data-qa-id'),
        dialogName: d.getAttribute('data-dialog-name'),
        name: d.getAttribute('data-name'),
        cls: String(d.className || '').slice(0, 120),
        text: (d.textContent || '').trim().slice(0, 600),
        controlCount: controls.length,
        controls: controls.slice(0, 40),
      });
    });
  o.dialogCount = dialogs.length;
  o.dialogs = dialogs;
  return JSON.stringify(o);
})()`;

(async () => {
  const targets = await CDP.List({ port: PORT });
  const page = targets.find(t => t.type === 'page' && /tradingview\.com\/chart/.test(t.url || ''));
  if (!page) { console.error('TradingView chart target not found on port ' + PORT); process.exit(1); }
  const c = await CDP({ port: PORT, target: page });
  try {
    await c.Runtime.enable();
    const r = await c.Runtime.evaluate({ expression: EXPR, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) { console.error('EXC', JSON.stringify(r.exceptionDetails.exception, null, 2)); process.exit(1); }
    console.log(JSON.stringify(JSON.parse(r.result.value), null, 2));
  } finally { await c.close(); }
})();
