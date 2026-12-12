import React, { useCallback, useEffect, useState } from 'react';
import type { SetupTagStatus } from '../shared/types';

/**
 * GYM-TAG-BUTTON — the one-click "which setup is this?" control.
 *
 * Jim trades from a treadmill over RustDesk, so the whole thing has to be one obvious click
 * and it has to say plainly which setup is applied. Two states:
 *
 *  - **a position is open** — the active setups as buttons; clicking one holds the tag and
 *    highlights it, clicking it again takes it off. The trade row does not exist until the
 *    round trip closes, so the choice is held in `gym.db` and applied then.
 *  - **flat** — it offers the last closed trade, for when he forgot at entry, and shows the
 *    tag it already carries so a wrong one can be corrected.
 *
 * It never places, modifies or cancels anything; it writes one column on one row of the
 * coaching record.
 */

const POLL_MS = 5000;

/** "14:46" from a stored "2026-12-11 14:46:17" — no zone arithmetic, it is already Chicago. */
function clockOf(stamp: string | null): string {
  const m = /\d{2}:\d{2}/.exec(stamp ?? '');
  return m ? m[0] : '';
}

export const SetupStrip: React.FC = () => {
  const [status, setStatus] = useState<SetupTagStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try { setStatus(await window.api.getSetupTagStatus()); } catch { /* the strip is a nicety */ }
  }, []);

  useEffect(() => {
    void refresh();
    const t = window.setInterval(() => { void refresh(); }, POLL_MS);
    return () => window.clearInterval(t);
  }, [refresh]);

  /** One click while the position is open: choose this setup, or un-choose it. */
  const choose = async (id: number) => {
    if (!status || busy) return;
    setBusy(true);
    const next = status.pendingSetupId === id ? null : id;
    const r = await window.api.setPendingSetupTag(next);
    setNote(r.ok ? null : r.reason);
    await refresh();
    setBusy(false);
  };

  /** One click when flat: tag (or re-tag) the trade that just closed. */
  const tagLast = async (id: number) => {
    if (!status?.lastClosed || busy) return;
    setBusy(true);
    const same = status.lastClosed.setup_id === id;
    const r = await window.api.tagClosedTrade(status.lastClosed.trade_key, same ? null : id);
    setNote(r.tagged ? null : r.reason);
    await refresh();
    setBusy(false);
  };

  if (!status || status.setups.length === 0) return null;

  const open = status.positionOpen;
  const last = status.lastClosed;
  const chosen = open ? status.pendingSetupId : (last ? last.setup_id : null);
  const onClick = open ? choose : tagLast;
  const clickable = open || !!last;

  return (
    <div className={`setup-strip${open ? ' setup-strip-open' : ''}`}>
      <span className="setup-label">Setup</span>
      {status.setups.map(s => (
        <button
          key={s.id}
          className={`setup-btn${chosen === s.id ? ' setup-btn-on' : ''}`}
          disabled={busy || !clickable}
          title={open
            ? `${s.description ?? s.name} — tags this position when it closes`
            : last
              ? `Tag the ${clockOf(last.exit_time)} trade as ${s.name}`
              : 'No trade to tag yet'}
          onClick={() => void onClick(s.id)}
        >
          {s.name}
        </button>
      ))}
      <span className="setup-state">
        {open
          ? (status.pendingSetupName
              ? `applies on close: ${status.pendingSetupName}`
              : 'position open — pick one')
          : last
            ? (last.setup_name
                ? `last ${clockOf(last.exit_time)}: ${last.setup_name}`
                : `last ${clockOf(last.exit_time)}: untagged`)
            : 'no trades yet'}
      </span>
      {note && <span className="setup-note">{note}</span>}
    </div>
  );
};

export default SetupStrip;
