import fs   from 'fs';
import path from 'path';
import { sharedModule } from './shared-require';
import type { OpeningBalanceRecord, ResolvedOpeningBalance } from '../shared/types';

const openingBalance = sharedModule('opening-balance.js');

/**
 * What each trading session opened with, kept in the app's user-data folder — one file
 * per mode, so a paper balance can never reach a live calculation.
 *
 * The decision of WHETHER to record is not made here; it lives in the pure module. Since
 * TVCM-42 the figure is AMP's own "Prev day balance", which is static for the session, so
 * there is no moment it must be caught at. This class's whole job is to remember the
 * answer, including the answer "unknown", which matters just as much — and to let a
 * better source replace a worse one, which is what repairs a session recorded the
 * TVCM-37 way without anybody editing a file.
 */
export class OpeningBalanceStore {
  private dir: string;
  private cache = new Map<'live' | 'paper', Record<string, OpeningBalanceRecord>>();
  /** Conditions already reported, so a repeating one is not logged every five seconds. */
  private said = new Set<string>();
  private log: (line: string) => void;
  /**
   * Whether a past session actually traded, from TVCM's own ledger.
   *
   * The roll guard needs it: an unchanged prev-day balance only proves AMP has not rolled
   * when the previous session MOVED the cash. Across a weekend it cannot have, and on
   * 2026-11-23 the guard therefore refused a correct figure forever (TVCM-49). Null means
   * "not known", which keeps the refusal rather than switching the guard off.
   */
  private sessionTraded: (mode: 'live' | 'paper', sessionDate: string) => boolean | null;

  constructor(userDataDir: string, log?: (line: string) => void,
              sessionTraded?: (mode: 'live' | 'paper', sessionDate: string) => boolean | null) {
    this.dir = userDataDir;
    this.log = log ?? ((l) => console.log(l));
    this.sessionTraded = sessionTraded ?? (() => null);
  }

  /** One file per mode, named so it is obvious which account it describes. */
  private fileFor(mode: 'live' | 'paper'): string {
    return path.join(this.dir, `opening-balance-${mode}.json`);
  }

