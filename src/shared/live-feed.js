'use strict';

/**
 * The live order feed: TradingView's own execution list, read over CDP instead of
 * waiting for a CSV export.
 *
 * TVCM-25 established the route. `_tradingService.trading()._activeBroker.allExecutions()`
 * returns every fill the account has — with an epoch-millisecond time, price, qty, side,
 * orderId and pointValue — with no tab switch, nothing drawn on screen and no focus steal.
 * This module is the pure half of that: broker gating, shape detection and the conversion
 * into the fills the TVCM-13/17 engine already prices. No CDP, no Electron, no timers.
 *
 * TVCM-28 then found the two brokers do not agree about where the data lives. On AMP,
 * `allExecutions()` is ALWAYS empty: 46 real fills sat in `orders()` for fourteen hours
 * while the feed reported itself healthy. So the source is chosen by broker —
 * `orders()` + `ordersHistory()` on AMP, `allExecutions()` on paper — and an empty read is
 * no longer allowed to pass for a healthy one.
 *
 * Two things were measured on the PAPER broker only and must be treated as unproven:
 *
 *   1. That `allExecutions()` refreshes by itself when a new fill arrives. The market was
 *      shut, so it could not be observed. `scripts/check-live-feed.js` exists to settle it
 *      on the first live session.
 *   2. That the AMP adapter has the same shape. It is a different implementation — the two
 *      brokers already emit different CSV schemas — so every read is shape-checked and a
 *      surprise is reported as "can't read this TradingView version", never guessed past.
 *
 * Commission is null on paper and is not trusted anywhere: fees come from the configured
 * per-contract-side rate, exactly as the CSV path computes them.
 */

const { chicagoParts, nextDay, SESSION_ROLLOVER_HOUR } = require('./session-clock.js');
const { analyseFills, DEFAULT_PER_CONTRACT_SIDE_FEE, MES_POINT_VALUE } = require('./order-history.js');
const { ATTACH_ORDER_FIELDS_FN } = require('./order-fields.js');

/** `_brokerId` values this build knows how to read, and the one it must refuse. */
const BROKER_LIVE   = 'amp';
const BROKER_PAPER  = 'paper';
const BROKER_REPLAY = 'replaybroker';

/** Which collection holds this broker's fills. The two brokers genuinely differ. */
function feedSourceFor(brokerId) {
  return brokerId === BROKER_LIVE ? 'orders' : 'executions';
}

/** Fields the conversion cannot work without. A missing one means a build we cannot read. */
const REQUIRED_EXECUTION_FIELDS = ['id', 'orderId', 'symbol', 'side', 'qty', 'price', 'time'];

/**
 * The same, for an AMP order. `statusTime` is `extra.status_utc_time` flattened by the page
 * expression — an ISO string. `when_utc_time` is deliberately absent: it is not an epoch
 * (TVCM-28 measured it as an offset from a connection-relative origin, and it goes negative).
 */
const REQUIRED_ORDER_FIELDS = ['id', 'side', 'filledQty', 'avgPrice', 'statusTime'];

/** Which fields of an order must be numbers. */
const NUMERIC_ORDER_FIELDS = ['side', 'filledQty', 'avgPrice'];

/**
 * Fields a POSITION must carry. `side` is the one that matters and the one TVCM used to
 * ignore: TradingView's Broker API returns an **unsigned** `qty` plus a separate `side`
 * (1 Buy / -1 Sell), so a short of 10 arrives as `{qty: 10, side: -1}`.
 *
 * **`side` is required only while the quantity is not zero** (TVCM-54). AMP reports FLAT
 * as a row that still exists with the quantity zeroed — `{qty: 0, side: null}`, read live
 * on 2026-11-30 — and a flat position genuinely has no side. TVCM-53 refused that row,
 * which hard-fails the read: the menu bar would have said "⚠ Switch TV to AMP Live"
 * while TradingView WAS on AMP Live. Zero is zero whichever way you did not point.
 *
 * There was no position shape check at all until TVCM-53 — executions and orders were
 * refused when a required field went missing, positions were read hopefully — which is
 * exactly why a dropped field went unnoticed (TVCM-52 §3.4).
 */
const REQUIRED_POSITION_FIELDS = ['qty', 'side'];
const NUMERIC_POSITION_FIELDS  = ['qty', 'side'];

/** Raised when positions() does not look like the shape the sign depends on. */
const POSITION_SHAPE_CODE = 'TVCM-LF-POSITION-SHAPE';

/**
 * How many history rows the page may ship back per poll. AMP's `ordersHistory()` holds
 * 1356 rows and grows; the feed only needs enough to cover the current session and the
 * market-shut fallback, so the newest N are taken IN THE PAGE rather than over the wire.
 */
const HISTORY_LIMIT = 500;

/** Which fields must be numbers, so a string price cannot silently become NaN later. */
const NUMERIC_EXECUTION_FIELDS = ['qty', 'price', 'time'];

/** How many executions to inspect when judging the shape — enough to catch a bad build. */
const SHAPE_SAMPLE = 5;

/**
 * Whether the feed may read right now, given TradingView's broker and the paper toggle.
 * Replay is "not available", not a fault; a mismatch or an unrecognised broker is a fault
 * and must reach the menu bar, because the alternative is showing the wrong account's money.
 */
function brokerAvailability(brokerId, paperMode) {
  const want = paperMode ? BROKER_PAPER : BROKER_LIVE;
  const wantLabel = paperMode ? 'Paper Trading' : 'AMP Live';

  if (brokerId === null || brokerId === undefined || brokerId === '') {
    return {
      available: false, state: 'absent', warn: true,
      errorCode: 'TVCM-LF-NO-BROKER',
      reason: 'TradingView has no broker connected',
      switchHint: `Connect ${wantLabel} in TradingView's bottom panel.`,
    };
  }
  if (brokerId === want) {
    return { available: true, state: 'ok', warn: false, errorCode: null, reason: null, switchHint: null };
  }
  if (brokerId === BROKER_REPLAY) {
    return {
      available: false, state: 'replay', warn: false, errorCode: null,
      reason: 'not available in replay — TradingView is in Bar Replay',
      switchHint: 'Leave Bar Replay to resume the live feed.',
    };
  }
  if (brokerId === BROKER_LIVE || brokerId === BROKER_PAPER) {
    const onPaper = brokerId === BROKER_PAPER;
    return {
      available: false, state: 'mismatch', warn: true,
      errorCode: 'TVCM-LF-ACCOUNT-MISMATCH',
      reason: onPaper
        ? 'TradingView is on Paper Trading but Paper mode is off'
        : 'TradingView is on AMP Live but Paper mode is on',
      switchHint: onPaper
        ? 'Turn Paper mode on, or switch TradingView to AMP Live.'
        : 'Turn Paper mode off, or switch TradingView to Paper Trading.',
    };
  }
  return {
    available: false, state: 'unknown', warn: true,
    errorCode: 'TVCM-LF-UNKNOWN-BROKER',
    reason: `unrecognised TradingView broker "${brokerId}"`,
    switchHint: `TVCM reads only AMP Live and Paper Trading. Switch to ${wantLabel}.`,
  };
}

