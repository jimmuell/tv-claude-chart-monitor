#!/usr/bin/env node
'use strict';

/**
 * Seeds the daily ledger with the days TVCM already priced and then threw away.
 *
 * TVCM-48 read 2026-11-20, 11-23 and 11-24 out of the live feed and matched all three to
 * AMP's own realized gross TO THE CENT, then watched `pnl-merge.js` discard every one of
 * them because past days were hard-wired to a CSV that ends 11-13. TVCM-49 built the
 * ledger that keeps them. This script puts the days that already happened into it, once,
 * so Jim does not have to wait a week for the ledger to fill itself.
 *
 * Two sources, in order of preference:
 *
 *   LIVE — if TradingView is on the CDP port and on AMP Live, the feed is read read-only
 *          and priced through the app's own modules. Nothing is clicked and no order is
 *          touched; this is the same read `scripts/check-live-feed.js` performs.
 *
 *   TVCM-48 — if it is not (a weekend, TradingView shut, the broker on Paper), the three
 *          days' figures are taken from `reports/TVCM-48-RECONCILE-report.md`, where each
 *          gross is AMP-statement-proven or implied exactly by AMP's own cash movement.
 *          Every such record is stamped `source: 'tvcm-48-report'` so it can never be
 *          mistaken for a live reading.
 *
 * AMP's own net for 11-17 to 11-24 comes from the opening-balance store, except for the
 * 11-22/11-23 pair: opening(2026-11-23) was never recorded (TVCM-48 §5.2, the hole
 * TVCM-49 fixed in the roll guard), so AMP's figure for it is taken from the 23-NOV-26
 * statement's own ACCOUNT CASH BALANCE of 8,737.17. The opening-balance store is NOT
 * written to — this script only reads it.
 *
 *   node scripts/backfill-ledger.js            # write it
 *   node scripts/backfill-ledger.js --dry-run  # print the table and change nothing
 */

const fs   = require('fs');
const path = require('path');
const os   = require('os');

const root = path.join(__dirname, '..');
const ledger = require(path.join(root, 'src/shared/daily-ledger.js'));
const orderHistory = require(path.join(root, 'src/shared/order-history.js'));
const liveFeed = require(path.join(root, 'src/shared/live-feed.js'));

const USER_DATA = path.join(os.homedir(), 'Library/Application Support/trading-analyzer');
const MODE = 'live';
const DRY = process.argv.includes('--dry-run');

/**
 * The days TVCM-48 priced and verified, with the evidence for each. `source` is on every
 * record so nothing here can read as a live reading of the feed.
 *
 * Each `grossPnl` is AMP's own figure: 11-23's is printed on the statement, 11-20's and
 * 11-24's are AMP's cash movement plus the fees the 0.59 + liquidation model computes,
 * and all three matched the feed exactly on 2026-11-25.
 */
const TVCM48_DAYS = [
  {
    sessionDate: '2026-11-20', grossPnl: 1470.00, contractSides: 687,
    liquidatedContracts: 2, openPositionAtEnd: -3, tradeCount: 0,
    evidence: 'AMP cash +1,059.67 + 687x0.59 + 2x2.50 = gross 1,470.00; '
            + 'liquidation is the 15:55:02 Buy 2 @ 6,971.50 (order 357767340)',
  },
  {
    sessionDate: '2026-11-23', grossPnl: -6085.00, contractSides: 91,
    liquidatedContracts: 1, openPositionAtEnd: 0, tradeCount: 0,
    evidence: 'AMP statement 23-NOV-26: realized -6,085.00, fees 56.19 '
            + '(53.69 variable + 2.50 liquidation), cash 8,737.17 -> 2,595.98',
  },
  {
    sessionDate: '2026-11-24', grossPnl: 281.25, contractSides: 342,
    liquidatedContracts: 0, openPositionAtEnd: 0, tradeCount: 0,
    evidence: 'AMP cash +79.47 + 342x0.59 = gross 281.25, exactly',
  },
];

/** The days nothing can price, with why — recorded so an absent day is never mistaken for an unchecked one. */
const UNPRICEABLE = [
  { sessionDate: '2026-11-17', reason: 'out of TradingView’s 500-row window and past the newest export (ends 2026-11-13)' },
  { sessionDate: '2026-11-18', reason: 'out of TradingView’s 500-row window and past the newest export (ends 2026-11-13)' },
  { sessionDate: '2026-11-19', reason: ledger.OUT_OF_WINDOW_REASON },
  { sessionDate: '2026-11-25', reason: 'no end-of-session reading was ever saved; the feed’s last look was 10:01 CT' },
  { sessionDate: '2026-11-26', reason: 'no end-of-session reading was ever saved' },
  { sessionDate: '2026-11-27', reason: 'no end-of-session reading was ever saved' },
];

