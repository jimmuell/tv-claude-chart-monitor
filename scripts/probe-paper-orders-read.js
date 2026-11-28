#!/usr/bin/env node
/**
 * TVCM-25 Route A, step 3 — actually read the paper account's orders.
 *
 * SAFETY: only the names in ALLOW are ever invoked. The broker adapter also exposes
 * placeOrder / modifyOrder / cancelOrder / cancelOrders / closePosition /
 * closeIndividualPosition / reversePosition / editPositionBrackets /
 * editIndividualPositionBrackets / previewOrder — none of those is in ALLOW and the
 * script has no code path that can reach them. The gate is re-read in the same
 * expression and the call is skipped unless _brokerId === 'paper'.
 *
 * Usage: node scripts/probe-paper-orders-read.js [label]
 */
const CDP = require('chrome-remote-interface');
const PORT = Number(process.env.CDP_PORT || 9222);
const LABEL = process.argv[2] || 'unlabelled';

const EXPR = `(async () => {
  // Read methods only. Nothing that creates, changes or cancels anything.
  const ALLOW = ['ordersHistory', 'orders', 'positions', 'individualPositions',
                 'allExecutions', 'accountManagerInfo', 'currentAccount'];

  const o = { ts: new Date().toISOString(), label: ${JSON.stringify(LABEL)}, results: {} };
  const api = window.TradingViewApi;
  const ci = api && api._chartApiInstance;
  o.brokerId = ci ? (ci._brokerId ?? '<<absent>>') : '<<no _chartApiInstance>>';
  if (o.brokerId !== 'paper') { o.aborted = 'gate failed — nothing was called'; return o; }

  // Which tab is showing, so tab-dependence can be judged from the same snapshot.
  try {
    const sel = document.querySelector('[class*="tabsContainer"] [role="tab"][aria-selected="true"], [class*="accountManager"] [role="tab"][aria-selected="true"]');
    o.activeTab = sel ? (sel.textContent || '').trim() : null;
  } catch (e) {}

  /**
   * One record reduced to its own scalar fields. The live objects carry back-references
   * to the broker, so returning them whole makes CDP give up with "Object reference
   * chain is too long" — and the fields that matter are all scalars anyway.
   */
  const flatten = (rec) => {
    if (rec === null || rec === undefined || typeof rec !== 'object') return rec;
    const out = {};
    for (const k of Object.keys(rec)) {
      const v = rec[k];
      const t = typeof v;
      if (v === null || t === 'string' || t === 'number' || t === 'boolean') out[k] = v;
      else if (Array.isArray(v)) out[k] = '[array:' + v.length + ']';
      else if (t === 'object') out[k] = '[object]';
      else if (t === 'function') out[k] = '[function]';
    }
    return out;
  };

  let trading = api._tradingService.trading();
  if (trading && typeof trading.then === 'function') trading = await trading;
  const broker = trading._activeBroker;
  if (!broker) { o.note = 'no _activeBroker'; return o; }

  for (const name of ALLOW) {
    const t0 = Date.now();
    try {
      if (typeof broker[name] !== 'function') { o.results[name] = { skipped: 'not a function' }; continue; }
      let v = broker[name]();
      if (v && typeof v.then === 'function') v = await v;
      o.results[name] = {
        ms: Date.now() - t0,
        type: Array.isArray(v) ? 'array' : typeof v,
        length: Array.isArray(v) ? v.length : undefined,
        value: Array.isArray(v) ? v.map(flatten) : flatten(v),
      };
    } catch (e) {
      o.results[name] = { ms: Date.now() - t0, error: String(e).slice(0, 200) };
    }
  }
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
