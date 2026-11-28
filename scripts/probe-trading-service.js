#!/usr/bin/env node
/**
 * TVCM-12 — READ-ONLY. Inspects TradingViewApi._tradingService for a data-model
 * route to order history / commissions that does not need the export dialog.
 * Enumerates names only. No clicks, no order actions, no calls that mutate.
 */
const CDP = require('chrome-remote-interface');
const EXPR = `(async () => {
  const o = {};
  const api = window.TradingViewApi;
  const ts = api && api._tradingService;
  if (!ts) return { none: true };
  o.tsOwn = Object.keys(ts);
  try { o.tsProto = Object.getOwnPropertyNames(Object.getPrototypeOf(ts)).slice(0,40); } catch {}
  // ts.trading is likely a watched value / promise holder — inspect shape only
  try {
    const t = ts.trading;
    o.tradingType = typeof t;
    if (t && typeof t === 'object') {
      o.tradingOwn = Object.keys(t).slice(0, 40);
      o.tradingProto = Object.getOwnPropertyNames(Object.getPrototypeOf(t)).slice(0, 60);
      // common watched-value accessor
      if (typeof t.value === 'function') {
        const v = t.value();
        o.tradingValueType = typeof v;
        if (v && typeof v === 'object') {
          o.tradingValueOwn = Object.keys(v).slice(0,40);
          o.tradingValueProto = Object.getOwnPropertyNames(Object.getPrototypeOf(v)).slice(0,60);
        }
      }
    }
  } catch (e) { o.tradingErr = String(e); }
  return o;
})()`;
(async () => {
  const targets = await CDP.List({ port: 9222 });
  const p = targets.find(t => t.type === 'page' && /tradingview\.com\/chart/.test(t.url || ''));
  const c = await CDP({ port: 9222, target: p });
  try {
    await c.Runtime.enable();
    const r = await c.Runtime.evaluate({ expression: EXPR, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) return console.log('EXC', JSON.stringify(r.exceptionDetails.exception));
    console.log(JSON.stringify(r.result.value, null, 2));
  } finally { await c.close(); }
})();
