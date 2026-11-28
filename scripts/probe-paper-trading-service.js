#!/usr/bin/env node
/**
 * TVCM-25 Route A — what does TradingViewApi._tradingService give us?
 *
 * Re-checks the safety gate itself before touching anything: if _brokerId is not
 * exactly "paper" it prints the value and exits non-zero without calling a thing.
 *
 * Calling trading() may instantiate the trading controller, which is a side effect.
 * That is allowed on paper only, which is why the gate is re-read in the same
 * expression that does the call rather than in a separate round trip.
 *
 * Usage: node scripts/probe-paper-trading-service.js [label]
 *   label is written into the output so two runs (Positions active vs Order history
 *   active) can be told apart in the report.
 */
const CDP = require('chrome-remote-interface');
const PORT = Number(process.env.CDP_PORT || 9222);
const LABEL = process.argv[2] || 'unlabelled';

const EXPR = `(async () => {
  const o = { ts: new Date().toISOString(), label: ${JSON.stringify(LABEL)} };
  const api = window.TradingViewApi;

  // --- gate, re-read at the instant of the call ----------------------------
  const ci = api && api._chartApiInstance;
  o.brokerId = ci ? (ci._brokerId ?? '<<absent>>') : '<<no _chartApiInstance>>';
  if (o.brokerId !== 'paper') { o.aborted = 'gate failed — nothing was called'; return o; }

  // --- which bottom tab is active, so tab-dependence can be judged ---------
  try {
    const tabs = [];
    document.querySelectorAll('[class*="tabsContainer"] [role="tab"], [class*="accountManager"] [role="tab"]')
      .forEach(el => tabs.push({ text: (el.textContent||'').trim().slice(0,30),
                                 selected: el.getAttribute('aria-selected') === 'true' }));
    o.activeTab = (tabs.find(t => t.selected) || {}).text || null;
    o.tabs = tabs.map(t => t.text);
  } catch (e) { o.tabErr = String(e); }

  /** Describes a value without serialising something enormous or circular. */
  const describe = (v, depth) => {
    if (v === null || v === undefined) return String(v);
    const t = typeof v;
    if (t !== 'object' && t !== 'function') return t + ':' + String(v).slice(0, 60);
    if (t === 'function') return 'function(' + v.length + ')';
    if (Array.isArray(v)) return 'array[' + v.length + ']';
    if (depth <= 0) return 'object';
    const own = Object.keys(v).slice(0, 40);
    const proto = Object.getPrototypeOf(v);
    const protoKeys = proto && proto !== Object.prototype
      ? Object.getOwnPropertyNames(proto).filter(k => k !== 'constructor').slice(0, 60) : [];
    return { ctor: v.constructor && v.constructor.name, own, protoKeys };
  };

  const ts = api && api._tradingService;
  o.tradingServiceKeys = ts ? Object.keys(ts) : null;
  if (!ts || typeof ts.trading !== 'function') { o.note = 'no _tradingService.trading'; return o; }

  // --- the call -------------------------------------------------------------
  let trading;
  try {
    const t0 = Date.now();
    trading = ts.trading();
    if (trading && typeof trading.then === 'function') { o.tradingReturnedPromise = true; trading = await trading; }
    o.tradingCallMs = Date.now() - t0;
  } catch (e) { o.tradingCallErr = String(e); }

  // waitTrading(), in case trading() is the synchronous accessor and this is the awaitable one
  if (!trading && typeof ts.waitTrading === 'function') {
    try { o.usedWaitTrading = true; trading = await ts.waitTrading(); } catch (e) { o.waitTradingErr = String(e); }
  }

  o.trading = describe(trading, 1);
  if (!trading || typeof trading !== 'object') return o;

  // --- hunt for order / execution / position collections -------------------
  const names = new Set([
    ...Object.keys(trading),
    ...(Object.getPrototypeOf(trading) ? Object.getOwnPropertyNames(Object.getPrototypeOf(trading)) : []),
  ]);
  o.interesting = Array.from(names).filter(k =>
    /order|execut|fill|trade|position|histor|account/i.test(k)).slice(0, 60);

  // Describe each interesting member WITHOUT calling it (a getter is read, a method is not run).
  o.members = {};
  for (const k of o.interesting) {
    try { o.members[k] = describe(trading[k], 1); } catch (e) { o.members[k] = 'threw: ' + String(e).slice(0, 80); }
  }

  // --- one level deeper on anything that smells like a host of collections --
  o.deep = {};
  for (const k of o.interesting) {
    try {
      const v = trading[k];
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const sub = Object.keys(v).slice(0, 30);
        if (sub.length) o.deep[k] = sub;
      }
    } catch (e) {}
  }
  return o;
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
    const v = r.result.value;
    console.log(JSON.stringify(v, null, 2));
    if (v && v.brokerId !== 'paper') process.exit(2);
  } finally { await c.close(); }
})();