/**
 * Checks that an execution list looks like the one TVCM-25 measured. An empty list is
 * accepted — a flat day is normal and says nothing about the build.
 */
function detectExecutionShape(executions) {
  if (!Array.isArray(executions)) {
    return { ok: false, notAnArray: true, missing: [], badTypes: [], sampled: 0 };
  }
  const sample = executions.slice(0, SHAPE_SAMPLE);
  const missing = new Set();
  const badTypes = new Set();
  let pointValueMissing = false;

  for (const e of sample) {
    if (!e || typeof e !== 'object') { badTypes.add('<execution>'); continue; }
    for (const f of REQUIRED_EXECUTION_FIELDS) {
      if (!(f in e) || e[f] === null || e[f] === undefined) { missing.add(f); continue; }
      if (NUMERIC_EXECUTION_FIELDS.includes(f) && typeof e[f] !== 'number') badTypes.add(f);
    }
    if (e.pointValue === undefined || e.pointValue === null) pointValueMissing = true;
  }
  return {
    ok: missing.size === 0 && badTypes.size === 0,
    notAnArray: false,
    // A shape judged on no rows has not passed — it has not been judged. Letting an
    // empty list read as "OK" is what hid AMP's blindness for fourteen hours (TVCM-28).
    empty: sample.length === 0,
    missing: Array.from(missing),
    badTypes: Array.from(badTypes),
    pointValueMissing,
    sampled: sample.length,
  };
}

/** The same check for AMP orders: does this build still look like what we measured? */
function detectOrderShape(orders) {
  if (!Array.isArray(orders)) {
    return { ok: false, notAnArray: true, empty: true, missing: [], badTypes: [], sampled: 0 };
  }
  const sample = orders.filter(Boolean).slice(0, SHAPE_SAMPLE);
  const missing = new Set();
  const badTypes = new Set();
  for (const o of sample) {
    if (!o || typeof o !== 'object') { badTypes.add('<order>'); continue; }
    for (const f of REQUIRED_ORDER_FIELDS) {
      if (!(f in o) || o[f] === null || o[f] === undefined) { missing.add(f); continue; }
      if (NUMERIC_ORDER_FIELDS.includes(f) && typeof o[f] !== 'number') badTypes.add(f);
    }
  }
  return {
    ok: missing.size === 0 && badTypes.size === 0,
    notAnArray: false,
    empty: sample.length === 0,
    missing: Array.from(missing),
    badTypes: Array.from(badTypes),
    sampled: sample.length,
  };
}

/**
 * The same check for a position. An empty list is accepted and reported as `empty`: a
 * flat account is normal and proves nothing about the shape — which is the precise reason
 * this bug survived, since every AMP read taken so far happened while flat and zero has
 * no sign to get wrong.
 */
function detectPositionShape(positions) {
  if (!Array.isArray(positions)) {
    return { ok: false, notAnArray: true, empty: true, missing: [], badTypes: [], sampled: 0 };
  }
  const sample = positions.filter(Boolean).slice(0, SHAPE_SAMPLE);
  const missing = new Set();
  const badTypes = new Set();
  for (const p of sample) {
    if (!p || typeof p !== 'object') { badTypes.add('<position>'); continue; }
    // A flat row carries no direction and needs none: nothing downstream reads the sign
    // of zero. Only `side` is excused — `qty` itself must still be a readable number.
    const flat = typeof p.qty === 'number' && p.qty === 0;
    for (const f of REQUIRED_POSITION_FIELDS) {
      if (flat && f === 'side') continue;
      if (!(f in p) || p[f] === null || p[f] === undefined) { missing.add(f); continue; }
      if (NUMERIC_POSITION_FIELDS.includes(f) && typeof p[f] !== 'number') badTypes.add(f);
    }
  }
  return {
    ok: missing.size === 0 && badTypes.size === 0,
    notAnArray: false,
    empty: sample.length === 0,
    missing: Array.from(missing),
    badTypes: Array.from(badTypes),
    sampled: sample.length,
  };
}

/** "YYYY-MM-DD HH:MM:SS" Chicago wall clock, the only stamp format the engine reads. */
function chicagoStamp(epochMs) {
  const p = chicagoParts(epochMs);
  const pad = (n) => String(n).padStart(2, '0');
  return `${p.date} ${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`;
}

/** The same, from the ISO string AMP puts in `extra.status_utc_time`. */
function chicagoStampFromIso(iso) {
  const ms = Date.parse(String(iso));
  return Number.isFinite(ms) ? chicagoStamp(ms) : null;
}

/** The session a Chicago wall-clock instant belongs to, named for the day it ends. */
function sessionDateForEpoch(epochMs) {
  const p = chicagoParts(epochMs);
  return p.hour >= SESSION_ROLLOVER_HOUR ? nextDay(p.date) : p.date;
}

/** 1 and -1 are the only side encodings TradingView uses; anything else is not guessed. */
function decodeSide(side) {
  if (side === 1) return 'Buy';
  if (side === -1) return 'Sell';
  return null;
}

/**
 * Turns executions into the fills the engine prices.
 *
 * Executions are PER FILL, so one order that filled 2 then 3 arrives as two records. The
 * CSV reports that same order as ONE row — quantity 5 at the average fill price, stamped
 * when the order finished. They are aggregated per order here for exactly that reason: it
 * makes a feed fill structurally identical to a CSV fill, so the engine's dedupe-by-order
 * works across both sources and the two paths cannot disagree about what a row is.
 */
