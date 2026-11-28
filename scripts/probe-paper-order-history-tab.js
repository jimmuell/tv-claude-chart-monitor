#!/usr/bin/env node
/**
 * TVCM-25 Task 1 — read the paper Order History tab as TradingView renders it, which is
 * the known answer every route is judged against.
 *
 * The ONLY click it makes is on a bottom-panel tab, named by argument. It never touches
 * the order ticket, and it re-reads the safety gate before clicking.
 *
 * Usage: node scripts/probe-paper-order-history-tab.js ["Order history"|"Positions"|read]
 *   read  — scrape whatever tab is already active, click nothing.
 */
const CDP = require('chrome-remote-interface');
const PORT = Number(process.env.CDP_PORT || 9222);
const WANT = process.argv[2] || 'Order history';

const EXPR = `(async () => {
  const want = ${JSON.stringify(WANT)};
  const o = { ts: new Date().toISOString(), want };
  const api = window.TradingViewApi;
  const ci = api && api._chartApiInstance;
  o.brokerId = ci ? (ci._brokerId ?? '<<absent>>') : '<<no _chartApiInstance>>';
  if (o.brokerId !== 'paper') { o.aborted = 'gate failed — nothing was clicked'; return JSON.stringify(o); }

  const tabEls = () => Array.from(document.querySelectorAll(
    '[class*="tabsContainer"] [role="tab"], [class*="accountManager"] [role="tab"]'));
  const activeTab = () => {
    const t = tabEls().find(e => e.getAttribute('aria-selected') === 'true');
    return t ? (t.textContent || '').trim() : null;
  };

  o.tabBefore = activeTab();

  if (want !== 'read' && o.tabBefore !== want) {
    const target = tabEls().find(e => (e.textContent || '').trim() === want);
    if (!target) { o.note = 'tab not found: ' + want; return JSON.stringify(o); }
    target.click();                       // a tab, nothing else
    o.clicked = want;
    await new Promise(r => setTimeout(r, 1200));
  }
  o.tabAfter = activeTab();

  // --- scrape the rendered table -------------------------------------------
  // The account manager draws rows as [role="row"] with [role="gridcell"] children.
  try {
    const panel = document.querySelector('[class*="accountManager"]') || document;
    o.headers = Array.from(panel.querySelectorAll('[role="columnheader"]'))
      .map(h => (h.textContent || '').trim()).filter(Boolean);

    const rows = [];
    panel.querySelectorAll('[role="row"]').forEach(r => {
      const cells = Array.from(r.querySelectorAll('[role="gridcell"]')).map(c => (c.textContent || '').trim());
      if (cells.length) rows.push(cells);
    });
    o.rowCount = rows.length;
    o.rows = rows.slice(0, 40);

    // Fallback for a build that does not use ARIA grid roles.
    if (rows.length === 0) {
      const alt = [];
      panel.querySelectorAll('tr').forEach(r => {
        const cells = Array.from(r.querySelectorAll('td')).map(c => (c.textContent || '').trim());
        if (cells.length) alt.push(cells);
      });
      o.altRowCount = alt.length;
      o.altRows = alt.slice(0, 40);
      o.panelText = (panel.textContent || '').trim().slice(0, 1500);
    }
  } catch (e) { o.scrapeErr = String(e); }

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