/** The weekend session, which is an answer rather than a gap. */
const NO_TRADING = ['2026-11-22'];

/**
 * opening(2026-11-23), which the store does not have. 8,737.17 is not an estimate: it is
 * the store's own 11-22 value AND the 23-NOV statement's ACCOUNT CASH BALANCE, and cash
 * cannot move over a weekend that did not trade.
 */
const STATEMENT_OPENINGS = { '2026-11-23': 8737.17 };

/** Reads a JSON file, or returns the fallback when it is absent or unreadable. */
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

/** The fee rate and liquidation rate the app is configured with right now. */
function rates() {
  const s = readJson(path.join(USER_DATA, 'settings.json'), {});
  return {
    perContractSideFee: s.feePerContractSide == null
      ? orderHistory.DEFAULT_PER_CONTRACT_SIDE_FEE : Number(s.feePerContractSide),
    liquidationPerContract: s.feeLiquidationPerContract == null
      ? orderHistory.DEFAULT_LIQUIDATION_PER_CONTRACT : Number(s.feeLiquidationPerContract),
  };
}

/** Every known opening balance, the store's plus the statement's, for the AMP-net formula. */
function openings() {
  const store = readJson(path.join(USER_DATA, 'opening-balance-live.json'), {});
  const out = { ...STATEMENT_OPENINGS };
  for (const rec of Object.values(store)) {
    if (rec && rec.known && Number.isFinite(Number(rec.balance))) out[rec.sessionDate] = Number(rec.balance);
  }
  return out;
}

/** Turns one TVCM-48 day into the session shape the ledger records, fees recomputed. */
function sessionFrom(day, rate) {
  const variableFees = Math.round(day.contractSides * rate.perContractSideFee * 100) / 100;
  const liquidationFee = Math.round(day.liquidatedContracts * rate.liquidationPerContract * 100) / 100;
  const fees = Math.round((variableFees + liquidationFee) * 100) / 100;
  return {
    sessionDate: day.sessionDate,
    grossPnl: day.grossPnl,
    fees,
    netPnl: Math.round((day.grossPnl - fees) * 100) / 100,
    contractSides: day.contractSides,
    liquidatedContracts: day.liquidatedContracts,
    liquidationFee,
    openPositionAtEnd: day.openPositionAtEnd,
    tradeCount: day.tradeCount,
  };
}

/**
 * Prices the completed past days from TradingView itself, read-only, through exactly the
 * expression the app's own feed uses — the same read `scripts/check-live-feed.js`
 * performs, which calls only trading(), _activeBroker, orders(), ordersHistory(),
 * allExecutions(), positions() and currentAccount().
 *
 * Returns null the moment anything is not as it must be: the port shut, no chart tab, the
 * broker not AMP Live, the shape unrecognised, or the history unanchorable. A half-read
 * feed written into a permanent ledger is precisely the fault this prompt exists to stop,
 * so there is no partial success here.
 */