function executionsToFills(executions, options) {
  const opts = options || {};
  const source = opts.source || 'live-feed';
  const skipped = [];
  const seenExecutions = new Set();
  const byOrder = new Map();

  for (const e of (Array.isArray(executions) ? executions : []).filter(Boolean)) {
    const note = (reason) => skipped.push({ reason, executionId: e && e.id, orderId: e && e.orderId, source });
    if (!e || typeof e !== 'object') { note('TVCM-LF-BAD-EXECUTION: not an object'); continue; }

    // A poll returns the whole list, so the same execution arrives every time. Counting it
    // once per id is what stops a 5-second poll multiplying the day's size by 12 a minute.
    const execId = String(e.id == null ? '' : e.id);
    if (!execId) { note('TVCM-LF-BAD-EXECUTION: no execution id, cannot dedupe'); continue; }
    if (seenExecutions.has(execId)) continue;
    seenExecutions.add(execId);

    const orderId = String(e.orderId == null ? '' : e.orderId).trim();
    if (!orderId) { note('TVCM-LF-BAD-EXECUTION: no order id'); continue; }

    const side = decodeSide(e.side);
    if (!side) { note(`TVCM-LF-BAD-EXECUTION: unrecognised side ${JSON.stringify(e.side)}`); continue; }

    const qty = Number(e.qty);
    if (!Number.isFinite(qty) || qty <= 0) { note(`TVCM-LF-BAD-EXECUTION: unusable qty ${JSON.stringify(e.qty)}`); continue; }

    const price = Number(e.price);
    if (!Number.isFinite(price)) { note(`TVCM-LF-BAD-EXECUTION: unusable price ${JSON.stringify(e.price)}`); continue; }

    const time = Number(e.time);
    if (!Number.isFinite(time) || time <= 0) { note(`TVCM-LF-BAD-EXECUTION: unusable time ${JSON.stringify(e.time)}`); continue; }

    let agg = byOrder.get(orderId);
    if (!agg) {
      agg = { orderId, symbol: String(e.symbol || ''), side, qty: 0, notional: 0, lastTime: time, mixedSide: false };
      byOrder.set(orderId, agg);
    }
    // One order cannot be both bought and sold; a payload claiming so is not understood.
    if (agg.side !== side) { agg.mixedSide = true; continue; }
    agg.qty      += qty;
    agg.notional += qty * price;
    if (time > agg.lastTime) agg.lastTime = time;
  }

  const fills = [];
  for (const agg of byOrder.values()) {
    if (agg.mixedSide) {
      skipped.push({ reason: 'TVCM-LF-BAD-EXECUTION: one order reported both sides', orderId: agg.orderId, source });
      continue;
    }
    fills.push({
      orderId:     agg.orderId,
      symbol:      agg.symbol,
      side:        agg.side,
      qty:         agg.qty,
      price:       agg.notional / agg.qty,
      fillTime:    chicagoStamp(agg.lastTime),
      sessionDate: sessionDateForEpoch(agg.lastTime),
      status:      'Filled',
      orderType:   '',
      source,
      line:        0,
    });
  }
  return { fills, skipped };
}

/**
 * Turns AMP orders into the fills the engine prices.
 *
 * An AMP order row already IS what a CSV row is — one order, a filled quantity and an
 * average fill price — so no aggregation is needed, unlike paper's per-fill executions.
 *
 * RULE 2 from the engine applies and is the thing most easily got wrong: count every row
 * with `filledQty > 0` **regardless of status**. Jim's own history contains an order with
 * qty 5, filledQty 2 and status "Cancelled" — a take-profit that filled part of its size
 * and was then pulled. Those 2 contracts are real. Filtering on status would lose them.
 */
function ordersToFills(orders, options) {
  const opts = options || {};
  const source = opts.source || 'live-feed';
  const skipped = [];
  const byOrder = new Map();

  // .filter(Boolean) is the TVCM-27 fix: a hole in the array used to throw on `.id`
  // during a broker switch, which took the whole read down.
  for (const o of (Array.isArray(orders) ? orders : []).filter(Boolean)) {
    if (typeof o !== 'object') continue;
    const note = (reason) => skipped.push({ reason, orderId: o.id, source });

    // An order that filled nothing is normal — working, cancelled, rejected — not an error.
    const qty = Number(o.filledQty);
    if (!Number.isFinite(qty) || qty <= 0) continue;

    const orderId = String(o.id == null ? '' : o.id).trim();
    if (!orderId) { note('TVCM-LF-BAD-ORDER: no order id, cannot dedupe'); continue; }

    const side = decodeSide(o.side);
    if (!side) { note(`TVCM-LF-BAD-ORDER: unrecognised side ${JSON.stringify(o.side)}`); continue; }

    const price = Number(o.avgPrice);
    if (!Number.isFinite(price) || price === 0) { note(`TVCM-LF-BAD-ORDER: unusable avgPrice ${JSON.stringify(o.avgPrice)}`); continue; }

    const fillTime = chicagoStampFromIso(o.statusTime);
    if (!fillTime) { note(`TVCM-LF-BAD-ORDER: unusable status time ${JSON.stringify(o.statusTime)}`); continue; }

    byOrder.set(orderId, {
      orderId,
      symbol:      String(o.symbol || ''),
      side,
      qty,
      price,
      fillTime,
      sessionDate: sessionDateForEpoch(Date.parse(String(o.statusTime))),
      status:      o.cqgStatus ? String(o.cqgStatus) : 'Filled',
      orderType:   '',
      // Carried so the fee model can tell AMP's own flattening from Jim's own trade.
      clientOrderId: o.clientOrderId == null ? null : String(o.clientOrderId),
      source,
      line:        0,
    });
  }
  return { fills: Array.from(byOrder.values()), skipped };
}

/**
 * Picks the right collection for the broker and converts it. On AMP the current session
 * lives in `orders()` and past sessions in `ordersHistory()`; they are unioned and deduped
 * by order id (TVCM-28 measured zero overlap, but a union that assumes none would be a bug
 * waiting for TradingView to change its mind).
 */
function fillsFromPayload(payload, options) {
  const p = payload || {};
  const source = feedSourceFor(p.brokerId);
  if (source === 'orders') {
    const a = ordersToFills(p.orders, options);
    const b = ordersToFills(p.ordersHistory, options);
    const byId = new Map();
    for (const f of b.fills) byId.set(f.orderId, f);   // history first…
    for (const f of a.fills) byId.set(f.orderId, f);   // …so a live row wins a tie
    return { source, fills: Array.from(byId.values()), skipped: [...a.skipped, ...b.skipped] };
  }
  const r = executionsToFills(p.executions, options);
  return { source, fills: r.fills, skipped: r.skipped };
}

/** A whole payload priced through the engine, whichever collection it came from. */
function analyseFeed(payload, options) {
  const opts = options || {};
  const { source, fills, skipped } = fillsFromPayload(payload, opts);
  return {
    source,
    fills,
    skipped,
    result: analyseFills(fills, {
      pointValue:         opts.pointValue == null ? MES_POINT_VALUE : opts.pointValue,
      perContractSideFee: opts.perContractSideFee == null ? DEFAULT_PER_CONTRACT_SIDE_FEE : opts.perContractSideFee,
      skipped,
      errors: [],
    }),
  };
}

/** Executions straight through the statement-proven engine — same sessions, FIFO and fees. */
function analyseExecutions(executions, options) {
  const opts = options || {};
  const { fills, skipped } = executionsToFills(executions, opts);
  return analyseFills(fills, {
    pointValue:         opts.pointValue == null ? MES_POINT_VALUE : opts.pointValue,
    perContractSideFee: opts.perContractSideFee == null ? DEFAULT_PER_CONTRACT_SIDE_FEE : opts.perContractSideFee,
    skipped,
    errors: [],
  });
}

