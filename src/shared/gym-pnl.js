'use strict';

/**
 * The money for any period — a day, a week, a month, a custom range (GYM-PNL-CALC).
 *
 * Pure: no SQLite, no CDP, no Electron. The caller hands in the stored round trips, the
 * paper journal's resets, and a balance if one is known. This decides nothing about where
 * they came from.
 *
 * Two things make this harder than adding a column up.
 *
 * **Ranges are TRADING days, 17:00–17:00 Chicago.** A trade filled at 21:34 on Wednesday
 * belongs to Thursday's session. Nothing here works that out: `gym_trades.session_date` was
 * decided once, by `order-history.js`'s rule, when the trade was stored. Enumerating the days
 * of a range uses that module's own `nextDay`. Three past defects came from one rule written
 * twice, so this module imports and never restates.
 *
 * **A paper reset moves the balance without being P&L.** Subtracting a range's net from a
 * known ending balance is right until a reset falls inside, at which point it produces a
 * confident, wrong answer. So it refuses: `startingBalance` is null and `balanceNote` says
 * why. A balance that cannot be known is never guessed.
 */

const { nextDay } = require('./order-history.js');

/** Two decimals, because money that was priced to the cent should total to the cent. */
function round2(n) {
  const v = Number(n);
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : 0;
}

/** A "YYYY-MM-DD" session date, or null for anything this will not accept as one. */
function asSessionDate(text) {
  return typeof text === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
}

/** Every trading day from `from` to `to` inclusive, in order. */
function daysBetween(from, to) {
  const out = [];
  for (let d = from; d <= to; d = nextDay(d)) {
    out.push(d);
    if (out.length > 1000) break;   // a range nobody meant; bounded rather than hung
  }
  return out;
}

/** An empty day row, so an untraded day is a row of zeros rather than a missing one. */
function blankDay(sessionDate) {
  return { sessionDate, traded: false, tradeCount: 0, contracts: 0, contractSides: 0,
           grossPnl: 0, fees: 0, netPnl: 0, resets: 0 };
}

/** Everything null, with the reason — a range that cannot be read is not a range of zeros. */
function refused(error) {
  return { ok: false, error, from: null, to: null, days: [], resets: [], segments: [] };
}

/**
 * The biggest peak-to-trough drop in the running P&L, trade by trade in close order.
 *
 * Measured on the **cumulative net P&L**, not on the account balance. That makes it
 * reset-proof: a reset tops the balance up without being a profit, so a balance curve would
 * show a jump that never happened to Jim's trading.
 */
function drawdownOf(ordered) {
  let running = 0, peak = 0, peakAt = null, worst = 0;
  let atPeak = null, atTrough = null;
  for (const t of ordered) {
    running = round2(running + Number(t.net_pnl || 0));
    if (running > peak) { peak = running; peakAt = t.exit_time ?? null; }
    const drop = round2(peak - running);
    if (drop > worst) { worst = drop; atPeak = peakAt; atTrough = t.exit_time ?? null; }
  }
  return { amount: worst, peak: worst > 0 ? peak : 0, trough: worst > 0 ? round2(peak - worst) : 0,
           peakAt: atPeak, troughAt: atTrough };
}

/** The trade as a report names it — enough to find it again, and nothing more. */
function nameTrade(t) {
  return t ? { trade_key: t.trade_key ?? null, sessionDate: t.session_date ?? null,
               exitTime: t.exit_time ?? null, side: t.side ?? null,
               contracts: Number(t.contracts || 0), netPnl: round2(t.net_pnl) } : null;
}

/** One paper reset as a blow-out line: when, and the balance it had fallen to. */
function nameReset(r) {
  const before = r.balanceBefore === null || r.balanceBefore === undefined
    ? null : Number(r.balanceBefore);
  const after = r.balanceAfter === null || r.balanceAfter === undefined
    ? null : Number(r.balanceAfter);
  return {
    at: r.at ?? null, sessionDate: r.sessionDate ?? null,
    balanceBefore: Number.isFinite(before) ? round2(before) : null,
    balanceAfter:  Number.isFinite(after) ? round2(after) : null,
    lostFillCount: Number(r.lostFillCount || 0),
    openQtyAtReset: r.openQtyAtReset ?? null,
    note: Number.isFinite(before) ? null
      : 'no balance was recorded at this reset, so what it fell to is not known',
  };
}

/**
 * Everything the "P&L for the period" report needs, for one range of trading days.
 *
 * `trades` are stored round trips (`gym_trades` rows). `resets` are the paper journal's own
 * reset records. `endBalance` is `{ sessionDate, balance }` for the balance as measured at
 * the end of a day — only used when that day is the range's last.
 */
