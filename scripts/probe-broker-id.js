#!/usr/bin/env node
/**
 * TVCM-12 safety gate — READ-ONLY. Hunts for the active broker identity across
 * every CDP target and every frame. No clicks, no writes.
 */
const CDP = require('chrome-remote-interface');
const PORT = Number(process.env.CDP_PORT || 9222);

const EXPR = `(() => {
  const o = { href: location.href.slice(0,120) };
  const g = window;
  o.chartApi = !!g.ChartApiInstance;
  o.brokerIdDirect = g.ChartApiInstance ? (g.ChartApiInstance._brokerId ?? null) : null;
  // scan globals for anything broker-shaped
  const hits = [];
  try {
    for (const k of Object.keys(g)) {
      if (!/broker|trading|chartapi|tvwidget/i.test(k)) continue;
      let v; try { v = g[k]; } catch { continue; }
      if (v && (typeof v === 'object' || typeof v === 'function')) {
        let inner = [];
        try { inner = Object.keys(v).filter(x => /broker/i.test(x)).slice(0,8); } catch {}
        hits.push({ key: k, type: typeof v, brokerKeys: inner,
          brokerId: (v && v._brokerId) || null });
      }
    }
  } catch {}
  o.globalHits = hits.slice(0, 20);
  // broker chip text in the DOM (bottom panel / Trade button)
  try {
    const chips = [];
    document.querySelectorAll('[class*="broker"],[data-name*="broker"],[class*="accountManager"],[class*="account-manager"]').forEach(el => {
      const t = (el.textContent||'').trim();
      if (t && t.length < 80) chips.push({ cls: String(el.className||'').slice(0,80), text: t.slice(0,80) });
    });
    o.brokerChips = chips.slice(0, 12);
  } catch {}
  return o;
})()`;

(async () => {
  const targets = await CDP.List({ port: PORT });
  console.log('TARGETS:', targets.length);
  for (const t of targets) {
    if (t.type !== 'page' && t.type !== 'iframe' && t.type !== 'webview') continue;
    let client;
    try {
      client = await CDP({ port: PORT, target: t });
      const { Runtime, Page } = client;
      await Runtime.enable();
      await Page.enable().catch(() => {});
      // enumerate execution contexts via frame tree
      const tree = await Page.getFrameTree().catch(() => null);
      const frames = [];
      const walk = (n) => { frames.push(n.frame); (n.childFrames||[]).forEach(walk); };
      if (tree) walk(tree.frameTree);
      console.log('\n=== target', t.type, (t.url||'').slice(0,90), '| frames:', frames.length);
      for (const f of frames) {
        let ctxId;
        try {
          const w = await Page.createIsolatedWorld({ frameId: f.id, worldName: 'tvcm12', grantUniveralAccess: false });
          ctxId = w.executionContextId;
        } catch { continue; }
        // isolated world can't see page globals; evaluate in main world instead
      }
      const r = await Runtime.evaluate({ expression: EXPR, returnByValue: true });
      console.log(JSON.stringify(r.result.value, null, 2));
      console.log('  frameUrls:', frames.map(f => (f.url||'').slice(0,70)));
    } catch (e) {
      console.log('  err:', e.message);
    } finally { if (client) await client.close(); }
  }
})();
