#!/usr/bin/env node
'use strict';

/**
 * The restart gate (TVCM-47 §6.5): may TVCM be restarted right now?
 *
 * EXITS NON-ZERO unless BOTH are true:
 *   1. TradingView's `_brokerId` is exactly `amp` — the live account, not Paper, not Bar
 *      Replay, not nothing.
 *   2. The account's total open quantity is exactly 0 — Jim is flat.
 *
 * Why it has to be a script with an exit code rather than a paragraph in a report: on
 * 2026-11-17 TVCM was relaunched with 5 open contracts because "flat" was checked by
 * reading a number and deciding it looked fine. A quit that depends on a process exiting
 * zero cannot be talked out of. Chain it:
 *
 *     node scripts/check-flat.js && <quit TVCM>
 *
 * Anything it cannot establish is a REFUSAL, never a pass: the port shut, no chart tab,
 * `positions()` with no answer, an unreadable payload. "I could not tell" and "you are
 * flat" must not share an exit code.
 *
 * READ-ONLY. It evaluates exactly the expression the app's own feed uses, which calls
 * only trading(), _activeBroker, orders(), ordersHistory(), allExecutions(), positions()
 * and currentAccount(). Nothing here can place, modify or cancel an order, and it never
 * clicks anything.
 *
 *   node scripts/check-flat.js          # exit 0 only when amp AND flat
 *   node scripts/check-flat.js --json   # the same, with the reading as JSON
 */

const path = require('path');

const liveFeed = require(path.join(__dirname, '..', 'src', 'shared', 'live-feed.js'));

const PORT = Number(process.env.CDP_PORT || 9222);
const JSON_OUT = process.argv.includes('--json');
const WANT_BROKER = 'amp';

/** Refuses with a reason and a non-zero exit. Every path out of here is a refusal. */
function refuse(reason, detail) {
  if (JSON_OUT) {
    console.log(JSON.stringify({ ok: false, reason, detail: detail || null }));
  } else {
    console.error(`REFUSED — ${reason}`);
    if (detail) console.error(`          ${detail}`);
    console.error('\nDo NOT restart TVCM.');
  }
  process.exit(1);
}

/** Reads once over CDP and returns the parsed payload. */
async function readOnce() {
  const CDP = require('chrome-remote-interface');
  const targets = await CDP.List({ port: PORT });
  const page = targets.find(t => t.type === 'page' && /tradingview\.com\/chart/.test(t.url || ''));
  if (!page) {
    throw new Error(`no TradingView chart tab on port ${PORT} — is TradingView running `
      + `with --remote-debugging-port=${PORT}?`);
  }
  const c = await CDP({ port: PORT, target: page });
  try {
    await c.Runtime.enable();
    const r = await c.Runtime.evaluate({
      expression: liveFeed.liveFeedExpression(), returnByValue: true, awaitPromise: true,
    });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    }
    return JSON.parse(r.result.value);
  } finally {
    await c.close();
  }
}

async function main() {
  let payload;
  try {
    payload = await readOnce();
  } catch (err) {
    refuse('TradingView could not be read', err.message);
  }
  if (!payload || typeof payload !== 'object') refuse('TradingView returned nothing readable');
  if (payload.error) refuse(`TradingView reported ${payload.error}`, payload.message);

  // 1. The broker, by exact match. A mismatch is a different account's money.
  const brokerId = payload.brokerId;
  if (brokerId !== WANT_BROKER) {
    const shown = brokerId === '' ? '(empty — no broker connected)'
      : brokerId == null ? '(none)' : String(brokerId);
    refuse(`_brokerId is ${shown}, not "${WANT_BROKER}"`,
      'TradingView must be connected to AMP Live before TVCM is restarted.');
  }

  // 2. The position, from the broker's own answer. No answer is a refusal, because
  //    Number(null) is 0 and would read as "flat" — the exact trap TVCM-36 found.
  if (payload.positionsAvailable === false || !Array.isArray(payload.positions)) {
    refuse('positions() gave no answer, so "flat" cannot be established',
      'A quantity nobody reported is not a quantity of zero.');
  }
  const qty = liveFeed.sumPositionQty(payload.positions);
  if (qty === null || !Number.isFinite(Number(qty))) {
    refuse('the open quantity could not be read');
  }
  if (Number(qty) !== 0) {
    const detail = payload.positions
      .filter(p => p && Number(p.qty) !== 0)
      .map(p => `${p.symbol} ${Number(p.qty) > 0 ? '+' : ''}${p.qty}`)
      .join(', ');
    refuse(`the account is NOT flat — open quantity ${Number(qty) > 0 ? '+' : ''}${qty}`,
      detail || 'close the position before restarting.');
  }

  if (JSON_OUT) {
    console.log(JSON.stringify({
      ok: true, brokerId, account: payload.account ?? null, openQty: 0,
    }));
  } else {
    console.log(`OK — _brokerId "${brokerId}", account ${payload.account ?? '?'}, open quantity 0.`);
    console.log('Safe to restart TVCM.');
  }
  process.exit(0);
}

main().catch((err) => { refuse('the gate itself failed', err && err.message); });
