import fs   from 'fs';
import path from 'path';
import { sharedModule } from './shared-require';
import type { DailyLedgerEntry, SessionListItem } from '../shared/types';

const ledger = sharedModule('daily-ledger.js');

/**
 * Where the daily ledger lives: one file per mode in the app's user-data folder, so a
 * paper day can never be read into a live reconciliation.
 *
 * The decisions — whether a day may be recorded as priced, what AMP's own net is, whether
 * the two agree — all live in the pure module. This class remembers answers and nothing
 * else, including the answer "not priced", which is the one worth remembering most:
 * TVCM-48's 11-19 fault was silent precisely because nothing wrote down that a day had
 * not been seen whole.
 *
 * A day is written ONCE as priced. A day already recorded as priced is never overwritten
 * by a later reading, because the later reading has a smaller window and can only be
 * worse. A day recorded as NOT priced may be upgraded if the feed later turns out to
 * cover it from its first row — strictly better, and it cannot go the other way.
 */
export class DailyLedgerStore {
  private dir: string;
  private cache = new Map<'live' | 'paper', Record<string, DailyLedgerEntry>>();
  /** Codes already reported, so a 5-second poll cannot flood the log. */
  private said = new Set<string>();
  private log: (line: string) => void;

  constructor(userDataDir: string, log?: (line: string) => void) {
    this.dir = userDataDir;
    this.log = log ?? ((l) => console.log(l));
  }

  /** One file per mode, named so it is obvious which account it describes. */
  private fileFor(mode: 'live' | 'paper'): string {
    return path.join(this.dir, `daily-ledger-${mode}.json`);
  }

  /** Every day this mode has an answer for, read from disk once and then held. */
  private all(mode: 'live' | 'paper'): Record<string, DailyLedgerEntry> {
    if (this.cache.has(mode)) return this.cache.get(mode)!;
    let rows: Record<string, DailyLedgerEntry> = {};
    try {
      const raw = JSON.parse(fs.readFileSync(this.fileFor(mode), 'utf8'));
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) rows = raw;
    } catch { /* none yet, or unreadable — start empty */ }
    this.cache.set(mode, rows);
    return rows;
  }

  /** What was recorded for one day, or null when it has never been written. */
  get(mode: 'live' | 'paper', sessionDate: string): DailyLedgerEntry | null {
    return this.all(mode)[sessionDate] ?? null;
  }

  /** Every recorded day, newest first. */
  list(mode: 'live' | 'paper'): DailyLedgerEntry[] {
    return Object.values(this.all(mode)).sort((a, b) => (a.sessionDate < b.sessionDate ? 1 : -1));
  }

  /** Writes a mode's days back, leaving the other mode's file untouched. */
  private save(mode: 'live' | 'paper', rows: Record<string, DailyLedgerEntry>): void {
    this.cache.set(mode, rows);
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(this.fileFor(mode), JSON.stringify(rows, null, 2));
    } catch (err) {
      this.log(`[daily-ledger] TVCM-LEDGER-WRITE: could not save — ${(err as Error).message}`);
    }
  }

  /** Puts one entry on record, replacing whatever was there. Used by the back-fill. */
  put(mode: 'live' | 'paper', entry: DailyLedgerEntry): void {
    this.save(mode, { ...this.all(mode), [entry.sessionDate]: entry });
  }

  /**
   * Offers a completed session for recording. Returns the entry written, or null when
   * there was nothing to write — which is the normal case on all but one poll a day.
   */
  record(mode: 'live' | 'paper', input: {
    sessionDate: string;
    session: unknown | null;
    pricedFromFirstRow: boolean;
    reason?: string | null;
    savedAt: number;
    source?: string;
  }): DailyLedgerEntry | null {
    const existing = this.get(mode, input.sessionDate);
    // A day already priced is final: a later reading has a smaller window and can only
    // be worse. A day recorded as NOT priced may still be upgraded.
    if (existing && existing.priced && existing.status !== ledger.STATUS.NO_TRADING) return null;
    if (existing && !existing.priced && !input.pricedFromFirstRow) return null;
    if (existing && existing.status === ledger.STATUS.NO_TRADING
        && !(input.session && Number((input.session as any).contractSides) > 0)) return null;

    const entry = ledger.entryFor(input) as DailyLedgerEntry;
    this.put(mode, entry);
    if (entry.priced && entry.status !== ledger.STATUS.NO_TRADING) {
      this.log(`[daily-ledger] ${entry.sessionDate} recorded: net $${Number(entry.netPnl).toFixed(2)}, `
        + `gross $${Number(entry.grossPnl).toFixed(2)}, fees $${Number(entry.fees).toFixed(2)}, `
        + `${entry.contractSides} sides, open at end ${entry.openPositionAtEnd}`);
    } else if (!entry.priced) {
      this.logOnce(`${entry.sessionDate}:not-priced`,
        `[daily-ledger] ${entry.sessionDate} NOT priced — ${entry.reason}`);
    }
    return entry;
  }

  /**
   * Re-reconciles every recorded day against the opening balances now on record, and
   * returns the days whose figures disagree.
   *
   * Run on every opening-balance capture rather than once at the roll: a morning that was
   * missed and recorded late must reconcile the day it unlocks, and the only thing that
   * knows a morning has landed is this running again.
   */
  reconcileAll(mode: 'live' | 'paper', openings: Record<string, number | null>): DailyLedgerEntry[] {
    const rows = this.all(mode);
    const next: Record<string, DailyLedgerEntry> = {};
    let changed = false;
    const flagged: DailyLedgerEntry[] = [];
    for (const [date, entry] of Object.entries(rows)) {
      const amp = ledger.ampNetFor(openings, date);
      const merged = ledger.reconcile(entry, amp) as DailyLedgerEntry;
      next[date] = merged;
      if (JSON.stringify(merged) !== JSON.stringify(entry)) changed = true;
      if (merged.code) flagged.push(merged);
    }
    if (changed) this.save(mode, next);
    for (const f of flagged) {
      this.logOnce(`${f.sessionDate}:differs`,
        `[daily-ledger] ${ledger.DIFFERS_CODE}: ${f.sessionDate} — ${ledger.entryText(f)}`);
    }
    return flagged;
  }

  /** The Past-days rows: the ledger where it has a day, the export for the rest. */
  dayList(mode: 'live' | 'paper', exportList: SessionListItem[]): SessionListItem[] {
    return ledger.mergeDayList(this.list(mode), exportList) as SessionListItem[];
  }

  /** Says a repeating condition once, so a 5-second poll cannot flood the log. */
  private logOnce(key: string, line: string): void {
    if (this.said.has(key)) return;
    this.said.add(key);
    this.log(line);
  }
}