  /** Every session this mode has an answer for, read from disk once and then held. */
  private all(mode: 'live' | 'paper'): Record<string, OpeningBalanceRecord> {
    if (this.cache.has(mode)) return this.cache.get(mode)!;
    let rows: Record<string, OpeningBalanceRecord> = {};
    try {
      const raw = JSON.parse(fs.readFileSync(this.fileFor(mode), 'utf8'));
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) rows = raw;
    } catch { /* none yet, or unreadable — start empty */ }
    this.cache.set(mode, rows);
    return rows;
  }

  /** What was recorded for one session, or null when it has never been seen. */
  get(mode: 'live' | 'paper', sessionDate: string): OpeningBalanceRecord | null {
    return this.all(mode)[sessionDate] ?? null;
  }

  /** Everything recorded, newest session first, for Settings and the report. */
  list(mode: 'live' | 'paper'): OpeningBalanceRecord[] {
    return Object.values(this.all(mode)).sort((a, b) => (a.sessionDate < b.sessionDate ? 1 : -1));
  }

  /** Writes a mode's answers back, leaving the other mode's file untouched. */
  private save(mode: 'live' | 'paper', rows: Record<string, OpeningBalanceRecord>): void {
    this.cache.set(mode, rows);
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(this.fileFor(mode), JSON.stringify(rows, null, 2));
    } catch (err) {
      this.log(`[opening-balance] TVCM-OB-WRITE: could not save — ${(err as Error).message}`);
    }
  }

  /**
   * Offers one feed reading to the rules. Called on every poll; writes at most once per
   * session, and logs that one line so the evening's capture is visible in the log.
   */
  observe(info: Record<string, unknown>): OpeningBalanceRecord | null {
    const mode = (info.mode === 'paper' ? 'paper' : 'live') as 'live' | 'paper';
    const sessionDate = String(info.sessionDate || '');
    if (!sessionDate) return null;
    const previous = this.previousKnown(mode, sessionDate);
    const decision = openingBalance.observeReading({
      ...info,
      existing: this.get(mode, sessionDate),
      // The primary roll evidence: AMP still reporting the PREVIOUS session's opening
      // means it has not rolled, whatever the time and however much has traded (TVCM-46).
      previousSessionOpening: previous ? Number(previous.balance) : null,
      // ...unless that session never traded, in which case unchanged is what rolled looks
      // like. Null when unknown, which leaves the refusal in place (TVCM-49).
      previousSessionTraded: previous ? this.sessionTraded(mode, previous.sessionDate) : null,
    });
    if (decision.action === 'keep') return null;
    const rows = { ...this.all(mode), [sessionDate]: decision.record };
    this.save(mode, rows);
    if (decision.action === 'record') {
      this.log(`[opening-balance] ${sessionDate} opened at $${decision.record.balance.toFixed(2)} (from AMP's own Prev day balance)`);
    } else if (decision.action === 'changed') {
      // AMP caught up. Everything inferred from the old figure is now suspect, which is
      // why the change is loud and dated rather than a silent overwrite (TVCM-43).
      this.log(`[opening-balance] ${openingBalance.CHANGED_CODE}: ${sessionDate} opening balance moved from `
        + `$${Number(decision.previousBalance).toFixed(2)} to $${decision.record.balance.toFixed(2)} — `
        + 'anything solved from the old figure is flagged for review');
    } else if (decision.code === openingBalance.NOT_ROLLED_CODE) {
      this.logOnce(`${sessionDate}:not-rolled`,
        `[opening-balance] ${openingBalance.NOT_ROLLED_CODE}: ${sessionDate} — ${decision.record.reason}; `
        + 'not recording until it does, and no price will be solved until then');
    } else {
      this.logOnce(`${sessionDate}:unknown`,
        `[opening-balance] TVCM-OB-UNKNOWN: ${sessionDate} — ${decision.record.reason}; the missing-fill banner will ask for a price instead of solving one`);
    }
    return decision.record;
  }

  /**
   * The opening balance of the most recent settled session BEFORE this one, which is the
   * figure AMP is still showing until it rolls. Null when there is no such record.
   */
  previousOpening(mode: 'live' | 'paper', sessionDate: string): number | null {
    const rec = this.previousKnown(mode, sessionDate);
    return rec ? Number(rec.balance) : null;
  }

  /** The same record rather than just its number, so its session date is available too. */
  private previousKnown(mode: 'live' | 'paper', sessionDate: string): OpeningBalanceRecord | null {
    const earlier = Object.values(this.all(mode))
      .filter(r => r && r.known && r.sessionDate < sessionDate && Number.isFinite(Number(r.balance)))
      .sort((a, b) => (a.sessionDate < b.sessionDate ? 1 : -1));
    return earlier.length > 0 ? earlier[0] : null;
  }

  /** Every known opening balance for a mode as a plain map, for the AMP-net formula. */
  balances(mode: 'live' | 'paper'): Record<string, number | null> {
    const out: Record<string, number | null> = {};
    for (const r of Object.values(this.all(mode))) {
      out[r.sessionDate] = r && r.known && Number.isFinite(Number(r.balance)) ? Number(r.balance) : null;
    }
    return out;
  }

  /** Says a repeating condition once, so a 5-second poll cannot flood the log. */
  private logOnce(key: string, line: string): void {
    if (this.said.has(key)) return;
    this.said.add(key);
    this.log(line);
  }

  /** When a session's opening balance last moved, for re-validating what was solved from it. */
  changedAt(mode: 'live' | 'paper', sessionDate: string): number | null {
    const rec = this.get(mode, sessionDate) as (OpeningBalanceRecord & { changedAt?: number | null }) | null;
    return rec && rec.changedAt ? Number(rec.changedAt) : null;
  }

  /** The balance to use for a session, and where it came from. Never a guess. */
  resolve(mode: 'live' | 'paper', sessionDate: string,
          override: { sessionDate: string; balance: number } | null,
          legacy: number | null): ResolvedOpeningBalance {
    return openingBalance.resolveOpeningBalance({
      sessionDate, record: this.get(mode, sessionDate), override, legacy,
    });
  }
}
