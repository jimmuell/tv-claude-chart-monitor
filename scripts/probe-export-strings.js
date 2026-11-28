#!/usr/bin/env node
/**
 * TVCM-12 — READ-ONLY. Greps TradingView's already-loaded JS resources for the
 * export dialog's strings and qa-ids, so the selectors can be named without
 * opening any menu. No clicks.
 */
const CDP = require('chrome-remote-interface');
(async () => {
  const targets = await CDP.List({ port: 9222 });
  const page = targets.find(t => t.type === 'page' && /tradingview\.com\/chart/.test(t.url || ''));
  const c = await CDP({ port: 9222, target: page });
  try {
    await c.Page.enable();
    const tree = await c.Page.getResourceTree();
    const res = [];
    const walk = (n) => { (n.resources||[]).forEach(r => res.push({ url: r.url, type: r.type, frameId: n.frame.id })); (n.childFrames||[]).forEach(walk); };
    walk(tree.frameTree);
    const js = res.filter(r => r.type === 'Script' && /\.js(\?|$)/.test(r.url));
    console.log('script resources:', js.length);
    const needles = [/Export data/i, /Order history/i, /download-data/i, /export-data/i, /data-qa-id="export/i];
    let scanned = 0, found = [];
    for (const r of js) {
      let body;
      try { body = (await c.Page.getResourceContent({ frameId: r.frameId, url: r.url })).content; }
      catch { continue; }
      scanned++;
      for (const n of needles) {
        const m = body.match(new RegExp('.{0,90}' + n.source + '.{0,90}', n.flags.includes('i') ? 'gi' : 'g'));
        if (m) found.push({ url: r.url.split('/').pop().slice(0,50), needle: n.source, sample: m.slice(0,2) });
      }
      if (found.length > 25) break;
    }
    console.log('scanned:', scanned);
    console.log(JSON.stringify(found.slice(0, 25), null, 2));
  } finally { await c.close(); }
})();