/** How far the engine and the broker may differ before it counts as a disagreement. */
const CROSS_CHECK_TOLERANCE = 0.01;

/** The broker's own realized figure, summed across symbols. Null when it has no answer. */
function sumBrokerProfit(positions) {
  if (!Array.isArray(positions)) return null;
  const rows = positions.filter(Boolean).filter(p => p.profit !== null && p.profit !== undefined);
  if (rows.length === 0) return null;
  return rows.reduce((n, p) => n + (Number(p.profit) || 0), 0);
}

/** Contracts actually held open, summed across symbols — not the number of symbol rows. */
function sumOpenQty(positions) {
  if (!Array.isArray(positions)) return null;
  return positions.filter(Boolean).reduce((n, p) => n + Math.abs(Number(p.qty) || 0), 0);
}

/**
 * Checks the feed's own arithmetic against the broker's — and decides, separately,
 * whether the feed is BLIND.
 *
 * These were one thing in TVCM-29 and are now two, because TVCM-31 showed the broker's
 * figure cannot carry a warning. `positions()[*].profit` was observed absent, then frozen
 * across a closed round trip, then drifting by an amount that changed with every trade:
 * the broker matches lots at its own prices (7597.50 where the order's avgPrice is
 * 7597.55), so it is not like-for-like with order-level FIFO even when it is fresh. The
 * ⚠ it raised sat on the menu bar for hours being wrong, and a ⚠ that is always on is a
 * ⚠ that gets ignored — including the one that matters.
 *
 * So the comparison is now INFORMATIONAL: reported in the tooltip, never a warning.
 *
 * BLIND still warns, and deliberately does not look at `profit` at all. It fires on three
 * pieces of evidence that are each independently damning when no fills were found:
 *   1. the account is holding contracts;
 *   2. the broker returned rows for this session that we converted into nothing;
 *   3. the collection we did NOT read has rows for this session — which is exactly how
 *      TVCM-28 failed, reading allExecutions() on AMP while orders() held 46 fills.
 */
function crossCheck(input) {
  const i = input || {};
  const fillCount = Number(i.fillCount) || 0;
  const openQty   = Math.abs(Number(i.openQty) || 0);
  const rawRows   = Number(i.rawRowsThisSession) || 0;
  const otherRows = Number(i.otherCollectionRows) || 0;

  // --- blind, first and loudest. Nothing here reads brokerProfit. -----------
  if (fillCount === 0) {
    const why = [];
    if (openQty > 0)   why.push(`${openQty} contract(s) are open`);
    if (rawRows > 0)   why.push(`the broker returned ${rawRows} filled row(s) for this session that produced no fills`);
    if (otherRows > 0) why.push(`the collection we are not reading has ${otherRows} row(s) for this session — the wrong collection is being read`);
    if (why.length > 0) {
      return {
        state: 'blind', code: 'TVCM-LF-BLIND', warn: true, delta: null,
        message: `the feed found no fills but ${why.join('; and ')}`,
      };
    }
  }

  // --- the informational comparison ----------------------------------------
  const brokerProfit = i.brokerProfit;
  if (i.positionsAvailable === false || brokerProfit === null || brokerProfit === undefined) {
    return { state: 'unavailable', code: null, warn: false, delta: null,
             message: 'the broker reports no figure to compare against' };
  }
  const gross = Number(i.engineGross) || 0;
  const delta = Math.round((gross - brokerProfit) * 100) / 100;
  if (Math.abs(delta) > CROSS_CHECK_TOLERANCE) {
    return {
      state: 'differs', code: null, warn: false, delta,
      message: `this session reads ${gross} gross here and ${brokerProfit} at the broker`
             + " — the broker's figure is known to lag and to match lots at its own prices",
    };
  }
  return { state: 'ok', code: null, warn: false, delta, message: null };
}

/**
 * How long TVCM's open quantity and the broker's may differ before it is a fault. A fill
 * and the position update that follows it do not land in the same instant, so a momentary
 * gap is normal; half a minute of it is not.
 */
const POSITION_GRACE_MS = 30_000;

/**
 * The account's realized gross for the session, from the broker's own money.
 *
 * **AMP's own Balances table is the source**: `account_balance` as it stands now, minus
 * `balance` — the row labelled "Prev day balance" — which is the balance the session
 * opened with, already net of the previous day's commissions. Measured 2026-11-17 15:08
 * CT: 6,414.29 − 5,474.29 = 940.00, which is exactly AMP's own `pl` field.
 *
 * TVCM-37 used Purchasing power captured at 17:00 instead. That is taken BEFORE AMP
 * debits the previous day's commissions: Monday closed at PP 5,693.89 and Tuesday's prev
 * day balance is 5,474.29, the difference being Monday's fees of 219.60 to the cent. The
 * broker gross was therefore low by 219.60 all day, and the missing-fill solve produced
 * 7,375.67 — a price that is not even on a quarter-point tick (TVCM-42).
 *
 * The old route survives only as a fallback for an explicitly supplied opening balance —
 * Jim's Settings override — and still refuses while a position is open, because margin is
 * then held against purchasing power and the two part company. With no readable figure at
 * all the answer is null: unknown, to be asked about, never guessed.
 */
function brokerSessionGross(payload, openingBalance) {
  const p = payload || {};
  const bal = p.balances;
  // Number(null) is 0, so each figure is refused by name before the conversion — a null
  // account balance would otherwise read as a loss of the whole previous day's balance.
  const readable = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
  if (bal && readable(bal.accountBalance) && readable(bal.prevDayBalance)) {
    return Math.round((Number(bal.accountBalance) - Number(bal.prevDayBalance)) * 100) / 100;
  }
  const pp = p.summary ? Number(p.summary['Purchasing power']) : NaN;
  const margin = p.summary ? Number(p.summary['Total margin']) : NaN;
  // Number(null) is 0, which would quietly turn "no opening balance" into a gross of
  // the whole account — and then solve a missing fill's price from it. Refuse it.
  if (openingBalance === null || openingBalance === undefined || openingBalance === '') return null;
  const prev = Number(openingBalance);
  if (!Number.isFinite(pp) || !Number.isFinite(prev)) return null;
  if (Number.isFinite(margin) && margin !== 0) return null;   // not flat: PP is not the balance
  return Math.round((pp - prev) * 100) / 100;
}

/** AMP's "Prev day balance" from a payload, or null when it could not be read. */
function prevDayBalanceFrom(payload) {
  const raw = payload && payload.balances ? payload.balances.prevDayBalance : null;
  if (raw === null || raw === undefined || raw === '') return null;
  const v = Number(raw);
  return Number.isFinite(v) ? v : null;
}

/** Raised when the visible history cannot be anchored to a position the broker proves. */
const TRUNCATED_CODE = 'TVCM-LF-TRUNCATED';

/** What a session on the edge of a cut-short history is worth: nothing, said out loud. */
const OUT_OF_WINDOW_REASON = "not priced — out of TradingView's window";

