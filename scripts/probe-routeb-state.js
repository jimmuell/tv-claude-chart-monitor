#!/usr/bin/env node
/** TVCM-12 Route B — READ-ONLY. Confirms the fresh Chrome profile is signed out. */
const CDP = require('chrome-remote-interface');
const PORT = Number(process.env.CDP_PORT || 9223);
const EXPR = `(() => {
  const o = { href: location.href.slice(0,80) };
  const txt = document.body.innerText || '';
  o.hasSignIn = /sign in/i.test(txt);
  o.hasGetStarted = /get started/i.test(txt);
  o.userMenu = !!document.querySelector('[data-name="header-user-menu-sign-in"], button[data-name="header-user-menu-toggle"]');
  o.signInBtn = (() => { const b = document.querySelector('[data-name="header-user-menu-sign-in"]');
    return b ? { dataName: b.getAttribute('data-name'), text: (b.textContent||'').trim().slice(0,30) } : null; })();
  o.brokerPanelPresent = !!document.querySelector('[class*="accountManager"]');
  return o;
})()`;
(async () => {
  const ts = await CDP.List({ port: PORT });
  const p = ts.find(t => t.type === 'page');
  const c = await CDP({ port: PORT, target: p });
  try { await c.Runtime.enable();
    const r = await c.Runtime.evaluate({ expression: EXPR, returnByValue: true });
    console.log(JSON.stringify(r.result.value, null, 2));
  } finally { await c.close(); }
})();
