#!/usr/bin/env node
/**
 * TVCM-12 — READ-ONLY. Inspects the TradingView page for (a) broker identity
 * evidence, (b) any programmatic export API, (c) account-manager toolbar DOM.
 * No clicks, no order actions, no writes.
 */
const CDP = require('chrome-remote-interface');
const PORT = Number(process.env.CDP_PORT || 9222);

const EXPR = `(() => {
  const o = {};
  const api = window.TradingViewApi;

  // (a) broker identity evidence
  o.brokerEvidence = {};
  try {
    o.brokerEvidence.apiKeys = Object.keys(api || {}).slice(0, 80);
    o.brokerEvidence.chartApiInstance = typeof window.ChartApiInstance;
  } catch (e) { o.brokerEvidence.err = String(e); }
  try {
    // the bottom panel's broker switcher label (what the user sees)
    const labels = [];
    document.querySelectorAll('[class*="brokerSelect"],[class*="broker-select"],[class*="title"],button').forEach(el => {
      const t = (el.textContent||'').trim();
      if (/amp|paper|live|demo/i.test(t) && t.length < 40) labels.push(t);
    });
    o.brokerEvidence.labels = Array.from(new Set(labels)).slice(0, 15);
  } catch (e) {}

  // (b) programmatic export surface
  try {
    const names = Object.keys(api || {});
    o.exportApi = names.filter(n => /export|download|csv|report|history/i.test(n));
    const chart = api && api.activeChart ? api.activeChart() : null;
    o.chartMethods = chart ? Object.getOwnPropertyNames(Object.getPrototypeOf(chart))
      .filter(n => /export|data|csv/i.test(n)).slice(0,30) : null;
  } catch (e) { o.exportApiErr = String(e); }

  // (c) account manager DOM: toolbar buttons / icons next to the tabs
  try {
    const am = document.querySelector('.js-account-manager-header, [class*="accountManager"]');
    const btns = [];
    const scope = am ? am.closest('[class*="bottom"], [class*="widgetbar"], body') || document : document;
    scope.querySelectorAll('button,[role="button"],[data-name]').forEach(el => {
      const dn = el.getAttribute('data-name');
      const title = el.getAttribute('title') || el.getAttribute('aria-label') || '';
      if (dn || title) {
        if (/export|download|menu|more|setting|csv/i.test((dn||'') + ' ' + title)) {
          btns.push({ dataName: dn, title: title.slice(0,50),
            cls: String(el.className||'').slice(0,70),
            visible: !!(el.offsetParent) });
        }
      }
    });
    o.amButtons = btns.slice(0, 40);
  } catch (e) { o.amErr = String(e); }

  // (d) all data-name attributes currently in the DOM (stability survey)
  try {
    const all = new Set();
    document.querySelectorAll('[data-name]').forEach(el => all.add(el.getAttribute('data-name')));
    o.dataNameCount = all.size;
    o.dataNamesAll = Array.from(all).sort().slice(0, 150);
  } catch (e) {}

  return o;
})()`;

(async () => {
  const targets = await CDP.List({ port: PORT });
  const page = targets.find(t => t.type === 'page' && /tradingview\.com\/chart/i.test(t.url || ''));
  if (!page) { console.error('TradingView chart target not found'); process.exit(1); }
  const client = await CDP({ port: PORT, target: page });
  try {
    await client.Runtime.enable();
    const r = await client.Runtime.evaluate({ expression: EXPR, returnByValue: true });
    if (r.exceptionDetails) { console.error(JSON.stringify(r.exceptionDetails, null, 2)); process.exit(1); }
    console.log(JSON.stringify(r.result.value, null, 2));
  } finally { await client.close(); }
})();
