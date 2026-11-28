const CDP = require('chrome-remote-interface');
const EXPR = `(() => {
  const o = {};
  const api = window.TradingViewApi;
  // the real chart api instance (ChartApiInstance global is gone in this build)
  try {
    const ci = api && api._chartApiInstance;
    o.chartApiInstanceType = typeof ci;
    o.brokerId = ci ? (ci._brokerId ?? '<<no _brokerId prop>>') : null;
    o.ciKeys = ci ? Object.keys(ci).filter(k=>/broker|account|trad/i.test(k)).slice(0,20) : [];
  } catch(e){ o.ciErr = String(e); }
  // trading service broker identity
  try {
    const ts = api && api._tradingService;
    o.tradingServiceType = typeof ts;
    if (ts && typeof ts === 'object') {
      o.tsKeys = Object.keys(ts).slice(0,40);
      for (const k of Object.keys(ts)) {
        try { const v = ts[k];
          if (v && typeof v === 'object' && ('id' in v || '_brokerId' in v)) {
            o['ts.'+k] = { id: v.id, _brokerId: v._brokerId };
          }
        } catch {}
      }
    }
  } catch(e){ o.tsErr = String(e); }
  // the visible "Download data" button — full context
  try {
    const btns = Array.from(document.querySelectorAll('[title="Download data"],[aria-label="Download data"]'));
    o.downloadButtons = btns.map(b => ({
      visible: !!b.offsetParent,
      rect: (r => ({x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height)}))(b.getBoundingClientRect()),
      cls: String(b.className||''),
      outer: b.outerHTML.slice(0, 400),
      ancestorNames: (() => { const a=[]; let n=b; for(let i=0;i<8&&n;i++){ a.push((n.getAttribute&&n.getAttribute('data-name'))||String(n.className||'').split(' ')[0]||n.tagName); n=n.parentElement; } return a; })(),
    }));
  } catch(e){ o.dlErr = String(e); }
  return o;
})()`;
(async () => {
  const ts = await CDP.List({ port: 9222 });
  const p = ts.find(t => t.type==='page' && /tradingview\.com\/chart/.test(t.url||''));
  const c = await CDP({ port: 9222, target: p });
  try { await c.Runtime.enable();
    const r = await c.Runtime.evaluate({ expression: EXPR, returnByValue: true });
    console.log(JSON.stringify(r.result.value, null, 2));
  } finally { await c.close(); }
})();