/**
 * Where the FIFO ledger may start.
 *
 * The feed sees the newest HISTORY_LIMIT rows of a history that is already 1,352 long and
 * growing. That window has no reason to begin at a flat book — and on 2026-11-18 it did
 * not. It began three fills into session 2026-11-13, so the ledger started from an
 * *assumed* flat point that was really short 5, and that phantom +5 carried through every
 * later session: 11-13 read −963.75 against a statement-proven +1,296.25, and the menu bar
 * showed +$1,731.80 against AMP's +$177.50 (TVCM-45 §4.1).
 *
 * The rows were right and the engine was right. Only the window was wrong.
 *
 * So the start is no longer wherever the rows happen to begin. It is **proven flat by the
 * broker's own live position**: start from `positions()` quantity NOW, walk the fills
 * backwards undoing each one, and every moment the running quantity passes through zero is
 * a point the book is known to have been empty. The OLDEST such point is the anchor,
 * because it keeps the most history that can be trusted.
 *
 * A session may only be priced if it BEGINS at or after the anchor. A session the anchor
 * falls inside is not half-priced — it is left out, and the export owns it as it always
 * has. If no zero-crossing exists at all, nothing can be priced and the feed says so
 * rather than publishing an offset ledger: correct, or refuse.
 *
 * **TVCM-49: proven flat is not the same as proven complete.** On 2026-11-19 the anchor
 * landed on row 0 of the 500-row window, at 08:56:07. The walk back did pass through zero
 * there and the row did begin a session, so the rule accepted it and reported
 * `truncated: false`. But a zero only proves the book was EMPTY at that moment — never
 * that nothing traded before it, and a round trip before 08:56 leaves the book empty
 * while taking its P&L away with it. 11-19 was published ~$465 light with no warning.
 *
 * So when TradingView says the history is cut short, the OLDEST visible session is
 * dropped before the anchor is chosen — before, because its own rows are what manufacture
 * the false anchor — and it is reported as `outOfWindowSessions`, not priced at all. The
 * current session is exempt: AMP keeps it in `orders()`, which carries no 500-row cap, so
 * the cap can never have hidden the start of it.
 *
 * `options` is `{ historyTruncated, currentSession }`. Both absent is the old behaviour,
 * which is why the signature grew an options bag rather than two positional arguments.
 */
function anchorFills(fills, livePositionQty, options) {
  const opts = options || {};
  const all = (fills || []).filter(Boolean)
    .slice().sort((a, b) => (String(a.fillTime) < String(b.fillTime) ? -1 : 1));

  // The window's own edge. Dropped first, so the anchor cannot be chosen from the rows
  // that are themselves the evidence the window is cut.
  const outOfWindow = [];
  if (opts.historyTruncated) {
    const oldest = sessionsOf(all)[0];
    if (oldest && oldest !== opts.currentSession) outOfWindow.push(oldest);
  }
  const rows = outOfWindow.length === 0
    ? all : all.filter(r => !outOfWindow.includes(r.sessionDate));

  // With no answer from the broker there is nothing to anchor against, and an unanchored
  // ledger is exactly what this exists to stop.
  if (livePositionQty === null || livePositionQty === undefined || !Number.isFinite(Number(livePositionQty))) {
    return { fills: [], anchorTime: null, anchored: false, truncated: true,
             coveredSessions: [], droppedSessions: sessionsOf(rows), outOfWindowSessions: outOfWindow,
             todayPriceable: false, todayShortfall: null,
             reason: 'the broker reported no position to anchor the ledger against' };
  }

  // TVCM-65. The position today's rows imply was ALREADY open when today's first fill
  // landed: walk the broker's live quantity back through today alone. Zero means today's
  // rows and the broker agree; anything else is the number of contracts the rows are
  // missing, and it is the single most useful fact on the failure path — it is what
  // `suggestMissingFill` needs, and it is what Jim has to be told instead of a sentence
  // about a session a fortnight ago.
  const todayShortfall = opts.currentSession == null
    ? null
    : all.filter(r => r.sessionDate === opts.currentSession)
         .reduce((q, r) => q - signedQty(r), Number(livePositionQty));

  // The first visible row of each session. A session whose earliest row is not the
  // anchor has rows before the anchor, so it cannot be priced from it.
  const firstOfSession = new Set();
  const seen = new Set();
  for (let i = 0; i < rows.length; i++) {
    if (seen.has(rows[i].sessionDate)) continue;
    seen.add(rows[i].sessionDate);
    firstOfSession.add(i);
  }

  // Walk backwards, undoing each fill, so the running total is the position the book held
  // just BEFORE that row. Every zero is a moment the book is PROVEN empty — but it is only
  // usable as a start if the row after it also BEGINS a session, or the session it lands
  // inside would be priced from half its rows.
  let position = Number(livePositionQty);
  const usable = [];
  for (let i = rows.length - 1; i >= 0; i--) {
    position -= signedQty(rows[i]);
    if (position === 0 && firstOfSession.has(i)) usable.push(i);
  }
  if (usable.length === 0) {
    // TVCM-65: say which fault this is. When today's own rows disagree with the broker's
    // position, that disagreement is the cause and a correction fixes it — on 2026-12-07
    // the old wording blamed 2026-11-24 being out of the window, which was true, had
    // nothing to do with it, and sent Jim looking in the wrong place for an afternoon.
    const short = Number(todayShortfall);
    const rowsDisagree = opts.currentSession != null && Number.isFinite(short) && short !== 0;
    return { fills: [], anchorTime: null, anchored: false, truncated: true,
             coveredSessions: [], droppedSessions: sessionsOf(rows), outOfWindowSessions: outOfWindow,
             todayPriceable: false, todayShortfall: Number.isFinite(short) ? short : null,
             reason: rowsDisagree
               ? `${opts.currentSession} cannot be priced: its fills disagree with the broker by `
                 + `${Math.abs(short)} contract${Math.abs(short) === 1 ? '' : 's'}, so a fill is missing from `
                 + "TradingView's records"
               : outOfWindow.length > 0
                 ? `${outOfWindow.join(', ')} is ${OUT_OF_WINDOW_REASON}, and nothing older starts from a flat position`
                 : 'the visible history never reaches a session that starts from a flat position, so no part of it can be priced' };
  }

  // The oldest usable point keeps the most history that can be trusted.
  const anchorIndex = usable[usable.length - 1];
  const kept = rows.slice(anchorIndex);
  const anchorTime = kept[0].fillTime;

  const covered = sessionsOf(kept);
  const dropped = sessionsOf(rows.slice(0, anchorIndex));

  // Two different faults, two different sentences. A session dropped for sitting on the
  // window's edge was never fully visible; one dropped for sitting before the anchor was
  // visible but cannot be priced from a position nobody proved.
  const notes = [];
  if (outOfWindow.length > 0) {
    notes.push(`${outOfWindow.join(', ')} ${outOfWindow.length === 1 ? 'is' : 'are'} ${OUT_OF_WINDOW_REASON}`);
  }
  if (dropped.length > 0) {
    notes.push(`the visible history starts inside ${dropped.join(', ')}, so ${dropped.length === 1 ? 'that session is' : 'those sessions are'} left to the export`);
  }

  return {
    fills: kept,
    anchorTime,
    anchored: true,
    truncated: dropped.length > 0 || outOfWindow.length > 0,
    coveredSessions: covered,
    droppedSessions: dropped,
    /** Sessions left unpriced because the window may not have shown all of them. */
    outOfWindowSessions: outOfWindow,
    /** TVCM-65: whether TODAY is among the sessions that priced. The only one Jim acts on. */
    todayPriceable: opts.currentSession != null && covered.includes(opts.currentSession),
    todayShortfall: Number.isFinite(Number(todayShortfall)) ? Number(todayShortfall) : null,
    reason: notes.length === 0 ? null : notes.join('; '),
  };
}