function periodPnl(input) {
  const i = input || {};
  const from = asSessionDate(i.from);
  const to   = asSessionDate(i.to);
  if (from === null || to === null) {
    return refused('a range needs two trading days as YYYY-MM-DD');
  }
  if (from > to) return refused(`the range runs backwards: ${from} is after ${to}`);

  const all = Array.isArray(i.trades) ? i.trades : [];
  const inRange = all.filter(t => {
    const d = asSessionDate(t && t.session_date);
    return d !== null && d >= from && d <= to;
  });
  // Close order, which is the order Jim lived through them in.
  const ordered = inRange.slice().sort((a, b) =>
    String(a.exit_time ?? '').localeCompare(String(b.exit_time ?? '')));

  const days = new Map(daysBetween(from, to).map(d => [d, blankDay(d)]));
  let grossPnl = 0, fees = 0, netPnl = 0, contracts = 0;
  for (const t of ordered) {
    const row = days.get(t.session_date);
    const n = round2(t.net_pnl), g = round2(t.gross_pnl), f = round2(t.fees);
    const qty = Number(t.contracts || 0);
    grossPnl = round2(grossPnl + g); fees = round2(fees + f);
    netPnl = round2(netPnl + n);     contracts += qty;
    if (row) {
      row.traded = true; row.tradeCount += 1; row.contracts += qty;
      row.contractSides += qty * 2;
      row.grossPnl = round2(row.grossPnl + g);
      row.fees = round2(row.fees + f);
      row.netPnl = round2(row.netPnl + n);
    }
  }

  const resets = (Array.isArray(i.resets) ? i.resets : [])
    .filter(r => {
      const d = asSessionDate(r && r.sessionDate);
      return d !== null && d >= from && d <= to;
    })
    .map(nameReset)
    .sort((a, b) => Number(a.at || 0) - Number(b.at || 0));
  for (const r of resets) {
    const row = days.get(r.sessionDate);
    if (row) row.resets += 1;
  }

  // The money either side of a reset is kept apart, because it is a different account
  // balance even though it is the same day's trading.
  const bySegment = new Map();
  for (const t of ordered) {
    const key = Number(t.paper_segment || 0);
    const seg = bySegment.get(key)
      ?? { segment: key, tradeCount: 0, grossPnl: 0, fees: 0, netPnl: 0, contracts: 0 };
    seg.tradeCount += 1;
    seg.contracts += Number(t.contracts || 0);
    seg.grossPnl = round2(seg.grossPnl + round2(t.gross_pnl));
    seg.fees = round2(seg.fees + round2(t.fees));
    seg.netPnl = round2(seg.netPnl + round2(t.net_pnl));
    bySegment.set(key, seg);
  }

  const wins = ordered.filter(t => Number(t.net_pnl) > 0);
  const losses = ordered.filter(t => Number(t.net_pnl) < 0);
  const best = wins.reduce((a, b) => (a === null || Number(b.net_pnl) > Number(a.net_pnl) ? b : a), null);
  const worst = losses.reduce((a, b) => (a === null || Number(b.net_pnl) < Number(a.net_pnl) ? b : a), null);

  const balance = balancesFor(from, to, all, i.openingBalances, grossPnl, resets, i.endBalance);

  return {
    ok: true, error: null, from, to,
    tradeCount: ordered.length,
    roundTrips: ordered.length,       // a stored gym_trades row IS one round trip
    contracts,
    contractSides: contracts * 2,
    grossPnl, fees, netPnl,
    tradedDays: [...days.values()].filter(d => d.traded).length,
    startingBalance: balance.startingBalance,
    endingBalance:   balance.endingBalance,
    /** Which figure the balances move by — see balancesFor(). */
    balanceBasis:    'gross',
    balanceNote:     balance.note,
    largestWin:  nameTrade(best),
    largestLoss: nameTrade(worst),
    maxDrawdown: drawdownOf(ordered),
    blowOuts: resets.length,
    resets,
    segments: [...bySegment.values()].sort((a, b) => a.segment - b.segment),
    days: [...days.values()],
  };
}

/** A segment's opening balance from the map, or null when nobody has said what it was. */
function openingOf(map, segment) {
  const m = map || {};
  const raw = m[segment];
  if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) {
    return null;
  }
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/** Which paper segment a trade belongs to; 0 when it does not say. */
function segmentOf(trade) {
  const n = Number(trade && trade.paper_segment);
  return Number.isFinite(n) ? n : 0;
}

