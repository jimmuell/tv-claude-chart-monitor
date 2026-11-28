#!/usr/bin/env node
/**
 * TVCM-12-EXPORT-PROBE — READ-ONLY probe.
 * Reads broker identity and looks for the "Export data..." menu/dialog in the DOM.
 * Performs NO clicks, NO order actions. Safe to run while the market is closed.
 */
const CDP = require('chrome-remote-interface');
const PORT = Number(process.env.CDP_PORT || 9222);

const EXPR = `(() => {
  const out = { ts: new Date().toISOString() };

  // --- broker identity -------------------------------------------------
  try {
    const api = window.ChartApiInstance;
    out.hasChartApiInstance = !!api;
    out.brokerId = api ? (api._brokerId ?? null) : null;
    out.brokerKeys = api ? Object.keys(api).filter(k => /broker/i.test(k)) : [];
  } catch (e) { out.brokerErr = String(e); }

  // --- broker panel / bottom tab labels --------------------------------
  try {
    const tabs = Array.from(document.querySelectorAll('[data-name="bottom-widgetbar-tab"], [class*="tabs"] [role="tab"], [data-role="tab"]'))
      .map(el => ({
        text: (el.textContent || '').trim().slice(0, 40),
        dataName: el.getAttribute('data-name'),
        active: el.getAttribute('aria-selected') === 'true' || /active|selected/i.test(el.className),
      }))
      .filter(t => t.text);
    out.bottomTabs = tabs.slice(0, 25);
  } catch (e) { out.tabsErr = String(e); }

  // --- anything that looks like the Export data menu item --------------
  try {
    const hits = [];
    document.querySelectorAll('[data-name], [role="menuitem"], button, a, span').forEach(el => {
      const t = (el.textContent || '').trim();
      if (t && t.length < 60 && /export/i.test(t)) {
        hits.push({
          tag: el.tagName,
          text: t.slice(0, 60),
          dataName: el.getAttribute('data-name'),
          id: el.id || null,
          cls: (el.className && el.className.baseVal !== undefined ? el.className.baseVal : String(el.className || '')).slice(0, 120),
          role: el.getAttribute('role'),
          visible: !!(el.offsetParent || el.getClientRects().length),
        });
      }
    });
    out.exportHits = hits.slice(0, 40);
  } catch (e) { out.exportErr = String(e); }

  // --- the top-level TradingView menu button (the "TV" hamburger) -------
  try {
    const btns = Array.from(document.querySelectorAll('[data-name]'))
      .map(el => el.getAttribute('data-name'))
      .filter(Boolean);
    out.dataNamesSample = Array.from(new Set(btns)).filter(n => /menu|export|save|header/i.test(n)).slice(0, 60);
  } catch (e) { out.dnErr = String(e); }

  return out;
})()`;

(async () => {
  let client;
  try {
    const targets = await CDP.List({ port: PORT });
    const page = targets.find(t => t.type === 'page' && /tradingview/i.test(t.url || ''))
      || targets.find(t => t.type === 'page');
    if (!page) { console.error('No CDP page target on port ' + PORT); process.exit(1); }
    console.log('TARGET:', page.url.slice(0, 120));
    client = await CDP({ port: PORT, target: page });
    const { Runtime } = client;
    await Runtime.enable();
    const r = await Runtime.evaluate({ expression: EXPR, returnByValue: true, awaitPromise: false });
    if (r.exceptionDetails) { console.error('EXC:', JSON.stringify(r.exceptionDetails.exception, null, 2)); process.exit(1); }
    console.log(JSON.stringify(r.result.value, null, 2));
  } catch (e) {
    console.error('ERR:', e.message);
    process.exit(1);
  } finally { if (client) await client.close(); }
})();
