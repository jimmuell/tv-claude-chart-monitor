'use strict';

/**
 * May TVCM be restarted right now?
 *
 * The gate exists because on 2026-11-17 TVCM was relaunched with 5 open contracts —
 * "flat" had been checked by reading a number and deciding it looked fine. A quit that
 * depends on a process exiting zero cannot be talked out of (TVCM-47 §6.5).
 *
 * **TVCM-56 widens it to the paper broker.** It only ever passed on AMP Live, so while
 * Jim practises on Paper Trading the app could never be updated at all — v0.2.7 merged
 * and could not load. What the gate protects is the monitoring of REAL money, and a
 * sixty-second gap while flat on a paper account risks nothing. So paper passes too,
 * **only when flat**, and everything it refused before it still refuses: either broker
 * with a position open, Bar Replay, no broker, an unknown broker, unreadable positions.
 * AMP's behaviour is unchanged.
 *
 * The decision is a pure function so every case can be tested without a CDP connection
 * and without restarting anything. `scripts/check-flat.js` is the thin shell that reads
 * TradingView and turns this into an exit code.
 */

const { sumPositionQty } = require('./live-feed.js');

/** The brokers a restart is allowed on. Replay is not an account; nothing else is known. */
const RESTARTABLE_BROKERS = ['amp', 'paper'];

/** What each one is called when the gate says which it saw. */
const BROKER_LABEL = { amp: 'AMP Live (real money)', paper: 'Paper Trading' };

/** A refusal, shaped like a decision so callers never have to branch on which they got. */
function no(reason, detail, broker) {
  return { ok: false, broker: broker ?? null, openQty: null, reason, detail: detail || null, message: null };
}

/**
 * Decides from one payload of the shape the live-feed page expression ships.
 *
 * Returns `{ ok, broker, openQty, reason, detail, message }`. Everything it cannot
 * establish is a refusal: "I could not tell" and "you are flat" must never share an
 * answer, which is the trap TVCM-36 found when `Number(null)` read as zero.
 */
function decide(payload) {
  if (!payload || typeof payload !== 'object') return no('TradingView returned nothing readable');
  if (payload.error) return no(`TradingView reported ${payload.error}`, payload.message);

  // 1. The broker, by exact match against the two that are accounts.
  const brokerId = payload.brokerId;
  if (brokerId === null || brokerId === undefined || brokerId === '') {
    return no('no broker is connected in TradingView',
      'Connect AMP Live or Paper Trading before TVCM is restarted.');
  }
  if (!RESTARTABLE_BROKERS.includes(brokerId)) {
    const why = brokerId === 'replaybroker'
      ? 'Bar Replay is not an account — leave replay before restarting.'
      : 'TVCM restarts only on AMP Live or Paper Trading.';
    return no(`_brokerId is "${brokerId}", which is not an account TVCM may restart on`, why, brokerId);
  }

  // 2. The position, from the broker's own answer.
  if (payload.positionsAvailable === false || !Array.isArray(payload.positions)) {
    return no('positions() gave no answer, so "flat" cannot be established',
      'A quantity nobody reported is not a quantity of zero.', brokerId);
  }
  // An OPEN row whose direction cannot be read is refused rather than guessed at as a
  // long; a FLAT row legitimately has no side (TVCM-53, TVCM-54).
  const unreadable = payload.positions.filter(Boolean).find(
    p => Number(p.qty) !== 0 && !Number.isFinite(Number(p.side)));
  if (unreadable) {
    return no('a position is open but its direction could not be read',
      `${unreadable.symbol || 'a symbol'} has qty ${unreadable.qty} and no usable side.`, brokerId);
  }

  const qty = sumPositionQty(payload.positions);
  if (qty === null || !Number.isFinite(Number(qty))) {
    return no('the open quantity could not be read', null, brokerId);
  }
  if (Number(qty) !== 0) {
    const detail = payload.positions.filter(Boolean)
      .filter(p => Number(p.qty) !== 0)
      .map(p => `${p.symbol} ${Number(p.side) < 0 ? '-' : '+'}${Math.abs(Number(p.qty))}`)
      .join(', ');
    return no(`the account is NOT flat — open quantity ${Number(qty) > 0 ? '+' : ''}${qty}`,
      detail || 'close the position before restarting.', brokerId);
  }

  return {
    ok: true, broker: brokerId, openQty: 0, reason: null, detail: null,
    message: `${BROKER_LABEL[brokerId] || brokerId}, account ${payload.account ?? '?'}, open quantity 0.`,
  };
}

module.exports = { RESTARTABLE_BROKERS, BROKER_LABEL, decide };