/** A fill's contribution to the running position: + for a buy, − for a sell. */
function signedQty(fill) {
  return (fill && fill.side === 'Buy' ? 1 : -1) * Number((fill && fill.qty) || 0);
}

/** The distinct session dates a set of fills covers, oldest first. */
function sessionsOf(fills) {
  return Array.from(new Set((fills || []).filter(Boolean).map(f => f.sessionDate))).sort();
}

/** The broker's SIGNED open quantity, summed across symbols. Null when it has no answer. */
function sumPositionQty(positions) {
  if (!Array.isArray(positions)) return null;
  return positions.filter(Boolean).reduce((n, p) => n + signedPositionQty(p), 0);
}

/**
 * One position's SIGNED quantity, right whichever convention the adapter uses.
 *
 * TradingView's Broker API gives an unsigned `qty` and a separate `side`, so a short 10
 * is `{qty: 10, side: -1}` — measured live on 2026-11-30. Reading `qty` alone made that
 * read as +10 against TVCM's own -10 and raised a phantom 20-contract mismatch; worse, it
 * is the number `anchorFills` walks the live ledger back from (TVCM-52).
 *
 * `side` wins when it is a usable number, applied to the MAGNITUDE of `qty`, so an
 * adapter that already signs its quantity cannot be double-negated. A side nobody can
 * read leaves `qty` exactly as it came, which is the old behaviour and the safe default.
 */
function signedPositionQty(position) {
  const qty = Number(position && position.qty) || 0;
  const side = Number(position && position.side);
  if (!Number.isFinite(side) || side === 0) return qty;
  return Math.sign(side) * Math.abs(qty);
}

/**
 * Compares TVCM's open quantity with the broker's live one.
 *
 * TVCM-34: the rows implied short 5 while the broker's live position said flat, because a
 * fill never reached orders(). Nothing noticed for hours. This is the check that notices.
 *
 * `positions().qty` is the field used because it is the only one that is both live and a
 * direct answer: margin is a dollar amount that depends on contract count and broker
 * rules, and OTE reads 0.00 both when flat and when price happens to equal entry. The
 * Account summary tab is not used at all — it freezes (TVCM-34).
 */
function positionMismatch(input) {
  const i = input || {};
  const brokerQty = i.brokerQty;
  const now = Number(i.now) || Date.now();
  const grace = i.graceMs == null ? POSITION_GRACE_MS : i.graceMs;

  if (brokerQty === null || brokerQty === undefined) {
    return { mismatch: false, warn: false, code: null, since: null, message: null };
  }
  const engineQty = Number(i.engineQty) || 0;
  if (engineQty === Number(brokerQty)) {
    return { mismatch: false, warn: false, code: null, since: null, message: null };
  }
  const since = i.mismatchSince == null ? now : Number(i.mismatchSince);
  const held = now - since;
  if (held <= grace) {
    return { mismatch: true, warn: false, code: null, since, message: null };
  }
  return {
    mismatch: true, warn: true, code: 'TVCM-LF-POSITION-MISMATCH', since,
    // Kept under the tooltip's 120-character cut so the words that matter survive it.
    // The cause matters as much as the fact: a cut-short history explains a disagreement
    // without a fill being missing, and saying "a fill may be missing" would send Jim
    // looking for one that does not exist (TVCM-47).
    message: `TradingView's records and its live position disagree `
           + `(orders say ${engineQty}, it reports ${brokerQty}) — `
           + (i.historyTruncated ? 'the visible history is cut short' : 'a fill may be missing'),
  };
}

/**
 * The ledger anchored with Jim's accepted corrections already in it (TVCM-66).
 *
 * The order used to be the other way round and it was circular. `anchorFills` ran on the
 * RAW rows; if no flat point could be found the reader refused and returned, and the
 * corrections were applied on the line below — the one that never executed. So a
 * correction could only take effect once the ledger anchored, and the ledger could only
 * anchor once the correction took effect. On 2026-12-07 Jim pressed Add, the correction
 * was written correctly, and nothing happened for the rest of the day.
 *
 * Nothing about WHICH corrections may apply changes here: the tick check, the bar range
 * and the "never invent a session" guard all still live in `applyCorrections`, which is
 * injected rather than required so this file keeps no opinion about correction policy.
 * The merged fills come back on `fills`, already corrected, so the caller prices THOSE —
 * applying them a second time would double count, because a correction's own fill is
 * deliberately not allowed to supersede it.
 */
function anchorWithCorrections(fills, livePositionQty, options) {
  const o = options || {};
  const rows = (fills || []).filter(Boolean);
  let merged = rows, appliedIds = [], superseded = [], withheld = [];
  if (typeof o.apply === 'function' && Array.isArray(o.corrections) && o.corrections.length > 0) {
    try {
      const out = o.apply(rows, o.corrections, { mode: o.mode || 'live' });
      merged     = out.fills || rows;
      appliedIds = out.appliedIds || [];
      superseded = out.superseded || [];
      withheld   = out.withheld || [];
    } catch (_e) {
      // A correction store that cannot be read must leave the refusal standing, not
      // take the whole read down with it.
      merged = rows;
    }
  }
  const anchored = anchorFills(merged, livePositionQty, {
    historyTruncated: o.historyTruncated, currentSession: o.currentSession,
  });
  // `correctedFills` is every row INCLUDING what Jim accepted, whether or not the anchor
  // succeeded. The refusal path solves the next suggestion against these: run on the raw
  // rows it would keep suggesting the fill he has already added, and the banner would
  // never clear.
  return { ...anchored, correctedFills: merged, appliedIds, superseded, withheld };
}