/**
 * The account balance at one edge of the range: what that segment OPENED with, plus every
 * dollar of gross it has made since. Gross, because TradingView's paper account charges no
 * commission — see balancesFor().
 *
 * A reset starts a new segment with its own opening balance, so the sum never runs across
 * one. That is what makes this honest where arithmetic from a single end figure was not.
 */
function balanceAtEdge(trades, segment, upTo, inclusive, openingBalances) {
  const opened = openingOf(openingBalances, segment);
  if (opened === null) {
    return { balance: null,
      reason: `segment ${segment} has no opening balance — enter the starting balance to `
        + 'see what the account stood at' };
  }
  let made = 0;
  for (const t of trades) {
    if (segmentOf(t) !== segment) continue;
    const d = asSessionDate(t.session_date);
    if (d === null) continue;
    if (inclusive ? d > upTo : d >= upTo) continue;
    made = round2(made + round2(t.gross_pnl));
  }
  return { balance: round2(opened + made), reason: null };
}

/**
 * The starting and ending balance, or nulls with the reason there is no honest answer.
 *
 * The end is only known when a measured balance belongs to the range's last day. The start
 * is then that figure less the range's **GROSS** P&L — TradingView's paper account charges no
 * commission, so its balance moves by gross. TVCM's fees are what the same trading would have
 * cost for real; subtracting them as well would produce a starting balance that never
 * existed. Verified against 11 December's export: 5,261.25 − 1,768.75 = 3,492.50, which is
 * exactly what that session opened at.
 *
 * **Unless a reset falls inside**, which moves the balance by something that is not P&L at
 * all and makes the subtraction a confident lie. Then the start is null, with the reason.
 */
function balancesFor(from, to, trades, openingBalances, grossPnl, resets, endBalance) {
  // GYM-PNL-VIEW: the stored per-segment opening balance is the real source. Each edge of
  // the range is worked out from the segment it falls in, so a reset in the middle is no
  // longer a reason to give up — each side simply uses its own opening figure.
  if (openingBalances) {
    const ordered = trades.slice().sort((a, b) =>
      String(a.exit_time ?? '').localeCompare(String(b.exit_time ?? '')));
    const inRange = ordered.filter(t => {
      const d = asSessionDate(t.session_date);
      return d !== null && d >= from && d <= to;
    });
    const before = ordered.filter(t => {
      const d = asSessionDate(t.session_date);
      return d !== null && d < from;
    });
    const startSeg = inRange.length > 0 ? segmentOf(inRange[0])
      : before.length > 0 ? segmentOf(before[before.length - 1]) : 0;
    const endSeg = inRange.length > 0 ? segmentOf(inRange[inRange.length - 1]) : startSeg;
    const start = balanceAtEdge(ordered, startSeg, from, false, openingBalances);
    const end   = balanceAtEdge(ordered, endSeg, to, true, openingBalances);
    return { startingBalance: start.balance, endingBalance: end.balance,
             note: start.reason ?? end.reason ?? null };
  }
  const e = endBalance || null;
  const at = asSessionDate(e && e.sessionDate);
  // Checked BEFORE coercion: Number(null) is 0 and 0 is finite, so a journal that has never
  // been told a balance would otherwise report an ending balance of $0.00 as fact — and a
  // starting balance of minus the whole range's profit. The live check caught exactly that.
  // A real zero still gets through, because a blown account reads as zero and must say so.
  const raw = e === null ? null : e.balance;
  const absent = raw === null || raw === undefined
    || (typeof raw === 'string' && raw.trim() === '');
  const amount = absent ? NaN : Number(raw);
  if (at === null || !Number.isFinite(amount)) {
    return { startingBalance: null, endingBalance: null,
             note: 'no balance was supplied for this range, so only the P&L is known' };
  }
  if (at !== to) {
    return { startingBalance: null, endingBalance: null,
             note: `the balance supplied is as of ${at}, not the end of this range (${to})` };
  }
  const ending = round2(amount);
  if (resets.length > 0) {
    return { startingBalance: null, endingBalance: ending,
             note: `${resets.length} paper reset${resets.length === 1 ? '' : 's'} inside this `
               + 'range moved the balance without it being P&L, so the starting balance '
               + 'cannot be worked back from the end' };
  }
  return { startingBalance: round2(ending - grossPnl), endingBalance: ending, note: null };
}

module.exports = { periodPnl, daysBetween, drawdownOf, balanceAtEdge, round2 };
