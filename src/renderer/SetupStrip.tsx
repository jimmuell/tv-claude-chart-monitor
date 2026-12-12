import React, { useCallback, useEffect, useState } from 'react';
import type { SetupTagStatus } from '../shared/types';
import * as view from '../shared/gym-strip-view.mjs';

/**
 * GYM-STRIP-SHOW — the strip SHOWS the last trade's setup and critique. It asks nothing.
 *
 * Jim will not click a Setup button, so prompts 89 and 90 made the app work the setup out
 * from the chart and write a critique from facts. This renders that: while a position is
 * open it says the setup will be named when the trade closes; when flat it shows the last
 * trade — time, side, net, the setup in plain words — with the verdict under it and the
 * full supports/against lists behind one click on the row.
 *
 * **Every wording decision is in `gym-strip-view.js`**, which is pure and tested. This file
 * renders what that returns and holds one piece of state: whether the row is open.
 */

const POLL_MS = 5000;

export const SetupStrip: React.FC = () => {
  const [status, setStatus] = useState<SetupTagStatus | null>(null);
  const [open, setOpen] = useState(false);

  const refresh = useCallback(async () => {
    try { setStatus(await window.api.getSetupTagStatus()); } catch { /* the strip is a nicety */ }
  }, []);

  useEffect(() => {
    void refresh();
    const t = window.setInterval(() => { void refresh(); }, POLL_MS);
    return () => window.clearInterval(t);
  }, [refresh]);

  if (!status) return null;
  const v = view.stripView(status);

  return (
    <div className={`setup-strip setup-${v.tone}${v.mode === view.IN_TRADE ? ' setup-strip-open' : ''}`}>
      <button
        className="setup-row"
        disabled={!v.expandable}
        aria-expanded={v.expandable ? open : undefined}
        title={v.expandable ? 'Show what was for and against this trade' : undefined}
        onClick={() => setOpen(o => !o)}
      >
        <span className="setup-label">Setup</span>
        <span className="setup-headline">{v.headline}</span>
        {v.detail && <span className="setup-verdict">{v.detail}</span>}
        {v.expandable && <span className="setup-caret">{open ? '▾' : '▸'}</span>}
      </button>

      {open && v.expandable && (
        <div className="setup-detail">
          {v.supports.length > 0 && (
            <div className="setup-list setup-for">
              <h4>For it</h4>
              <ul>{v.supports.map((line: string, i: number) => <li key={i}>{line}</li>)}</ul>
            </div>
          )}
          {v.against.length > 0 && (
            <div className="setup-list setup-against">
              <h4>Against it</h4>
              <ul>{v.against.map((line: string, i: number) => <li key={i}>{line}</li>)}</ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default SetupStrip;