/**
 * Which account TVCM is reading, said the way Jim's statements say it (TVCM-65).
 *
 * `currentAccount()` answers TradingView's own broker-account id — 1877382 on Jim's
 * machine — while the number on every AMP statement is 154683. Probed read-only on
 * 2026-12-07, `accountsMetainfo()` holds both and settles that they are one account:
 * `[{ id: 1877382, name: "154683", currency: "USD" }]`. So the AMP number leads and
 * TradingView's id follows it, because the first is the one he can check.
 */
function accountLabel(state) {
  const s = state || {};
  const amp = s.accountName == null || s.accountName === '' ? null : String(s.accountName);
  const tv  = s.account == null || s.account === '' ? null : String(s.account);
  if (amp && tv && amp !== tv) return `${amp} (TradingView ${tv})`;
  return amp || tv || '?';
}

/**
 * The fill TVCM thinks is missing, worked out on the path where it REFUSED to price
 * (TVCM-65).
 *
 * The solve itself is `corrections.suggestMissingFill` and it has always existed — but it
 * ran after the anchor succeeded, so on the one day it was most needed it was never
 * reached. On 2026-12-07 Jim's menu bar was blank from the open: AMP had not reported one
 * Buy 5, today's rows came out five short of a broker saying flat, no anchor could be
 * found anywhere, and the read was refused. The solve, had anything called it, returned
 * `Buy 5 @ 7219.75` and brought the day to AMP's own figure to the cent.
 *
 * So the refusal carries the fix now. The solver is injected rather than required,
 * because `corrections.js` already requires this file and the cycle is not worth it.
 * Returns null whenever there is nothing honest to offer, and never throws: a solver that
 * blows up must leave the refusal standing, not take the whole read down.
 */
function suggestOnFailure(anchored, fills, options) {
  const o = options || {};
  if (!anchored || anchored.anchored) return null;
  if (!Number.isFinite(Number(anchored.todayShortfall)) || Number(anchored.todayShortfall) === 0) return null;
  if (typeof o.suggest !== 'function') return null;
  try {
    const today = (fills || []).filter(f => f && f.sessionDate === o.currentSession);
    if (today.length === 0) return null;
    const s = o.suggest({ fills: today, brokerQty: o.brokerQty, brokerGross: o.brokerGross });
    if (!s) return null;
    const text = typeof o.describe === 'function' ? o.describe(s) : null;
    return text ? { ...s, text } : s;
  } catch (_e) {
    return null;
  }
}

/**
 * The page expression the reader evaluates. The broker id is read in the SAME expression
 * as the executions, so the gate cannot go stale between two round trips — the account
 * could change in the gap. It returns a JSON string because returning live broker objects
 * by value makes CDP fail with "Object reference chain is too long" (TVCM-25).
 *
 * It calls only `trading()`, `_activeBroker`, `allExecutions()`, `positions()` and
 * `currentAccount()`. Nothing here can place, modify or cancel an order.
 */
/**
 * The page expression the reader evaluates. The broker id is read in the SAME expression
 * as the data, so the gate cannot go stale between two round trips — the account could
 * change in the gap. It returns a JSON string because returning live broker objects by
 * value makes CDP fail with "Object reference chain is too long" (TVCM-25).
 *
 * It reads `orders()`, `ordersHistory()`, `allExecutions()`, `positions()` and
 * `currentAccount()`. Nothing here can place, modify or cancel an order.
 *
 * Three things it does in the PAGE rather than over the wire, deliberately:
 *   - every array is hole-guarded, because a `null` element during a broker switch used
 *     to throw on `.id` and take the whole read down (TVCM-27);
 *   - history is sorted newest-first and capped at HISTORY_LIMIT, because AMP's is 1356
 *     rows and growing and the feed only needs the recent end of it;
 *   - `extra.status_utc_time` is flattened to `statusTime`. `when_utc_time` is never read:
 *     it is not an epoch (TVCM-28).
 */
