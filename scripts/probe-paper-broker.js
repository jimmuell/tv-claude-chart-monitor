#!/usr/bin/env node
/**
 * TVCM-25 Route A, step 2 — enumerate the active broker adapter and the orders
 * service hanging off the trading controller. ENUMERATION ONLY: every member is
 * described by reading it, nothing is invoked. The next script calls a strict
 * allow-list of read methods; this one exists so that allow-list is chosen from
 * evidence rather than from guesswork.
 *
 * Re-reads the safety gate in the same expression and aborts unless it is "paper".
 */
const CDP = require('chrome-remote-interface');
const PORT = Number(process.env.CDP_PORT || 9222);

const EXPR = `(async () => {
  const o = { ts: new Date().toISOString() };
  const api = window.TradingViewApi;
  const ci = api && api._chartApiInstance;
  o.brokerId = ci ? (ci._brokerId ?? '<<absent>>') : '<<no _chartApiInstance>>';
  if (o.brokerId !== 'paper') { o.aborted = 'gate failed'; return o; }

  let trading = api._tradingService.trading();
  if (trading && typeof trading.then === 'function') trading = await trading;

  /** Own keys plus prototype method names, which is where a class puts its API. */
  const surfaceOf = (v) => {
    if (!v || typeof v !== 'object') return null;
    const proto = Object.getPrototypeOf(v);
    return {
      ctor: v.constructor && v.constructor.name,
      own: Object.keys(v).slice(0, 60),
      protoKeys: proto && proto !== Object.prototype
        ? Object.getOwnPropertyNames(proto).filter(k => k !== 'constructor').slice(0, 120) : [],
    };
  };

  // --- the active broker ----------------------------------------------------
  let broker = trading._activeBroker;
  if (broker && typeof broker.value === 'function') { o.activeBrokerIsWatchedValue = true; broker = broker.value(); }
  if (broker && typeof broker.then === 'function') broker = await broker;
  o.broker = surfaceOf(broker);
  o.brokerType = typeof broker;

  // Which of those look like read accessors for the things we want.
  if (o.broker) {
    const all = [...o.broker.own, ...o.broker.protoKeys];
    o.brokerReadCandidates = all.filter(k =>
      /^(orders|ordersHistory|positions|executions|individualPositions|trades|accountManagerInfo|accountsMetainfo|currentAccount|symbolInfo)$/i.test(k));
    o.brokerOrderish = all.filter(k => /order|execut|fill|trade|position|histor/i.test(k)).slice(0, 80);
  }

  // --- the orders service ---------------------------------------------------
  o.ordersService  = surfaceOf(trading._ordersService);
  o.positionService = surfaceOf(trading._positionService);

  // --- anything on the broker that is already a plain array ------------------
  o.brokerArrays = {};
  if (broker && typeof broker === 'object') {
    for (const k of Object.keys(broker)) {
      try {
        const v = broker[k];
        if (Array.isArray(v)) o.brokerArrays[k] = v.length;
        else if (v && typeof v === 'object' && v._value && Array.isArray(v._value)) o.brokerArrays[k + '._value'] = v._value.length;
      } catch (e) {}
    }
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
    console.log(JSON.stringify(r.result.value, null, 2));
  } finally { await c.close(); }
})();
