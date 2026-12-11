'use strict';

/**
 * Carrying each paper fill's ORDER back with it, so how a trade ended can be known later
 * (GYM-EXIT-CAPTURE).
 *
 * GYM-EXIT-PROBE found that the paper broker's orders answer the question the TradingGYM
 * tracker asks — `type` (1 Limit, 2 Market, 3 Stop, 4 StopLimit), `status` (1 Cancelled,
 * 2 Filled) and `parentType` (2 = attached to the position, i.e. a bracket leg) — and that
 * `allExecutions()` carries none of them. It carries `orderId`, and nothing else.
 *
 * **This has to happen at the moment the fill is first seen.** `ordersHistory()` keeps
 * only the newest 100 rows against a journal already past 150 executions, and
 * `paper-fills.json` has only ever stored `orderId`. An exit not captured today cannot be
 * classified next week from anything TVCM holds — the evidence is gone, not merely
 * inconvenient to reach.
 *
 * **The enum numbers are decoded, not documented.** `window.TradingView.OrderType` and its
 * neighbours are not exposed, so 1/2/3/4 come from the shape of 117 real orders: every
 * `type: 1` carried a `limitPrice`, the one `type: 3` carried a `stopPrice`. That is
 * consistent and it is still inference, so the mapping is CHECKED rather than trusted: a
 * limit order with no limit price, or a stop with no stop price, means the numbering has
 * moved under us. When that happens the raw values are stored exactly as they arrived and
 * the row is flagged `orderTypeSuspect`, so the caller can raise TVCM-GYM-ORDER-TYPE-ODD
 * instead of quietly writing down a wrong answer.
 *
 * `attachOrderFields` is written to be self-contained on purpose: its own source is
 * injected into the CDP page expression (the same trick `tv-reader.js` uses for
 * `READ_BARS_FN`), so the code that runs inside TradingView and the code under test here
 * are the same characters, not two copies that can drift.
 */

/** What each `type` number means, for readers — the function below repeats it standalone. */
const ORDER_TYPE_NAMES = { 1: 'limit', 2: 'market', 3: 'stop', 4: 'stopLimit' };

/** What each `status` number means. Only 1 and 2 have been seen on paper. */
const ORDER_STATUS_NAMES = { 1: 'cancelled', 2: 'filled', 3: 'inactive', 4: 'placing', 5: 'rejected', 6: 'working' };

/** Raised when an order's type does not match the price fields it carries. */
const ORDER_TYPE_ODD = 'TVCM-GYM-ORDER-TYPE-ODD';

/**
 * Copies each execution's order type, status, bracket parent and price limits onto it.
 *
 * Self-contained — no closures, no module scope — because this exact source is injected
 * into the page expression. `orders` is searched before `history` because a fill's order
 * is usually still live; a missing order leaves every new field null and never throws.
 */
function attachOrderFields(executions, orders, history) {
  var byId = {};
  var lists = [history || [], orders || []];   // orders() last, so it wins on a duplicate id
  for (var l = 0; l < lists.length; l++) {
    var list = lists[l];
    for (var i = 0; i < list.length; i++) {
      var o = list[i];
      if (o && o.id !== null && o.id !== undefined) byId[String(o.id)] = o;
    }
  }
  var out = [];
  for (var j = 0; j < (executions || []).length; j++) {
    var e = executions[j];
    if (!e) continue;
    var order = e.orderId === null || e.orderId === undefined ? null : byId[String(e.orderId)];
    var type = null, status = null, parent = null, limit = null, stop = null, suspect = false;
    if (order) {
      type   = typeof order.type === 'number' ? order.type : null;
      status = typeof order.status === 'number' ? order.status : null;
      parent = typeof order.parentType === 'number' ? order.parentType : null;
      limit  = typeof order.limitPrice === 'number' ? order.limitPrice : null;
      stop   = typeof order.stopPrice === 'number' ? order.stopPrice : null;
      // The invariant that proves the decoded numbering still holds.
      if (type === 1 && limit === null) suspect = true;
      if ((type === 3 || type === 4) && stop === null) suspect = true;
      if (type === 2 && (limit !== null || stop !== null)) suspect = true;
    }
    var copy = {};
    for (var k in e) { if (Object.prototype.hasOwnProperty.call(e, k)) copy[k] = e[k]; }
    copy.orderType = type;
    copy.orderStatus = status;
    copy.parentType = parent;
    copy.limitPrice = limit;
    copy.stopPrice = stop;
    if (suspect) copy.orderTypeSuspect = true;
    out.push(copy);
  }
  return out;
}

/**
 * orderId -> { orderType, parentType } for every order TradingView can still see, so a
 * trade closed before GYM-EXIT-CAPTURE existed can still be labelled (GYM-BRACKET-FIX).
 *
 * **History must never win.** Measured live on 2026-12-11, every bracket order appears in
 * BOTH `orders()` and `ordersHistory()`, and the history copy has `parentType` stripped:
 * 13 of 33 live orders carried one, 0 of 100 history rows did. The first version of this
 * index was built `orders.concat(history)` and wrote each id as it went, so the stripped
 * history copy overwrote the live one and every bracket in gym.db read "not a bracket".
 * History goes in first and the live copy lands on top — the same precedence
 * `attachOrderFields` uses three lines above, which is where the rule came from and where
 * it should have been copied from in the first place.
 *
 * Self-contained, because its source is injected into the page expression.
 */
function buildOrderTypeIndex(orders, history) {
  var idx = {};
  var lists = [history || [], orders || []];   // live last, so it wins on a duplicate id
  for (var l = 0; l < lists.length; l++) {
    var list = lists[l];
    for (var i = 0; i < list.length; i++) {
      var o = list[i];
      if (!o || o.id === null || o.id === undefined) continue;
      if (typeof o.type !== 'number') continue;
      idx[String(o.id)] = {
        orderType: o.type,
        parentType: typeof o.parentType === 'number' ? o.parentType : null,
      };
    }
  }
  return idx;
}

/** The functions' own source, for injecting into the page expression. */
const ATTACH_ORDER_FIELDS_FN = attachOrderFields.toString();
const BUILD_ORDER_TYPE_INDEX_FN = buildOrderTypeIndex.toString();

/** The new fields, so the journal and its tests cannot disagree about the list. */
const ORDER_FIELDS = ['orderType', 'orderStatus', 'parentType', 'limitPrice', 'stopPrice'];

/** Just the captured order fields of one execution, for storing beside a fill. */
function orderFieldsOf(execution) {
  const e = execution || {};
  const out = {};
  for (const f of ORDER_FIELDS) out[f] = e[f] === undefined ? null : e[f];
  if (e.orderTypeSuspect) out.orderTypeSuspect = true;
  return out;
}

/** Every execution whose order type disagrees with its own price fields. */
function suspectRows(executions) {
  return (executions || []).filter(e => e && e.orderTypeSuspect === true);
}

module.exports = {
  ORDER_TYPE_NAMES, ORDER_STATUS_NAMES, ORDER_TYPE_ODD, ORDER_FIELDS,
  attachOrderFields, ATTACH_ORDER_FIELDS_FN, orderFieldsOf, suspectRows,
  buildOrderTypeIndex, BUILD_ORDER_TYPE_INDEX_FN,
};