function liveFeedExpression() {
  return `(async () => {
  const out = { ts: Date.now() };
  try {
    const api = window.TradingViewApi;
    const ci = api && api._chartApiInstance;
    out.brokerId = ci ? (ci._brokerId == null ? null : ci._brokerId) : null;
    if (!api || !api._tradingService || typeof api._tradingService.trading !== 'function') {
      out.error = 'TVCM-LF-NO-API';
      return JSON.stringify(out);
    }
    let trading = api._tradingService.trading();
    if (trading && typeof trading.then === 'function') trading = await trading;
    const broker = trading && trading._activeBroker;
    if (!broker) { out.error = 'TVCM-LF-NO-BROKER-OBJECT'; return JSON.stringify(out); }

    const call = async (name) => {
      if (typeof broker[name] !== 'function') return null;
      let v = broker[name]();
      if (v && typeof v.then === 'function') v = await v;
      return Array.isArray(v) ? v.filter(Boolean) : null;
    };

    out.account = typeof broker.currentAccount === 'function' ? String(broker.currentAccount()) : null;

    // TVCM-65: currentAccount() is TradingView's own id (1877382); the number on AMP's
    // statements (154683) is the metainfo entry's NAME. Both are kept, so wherever TVCM
    // says which account it read it can lead with the one Jim can check.
    out.accountName = null;
    try {
      let accs = typeof broker.accountsMetainfo === 'function' ? broker.accountsMetainfo() : null;
      if (accs && typeof accs.then === 'function') accs = await accs;
      const mine = (accs || []).filter(Boolean).find(a => String(a.id) === String(out.account));
      if (mine && mine.name != null && String(mine.name) !== '') out.accountName = String(mine.name);
    } catch (e) { /* one broker without metainfo must not lose the read */ }

    // The account's own money, from the live header. Measured 2026-11-16 14:24 with the
    // account FLAT: Purchasing power 5,640.14 equalled Account balance 5,640.14 exactly.
    // It is the only balance figure that is live — the Account summary tab freezes.
    // Read ONCE per poll and used twice: the header summary and the Balances table both
    // live on it, and this runs every five seconds.
    let ami = null;
    try {
      ami = broker.accountManagerInfo();
      if (ami && typeof ami.then === 'function') ami = await ami;
      out.summary = {};
      for (const row of ((ami && ami.summary) || [])) {
        try {
          out.summary[row.text] = row.wValue && typeof row.wValue.value === 'function'
            ? row.wValue.value() : null;
        } catch (e) { /* one unreadable row must not lose the rest */ }
      }
    } catch (e) { out.summary = null; }

    // AMP's own Balances table, read through the broker's getData() rather than the
    // Account summary TAB, which freezes (TVCM-34). It carries the two numbers that make
    // the day's realized P&L arithmetic exact:
    //   account_balance  — the balance as it stands now
    //   balance          — "Prev day balance", the balance the session OPENED with,
    //                      ALREADY NET of the previous day's fees
    // TVCM-37 used Purchasing power captured at 17:00 instead, which is taken BEFORE AMP
    // debits the previous day's commissions — on 2026-11-17 that made the broker gross
    // low by exactly Monday's fees, $219.60, and the missing-fill solve produced a price
    // that is not even on a tick (TVCM-42).
    try {
      const page = ((ami && ami.pages) || []).find(p => p && p.id === 'summary');
      const table = (((page && page.tables) || [])).find(t => t && t.id === 'balance');
      let rows = table && typeof table.getData === 'function' ? table.getData() : null;
      if (rows && typeof rows.then === 'function') rows = await rows;
      // The per-currency row carries the previous day's balance; only the TOTAL row
      // carries all of them, so the row is chosen by what it actually has.
      const row = (rows || []).filter(Boolean).find(r =>
        Number.isFinite(Number(r.account_balance)) && Number.isFinite(Number(r.balance)));
      out.balances = row ? {
        accountBalance:  Number(row.account_balance),
        prevDayBalance:  Number(row.balance),
        brokerPl:        Number.isFinite(Number(row.pl)) ? Number(row.pl) : null,
        ote:             Number.isFinite(Number(row.ote)) ? Number(row.ote) : null,
        currency:        row.currency == null ? null : String(row.currency),
      } : null;
    } catch (e) { out.balances = null; }

    const mapOrder = (o) => ({
      id: o.id, symbol: o.symbol, side: o.side,
      qty: o.qty, filledQty: o.filledQty, avgPrice: o.avgPrice,
      cqgStatus: o.cqg_status,
      // Who placed it. AMP stamps its own back-office orders AMP_WebAPI_<uuid>, which is
      // how a broker liquidation is identified rather than guessed from the clock.
      clientOrderId: o.client_order_id == null ? null : String(o.client_order_id),
      statusTime: o.extra ? o.extra.status_utc_time : null,
    });

    const orders = await call('orders');
    out.ordersAvailable = orders !== null;
    out.orders = (orders || []).map(mapOrder);

    const hist = await call('ordersHistory');
    out.historyAvailable = hist !== null;
    out.historyTotal = (hist || []).length;
    // Newest first, then capped: the feed needs the recent end, not 1356 rows every 5s.
    const histSorted = (hist || []).slice().sort((a, b) => {
      const ta = a.extra ? Date.parse(a.extra.status_utc_time) : 0;
      const tb = b.extra ? Date.parse(b.extra.status_utc_time) : 0;
      return (tb || 0) - (ta || 0);
    });
    out.historyTruncated = histSorted.length > ${HISTORY_LIMIT};
    out.ordersHistory = histSorted.slice(0, ${HISTORY_LIMIT}).map(mapOrder);

    const execs = await call('allExecutions');
    out.executionsAvailable = execs !== null;
    const plainExecs = (execs || []).map(e => ({
      id: e.id, orderId: e.orderId, symbol: e.symbol,
      side: e.side, qty: e.qty, price: e.price, time: e.time,
      commission: e.commission == null ? null : e.commission,
      pointValue: e.pointValue,
    }));
    // GYM-EXIT-CAPTURE: an execution carries only its orderId, so each one is matched to
    // its order HERE, while the order is still reachable — ordersHistory() keeps 100 rows
    // and nothing downstream has ever stored an order type. Done in the page because this
    // is the only moment all three lists are in hand. AMP's allExecutions() is always
    // empty, so on live this maps nothing and the live path is unchanged.
    ${ATTACH_ORDER_FIELDS_FN}
    try {
      // The RAW broker rows, not out.orders/out.ordersHistory: mapOrder() keeps only the
      // fields the live P&L path needs and strips type/status/parentType. Using the raw
      // lists also searches the whole history, not the 500-row slice shipped over the wire.
      out.executions = attachOrderFields(plainExecs, orders, hist);
      // GYM-EXIT-TYPE: orderId -> [type, parentType] for every order TradingView can still
      // see. This is what rescues trades closed BEFORE GYM-EXIT-CAPTURE existed — whatever
      // is left of the 100-row window — and it costs no extra round trip because the lists
      // are already in hand. Paper only: on AMP it would ship 650 entries nobody reads.
      var idx = {};
      var all = out.brokerId === 'paper' ? (orders || []).concat(hist || []) : [];
      for (var q = 0; q < all.length; q++) {
        var ao = all[q];
        if (!ao || ao.id === null || ao.id === undefined) continue;
        if (typeof ao.type !== 'number') continue;
        idx[String(ao.id)] = { orderType: ao.type,
          parentType: typeof ao.parentType === 'number' ? ao.parentType : null };
      }
      out.orderTypeIndex = idx;
    } catch (e) {
      // A lookup that fails must cost the order fields, never the fills themselves.
      out.executions = plainExecs;
      out.orderFieldsError = String(e && e.message ? e.message : e).slice(0, 120);
    }

    // The broker's own realized figure, for the cross-check that stops a silent zero.
    const pos = await call('positions');
    out.positionsAvailable = pos !== null;
    out.positions = (pos || []).map(p => ({
      symbol: p.symbol,
      // qty is an unsigned MAGNITUDE; the direction is in side (1 Buy / -1 Sell).
      // Dropping side is what made a short 10 read as +10 (TVCM-52).
      qty: Number(p.qty) || 0,
      side: p.side == null ? null : Number(p.side),
      profit: p.profit == null ? null : Number(p.profit),
      openCount: Array.isArray(p.open_positions) ? p.open_positions.length : null,
    }));
  } catch (err) {
    out.error = 'TVCM-LF-READ-FAILED';
    out.message = String(err && err.message ? err.message : err).slice(0, 300);
  }
  return JSON.stringify(out);
})()`;
}

module.exports = {
  BROKER_LIVE, BROKER_PAPER, BROKER_REPLAY, HISTORY_LIMIT,
  REQUIRED_EXECUTION_FIELDS, NUMERIC_EXECUTION_FIELDS,
  REQUIRED_ORDER_FIELDS, NUMERIC_ORDER_FIELDS,
  REQUIRED_POSITION_FIELDS, NUMERIC_POSITION_FIELDS, POSITION_SHAPE_CODE,
  CROSS_CHECK_TOLERANCE,
  brokerAvailability, feedSourceFor, detectExecutionShape, detectOrderShape, detectPositionShape,
  crossCheck, sumBrokerProfit, sumOpenQty, sumPositionQty, signedPositionQty,
  positionMismatch, POSITION_GRACE_MS,
  brokerSessionGross,
  prevDayBalanceFrom,
  TRUNCATED_CODE, OUT_OF_WINDOW_REASON, anchorFills, anchorWithCorrections, suggestOnFailure, accountLabel, signedQty, sessionsOf,
  chicagoStamp, chicagoStampFromIso, sessionDateForEpoch, decodeSide,
  executionsToFills, ordersToFills, fillsFromPayload,
  analyseExecutions, analyseFeed, liveFeedExpression,
};
