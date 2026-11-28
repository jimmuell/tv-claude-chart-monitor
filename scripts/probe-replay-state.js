#!/usr/bin/env node
/**
 * TVCM-23 — READ-ONLY. The safety gate returned "replaybroker" instead of "paper",
 * so this gathers evidence for the report and does nothing else: no clicks, no
 * method calls that could instantiate a controller, no DOM mutation.
 */
const CDP = require('chrome-remote-interface');
const PORT = Number(process.env.CDP_PORT || 9222);

const EXPR = `(() => {
  const o = { ts: new Date().toISOString() };
  const api = window.TradingViewApi;

  // --- the gate value, read again at this instant ---------------------------
  try {
    const ci = api && api._chartApiInstance;
    o.brokerId = ci ? (ci._brokerId ?? '<<absent>>') : '<<no _chartApiInstance>>';
  } catch (e) { o.brokerIdErr = String(e); }

  // --- replay vs live feed, from the API surface (reads only) ---------------
  try {
    o.hasReplayApi = !!(api && api._replayApi);
    o.apiReplayKeys = api ? Object.keys(api).filter(k => /replay/i.test(k)) : [];
  } catch (e) {}

  // --- replay UI present? (DOM read) ----------------------------------------
  try {
    const replayBits = [];
    document.querySelectorAll('[data-name*="replay" i], [class*="replay" i], [data-qa-id*="replay" i]').forEach(el => {
      const t = (el.textContent || '').trim().slice(0, 40);
      replayBits.push({
        dataName: el.getAttribute('data-name'),
        qa: el.getAttribute('data-qa-id'),
        cls: String(el.className || '').slice(0, 60),
        text: t,
        visible: !!(el.offsetParent),
      });
    });
    o.replayElements = replayBits.slice(0, 12);
    o.replayElementCount = replayBits.length;
  } catch (e) { o.replayDomErr = String(e); }

  // --- which bottom-panel tab is active right now (so it can be left alone) --
  try {
    const tabs = [];
    document.querySelectorAll('[class*="tabsContainer"] [role="tab"], [class*="accountManager"] [role="tab"]').forEach(el => {
      tabs.push({ text: (el.textContent || '').trim().slice(0, 30),
                  selected: el.getAttribute('aria-selected') === 'true' });
    });
    if (tabs.length === 0) {
      document.querySelectorAll('[class*="accountManager"] button, [class*="tabsContainer"] button').forEach(el => {
        const t = (el.textContent || '').trim();
        if (t && t.length < 30) tabs.push({ text: t, selected: /active|selected/i.test(el.className) });
      });
    }
    o.bottomTabs = tabs.slice(0, 12);
  } catch (e) { o.tabsErr = String(e); }

  // --- the broker label the user sees ---------------------------------------
  try {
    const labels = new Set();
    document.querySelectorAll('[class*="broker"], [class*="accountManager"] button, [class*="title"]').forEach(el => {
      const t = (el.textContent || '').trim();
      if (t && t.length < 40 && /paper|amp|replay|live|demo/i.test(t)) labels.add(t);
    });
    o.brokerLabels = Array.from(labels).slice(0, 10);
  } catch (e) {}

  // --- is the export button even present right now? -------------------------
  try {
    const btns = Array.from(document.querySelectorAll('[data-qa-id="download-data"]'));
    o.downloadButtonCount = btns.length;
    o.downloadButtonVisible = btns.map(b => !!b.offsetParent);
  } catch (e) {}

  return o;
})()`;

(async () => {
  const targets = await CDP.List({ port: PORT });
  const page = targets.find(t => t.type === 'page' && /tradingview\.com\/chart/.test(t.url || ''));
  if (!page) { console.error('TradingView chart target not found on port ' + PORT); process.exit(1); }
  const c = await CDP({ port: PORT, target: page });
  try {
    await c.Runtime.enable();
    const r = await c.Runtime.evaluate({ expression: EXPR, returnByValue: true });
    if (r.exceptionDetails) { console.error('EXC', JSON.stringify(r.exceptionDetails.exception)); process.exit(1); }
    console.log(JSON.stringify(r.result.value, null, 2));
  } finally { await c.close(); }
})();
