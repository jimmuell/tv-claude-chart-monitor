import React, { useCallback, useEffect, useState } from 'react';
import type { GymPeriodPnl, GymSegmentBalance, GymHabits, GymHabitTrade } from '../shared/types';

// GYM-PNL-TIDY: this tab is now the only place the paper period's days are chosen, so its
// choice has to outlive a trip to another tab — which unmounts this component.
import * as range from '../shared/pnl-range.mjs';

/**
 * GYM-PNL-VIEW — the paper account's money for any period.
 *
 * Everything on this screen comes from one read of `getPeriodPnl`; nothing is recomputed
 * here. In particular the window never works out which trading day it is — the 17:00 rule
 * lives in the main process and is asked for, because three past defects came from one rule
 * written twice.
 *
 * **The balance line is load-bearing.** TradingView's paper account charges no commission,
 * so its balance moves by GROSS. A reader who sees start + net = end will think the table is
 * wrong, so the sentence under the balances says which figure moves them. When a segment has
 * no opening balance the screen says so and offers an input — it never guesses one.
 */

type RangeKey = 'today' | 'week' | 'month' | 'custom';

/** Money as Jim reads it: $1,234.56, or -$12.34, or an em dash when nobody knows. */
function money(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  const s = `$${Math.abs(n).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
  return n < 0 ? `-${s}` : s;
}

/** "14:46" off a stored "2026-12-11 14:46:17" — already Chicago, so no conversion. */
function clockOf(stamp: string | null): string {
  const m = /(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})/.exec(stamp ?? '');
  return m ? `${m[1]} ${m[2]}` : '';
}

/** `n` days before a YYYY-MM-DD, without going anywhere near a timezone. */
function shiftDay(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

/** The Monday of the trading day's week — plain calendar grouping, not the session rule. */
function weekStart(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();   // 0 Sun .. 6 Sat
  return shiftDay(date, -((dow + 6) % 7));
}

/** Where the tab's own range is kept; absent in a private window, which is not an error. */
function rangeStore(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

/** The from/to a named range means, given which trading day it is now. */
function rangeFor(key: RangeKey, today: string, custom: { from: string; to: string }) {
  if (key === 'today')  return { from: today, to: today };
  if (key === 'week')   return { from: weekStart(today), to: today };
  if (key === 'month')  return { from: `${today.slice(0, 7)}-01`, to: today };
  return custom;
}

export const PaperPeriod: React.FC = () => {
  // The remembered choice is read once, before anything is fetched, so a tab switch comes
  // back to the same days rather than snapping to Today.
  const remembered = range.readTabRange(rangeStore(), 'paper', { key: 'today', from: '', to: '' });
  const [today, setToday] = useState<string | null>(null);
  const [key, setKey] = useState<RangeKey>(remembered.key as RangeKey);
  const [custom, setCustom] = useState({ from: remembered.from, to: remembered.to });
  const [data, setData] = useState<GymPeriodPnl | null>(null);
  const [balances, setBalances] = useState<GymSegmentBalance[]>([]);
  const [entry, setEntry] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const [habits, setHabits] = useState<GymHabits | null>(null);
  const [openFlag, setOpenFlag] = useState<string | null>(null);
  const [flagTrades, setFlagTrades] = useState<GymHabitTrade[]>([]);
  const [exported, setExported] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    void window.pnlApi.getTradingDay().then((d) => {
      setToday(d);
      // Only seed the custom dates when nothing was remembered — otherwise the week-ago
      // default would quietly overwrite the dates Jim actually typed.
      if (d && !(remembered.from && remembered.to)) setCustom({ from: shiftDay(d, -6), to: d });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Keeps this tab's choice for the next time it is opened. */
  useEffect(() => {
    range.writeTabRange(rangeStore(), 'paper', { key, from: custom.from, to: custom.to });
  }, [key, custom]);

  const load = useCallback(async (from: string, to: string) => {
    if (!from || !to) return;
    setData(await window.pnlApi.getPeriodPnl(from, to));
    setBalances(await window.pnlApi.getSegmentBalances());
    // GYM-FLAGS-VIEW: the habit totals for the same range, already worded in main.
    setHabits(await window.pnlApi.getHabits(from, to));
    setOpenFlag(null);
    setFlagTrades([]);
  }, []);

  useEffect(() => {
    if (!today) return;
    const r = rangeFor(key, today, custom);
    void load(r.from, r.to);
  }, [today, key, custom, load]);

  /** Records what a segment opened with — the only way a balance is ever known. */
  const saveBalance = async () => {
    const segment = data?.segments[0]?.segment ?? 0;
    const r = await window.pnlApi.setSegmentBalance(segment, Number(entry));
    setNote(r.ok ? null : r.reason);
    if (r.ok) { setEntry(''); const x = rangeFor(key, today ?? '', custom); await load(x.from, x.to); }
  };

  /** GYM-REPORT-PDF: prints this exact period for paper, and says how long it took. */
  const exportPdf = async () => {
    if (!data?.ok || exporting) return;
    setExporting(true);
    setExported(null);
    const r = await window.pnlApi.exportPeriodPdf(String(data.from), String(data.to));
    setExported(r.ok
      ? `Printed ${r.pages} page${r.pages === 1 ? '' : 's'} in ${(r.tookMs / 1000).toFixed(1)}s to ${r.filePath}`
      : `Not printed — ${r.error}`);
    setExporting(false);
  };

  /** GYM-REPORT-XLSX: writes this exact period to ~/Documents/TradingGYM Reports. */
  const exportXlsx = async () => {
    if (!data?.ok || exporting) return;
    setExporting(true);
    setExported(null);
    const r = await window.pnlApi.exportPeriodXlsx(String(data.from), String(data.to));
    setExported(r.ok ? `Saved ${r.tradeRows} trades to ${r.filePath}` : `Not saved — ${r.error}`);
    setExporting(false);
  };

  /** Opens one habit row to the trades behind it, or closes it again. */
  const toggleFlag = async (flag: string) => {
    if (!data?.ok) return;
    if (openFlag === flag) { setOpenFlag(null); setFlagTrades([]); return; }
    setOpenFlag(flag);
    setFlagTrades(await window.pnlApi.getHabitTrades(flag, String(data.from), String(data.to)));
  };

  if (!today) return <div className="period-empty">Reading the trading day…</div>;
  if (!data) return <div className="period-empty">Loading…</div>;
  if (!data.ok) return <div className="period-empty">{data.error}</div>;

  const d = data;
  const seeded = balances.find(b => b.source === 'seeded');

  return (
    <div className="period">
      <nav className="period-ranges">
        {([['today', 'Today'], ['week', 'This week'], ['month', 'This month'],
           ['custom', 'Custom']] as Array<[RangeKey, string]>).map(([k, label]) => (
          <button key={k} className={`period-range${key === k ? ' active' : ''}`}
                  onClick={() => setKey(k)}>{label}</button>
        ))}
        {key === 'custom' && (
          <span className="period-custom">
            <input type="date" value={custom.from}
                   onChange={(e) => setCustom(c => ({ ...c, from: e.target.value }))} />
            <span className="period-to">to</span>
            <input type="date" value={custom.to}
                   onChange={(e) => setCustom(c => ({ ...c, to: e.target.value }))} />
          </span>
        )}
        <span className="period-span">{d.from} → {d.to} · {d.tradedDays} trading day
          {d.tradedDays === 1 ? '' : 's'} with trades</span>
        <button className="period-export" onClick={() => void exportXlsx()} disabled={exporting}
                title="Save this period as a spreadsheet in Documents/TradingGYM Reports">
          {exporting ? 'Saving…' : 'Export spreadsheet'}
        </button>
        <button className="period-export" onClick={() => void exportPdf()} disabled={exporting}
                title="Print this period as a PDF in Documents/TradingGYM Reports">
          {exporting ? 'Working…' : 'Print PDF'}
        </button>
      </nav>

      {exported && <p className="period-exported">{exported}</p>}

      <section className="period-cards">
        <div className="period-card">
          <span className="period-card-label">Starting balance</span>
          <span className="period-card-value">{money(d.startingBalance)}</span>
        </div>
        <div className="period-card">
          <span className="period-card-label">Ending balance</span>
          <span className="period-card-value">{money(d.endingBalance)}</span>
        </div>
        <div className="period-card">
          <span className="period-card-label">Gross P&amp;L</span>
          <span className={`period-card-value ${d.grossPnl < 0 ? 'neg' : 'pos'}`}>{money(d.grossPnl)}</span>
        </div>
        <div className="period-card">
          <span className="period-card-label">Fees</span>
          <span className="period-card-value">{money(d.fees)}</span>
        </div>
        <div className="period-card">
          <span className="period-card-label">Net P&amp;L</span>
          <span className={`period-card-value ${d.netPnl < 0 ? 'neg' : 'pos'}`}>{money(d.netPnl)}</span>
        </div>
      </section>

      {/* Chat's rule: this line always prints, because start + net = end does NOT hold. */}
      <p className="period-basis">
        Paper balance moves by gross P&amp;L; fees are shown separately.
        {seeded && ` Segment ${seeded.segment} opening balance ${money(seeded.opening_balance)} (assumed).`}
      </p>

      {d.balanceNote && (
        <div className="period-unknown">
          <span>{d.balanceNote}</span>
          <span className="period-entry">
            <input type="number" step="0.01" placeholder="starting balance"
                   value={entry} onChange={(e) => setEntry(e.target.value)} />
            <button onClick={() => void saveBalance()} disabled={entry.trim() === ''}>Set</button>
          </span>
          {note && <span className="period-note-bad">{note}</span>}
        </div>
      )}

      <section className="period-facts">
        <div><span>Trades</span><b>{d.tradeCount}</b></div>
        <div><span>Round trips</span><b>{d.roundTrips}</b></div>
        <div><span>Contracts</span><b>{d.contracts}</b></div>
        <div><span>Contract-sides</span><b>{d.contractSides}</b></div>
        <div><span>Blow-outs / resets</span><b>{d.blowOuts}</b></div>
      </section>

      <section className="period-facts">
        <div><span>Largest win</span><b className="pos">{d.largestWin ? money(d.largestWin.netPnl) : '—'}</b>
          <i>{d.largestWin ? `${clockOf(d.largestWin.exitTime)} · ${d.largestWin.side} ${d.largestWin.contracts}` : 'no winning trade'}</i></div>
        <div><span>Largest loss</span><b className="neg">{d.largestLoss ? money(d.largestLoss.netPnl) : '—'}</b>
          <i>{d.largestLoss ? `${clockOf(d.largestLoss.exitTime)} · ${d.largestLoss.side} ${d.largestLoss.contracts}` : 'no losing trade'}</i></div>
        <div><span>Biggest drop from a peak</span><b className="neg">{money(d.maxDrawdown.amount)}</b>
          <i>{d.maxDrawdown.amount > 0
            ? `${money(d.maxDrawdown.peak)} at ${clockOf(d.maxDrawdown.peakAt)} → ${money(d.maxDrawdown.trough)} at ${clockOf(d.maxDrawdown.troughAt)}`
            : 'it never gave anything back'}</i></div>
      </section>

      {d.resets.length > 0 && (
        <section className="period-resets">
          <h3>Account resets</h3>
          {d.resets.map((r, i) => (
            <div key={i}>
              <b>{r.sessionDate}</b> fell to {money(r.balanceBefore)}, restarted at {money(r.balanceAfter)}
              {r.lostFillCount ? ` · ${r.lostFillCount} fills vanished` : ''}
              {r.note ? ` · ${r.note}` : ''}
            </div>
          ))}
        </section>
      )}

      {habits && (
        <section className="habits">
          <h3>Costly habits</h3>
          {habits.rows.length === 0
            ? <p className="habits-none">No costly habits flagged in this period</p>
            : habits.rows.map(row => (
              <div key={row.flag} className="habits-row">
                <button className="habits-head" onClick={() => void toggleFlag(row.flag)}
                        aria-expanded={openFlag === row.flag}>
                  <span className="habits-caret">{openFlag === row.flag ? '▾' : '▸'}</span>
                  <span className="habits-label">{row.label}</span>
                  <span className="habits-count">{row.tradesText}</span>
                  <span className="habits-cost">{row.costText}</span>
                </button>
                {openFlag === row.flag && (
                  <table className="habits-trades">
                    <thead><tr><th>Exit</th><th>Side</th><th className="r">Qty</th>
                      <th className="r">Net</th><th className="r">Cost</th></tr></thead>
                    <tbody>
                      {flagTrades.map(t => (
                        <tr key={t.trade_key}>
                          <td>{String(t.exit_time ?? '').slice(0, 16)}</td>
                          <td>{t.side}</td>
                          <td className="r">{t.contracts}</td>
                          <td className={`r ${Number(t.net_pnl) < 0 ? 'neg' : 'pos'}`}>
                            {money(t.net_pnl)}</td>
                          <td className="r">{money(t.cost_usd)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            ))}
          <p className="habits-note">{habits.note}</p>
        </section>
      )}

      <table className="period-days">
        <thead>
          <tr><th>Trading day</th><th>Trades</th><th>Contracts</th>
              <th>Gross</th><th>Fees</th><th>Net</th></tr>
        </thead>
        <tbody>
          {d.days.map(day => (
            <tr key={day.sessionDate} className={day.traded ? '' : 'quiet'}>
              <td>{day.sessionDate}{day.resets ? ` · reset ×${day.resets}` : ''}</td>
              <td>{day.traded ? day.tradeCount : '—'}</td>
              <td>{day.traded ? day.contracts : '—'}</td>
              <td className={day.grossPnl < 0 ? 'neg' : day.grossPnl > 0 ? 'pos' : ''}>
                {day.traded ? money(day.grossPnl) : '—'}</td>
              <td>{day.traded ? money(day.fees) : '—'}</td>
              <td className={day.netPnl < 0 ? 'neg' : day.netPnl > 0 ? 'pos' : ''}>
                {day.traded ? money(day.netPnl) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

export default PaperPeriod;