async function fromLiveFeed(rate) {
  let CDP;
  try { CDP = require('chrome-remote-interface'); } catch { return null; }
  const port = Number(process.env.CDP_PORT || 9222);

  let payload;
  try {
    const targets = await CDP.List({ port });
    const page = targets.find(t => t.type === 'page' && /tradingview\.com\/chart/.test(t.url || ''));
    if (!page) { console.log(`[live] no TradingView chart tab on port ${port}`); return null; }
    const c = await CDP({ port, target: page });
    try {
      await c.Runtime.enable();
      const r = await c.Runtime.evaluate({
        expression: liveFeed.liveFeedExpression(), returnByValue: true, awaitPromise: true,
      });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
      payload = JSON.parse(r.result.value);
    } finally { await c.close(); }
  } catch (err) {
    console.log(`[live] TradingView could not be read — ${err.message}`);
    return null;
  }

  if (payload.error) { console.log(`[live] ${payload.error}: ${payload.message || ''}`); return null; }
  const gate = liveFeed.brokerAvailability(payload.brokerId, false);
  if (!gate.available) { console.log(`[live] ${gate.reason}`); return null; }

  const feed = liveFeed.analyseFeed(payload, { ...rate, source: 'backfill' });
  const today = require(path.join(root, 'src/shared/session-clock.js')).currentSessionDate(new Date());
  const anchored = liveFeed.anchorFills(feed.fills, liveFeed.sumPositionQty(payload.positions), {
    historyTruncated: payload.historyTruncated === true, currentSession: today,
  });
  if (!anchored.anchored) { console.log(`[live] ${anchored.reason}`); return null; }

  const priced = orderHistory.analyseFills(anchored.fills, rate);
  // Only COMPLETED sessions the window covered from their first row. Today is still
  // moving and the window's edge was never fully visible.
  const covered = anchored.coveredSessions || [];
  const days = priced.sessions
    .filter(s => s.sessionDate < today && covered.includes(s.sessionDate))
    .map(s => ({ ...s, evidence: `live feed, anchored at ${anchored.anchorTime}` }));
  console.log(`[live] anchored at ${anchored.anchorTime}; priced ${days.map(d => d.sessionDate).join(', ') || '(none)'}`);
  if (anchored.outOfWindowSessions && anchored.outOfWindowSessions.length) {
    console.log(`[live] left unpriced: ${anchored.outOfWindowSessions.join(', ')} — ${ledger.OUT_OF_WINDOW_REASON}`);
  }
  return days.length > 0 ? days : null;
}

/** Prints one row of the back-fill table. */
function printRow(cols) {
  const w = [12, 14, 14, 13, 10, 28];
  console.log(cols.map((c, i) => String(c).padEnd(w[i])).join(''));
}

async function main() {
  const rate = rates();
  const open = openings();
  const store = readJson(path.join(USER_DATA, `daily-ledger-${MODE}.json`), {});
  const live = await fromLiveFeed(rate);
  const source = live ? 'live-feed' : 'tvcm-48-report';

  const entries = {};
  for (const day of (live || TVCM48_DAYS)) {
    const session = live ? day : sessionFrom(day, rate);
    const entry = ledger.entryFor({ session, pricedFromFirstRow: true, savedAt: Date.now(), source });
    entry.evidence = day.evidence || null;
    entries[entry.sessionDate] = entry;
  }
  for (const d of NO_TRADING) {
    entries[d] = ledger.entryFor({ sessionDate: d, session: null, pricedFromFirstRow: true,
                                   savedAt: Date.now(), source });
  }
  for (const u of UNPRICEABLE) {
    if (entries[u.sessionDate]) continue;
    entries[u.sessionDate] = ledger.entryFor({
      sessionDate: u.sessionDate, session: { contractSides: 1 },
      pricedFromFirstRow: false, reason: u.reason, savedAt: Date.now(), source });
  }

  // AMP's own net for every one of them, and the verdict.
  const merged = { ...store };
  for (const [date, entry] of Object.entries(entries)) {
    merged[date] = ledger.reconcile(entry, ledger.ampNetFor(open, date));
    merged[date].evidence = entry.evidence || null;
  }

  console.log(`\nDaily-ledger back-fill — figures from: ${source}`);
  console.log(`Fee model: $${rate.perContractSideFee}/side + $${rate.liquidationPerContract}/contract liquidated\n`);
  printRow(['Session', 'TVCM net', 'AMP net', 'Difference', 'Sides', 'Status']);
  printRow(['-'.repeat(11), '-'.repeat(13), '-'.repeat(13), '-'.repeat(12), '-'.repeat(9), '-'.repeat(27)]);
  for (const date of Object.keys(merged).sort()) {
    const e = merged[date];
    const n = (v) => (v == null ? '—' : (v < 0 ? '-' : '+') + '$' + Math.abs(v).toFixed(2));
    printRow([date, n(e.netPnl), n(e.ampNet), e.difference == null ? '—' : n(e.difference),
              e.contractSides == null ? '—' : e.contractSides, e.status]);
  }

  if (DRY) { console.log('\n--dry-run: nothing written.\n'); return; }
  const file = path.join(USER_DATA, `daily-ledger-${MODE}.json`);
  fs.mkdirSync(USER_DATA, { recursive: true });
  if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak-tvcm49`);
  fs.writeFileSync(file, JSON.stringify(merged, null, 2));
  console.log(`\nWritten: ${file}\n`);
}

main().catch((err) => { console.error(err); process.exit(1); });
