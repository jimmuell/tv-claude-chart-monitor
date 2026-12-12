import fs   from 'fs';
import path from 'path';
import { sharedModule } from './shared-require';

const paperJournal = sharedModule('paper-journal.js');

/** Where the journal lives. One file, because there is only ever one paper account. */
const FILE_NAME = 'paper-fills.json';

/**
 * TVCM's own copy of every paper fill, on disk, so TradingView's "reset paper account"
 * cannot erase the day.
 *
 * **This class is paper-only and says so twice.** Every public method takes the mode and
 * refuses anything but `'paper'`, and the reader only constructs a call to it inside its
 * own paper branch. Live mode never reads or writes `paper-fills.json` — there is a test
 * that asserts the file is not even touched during a live read, because "it happens not
 * to be called" is a weaker claim than "it refuses".
 *
 * The decisions — what counts as a reset, how segments are priced — all live in the pure
 * module. This remembers answers and nothing else.
 */
export class PaperJournalStore {
  private dir: string;
  private cache: Record<string, unknown> | null = null;
  private log: (line: string) => void;
  private beforeReset: ((reset: Record<string, unknown>) => void) | null;

  constructor(userDataDir: string, log?: (line: string) => void,
              beforeReset?: (reset: Record<string, unknown>) => void) {
    this.dir = userDataDir;
    this.log = log ?? ((l) => console.log(l));
    // GYM-BACKUP: called while the journal on disk is still the pre-reset one.
    this.beforeReset = beforeReset ?? null;
  }

  /** The journal file's full path. */
  private file(): string {
    return path.join(this.dir, FILE_NAME);
  }

  /** The one guard every entry point goes through: paper, or nothing happens at all. */
  private isPaper(mode: 'live' | 'paper'): boolean {
    return mode === 'paper';
  }

  /** The journal as it stands, read from disk once and then held. Empty in live mode. */
  get(mode: 'live' | 'paper'): Record<string, unknown> {
    if (!this.isPaper(mode)) return paperJournal.emptyJournal(null);
    if (this.cache) return this.cache;
    let raw: unknown = null;
    try {
      raw = JSON.parse(fs.readFileSync(this.file(), 'utf8'));
    } catch { /* none yet, or unreadable — a fresh journal is the right answer */ }
    this.cache = paperJournal.normalise(raw, null);
    return this.cache!;
  }

  /** Writes the journal back. Refuses in live mode, so the file cannot be touched. */
  private save(mode: 'live' | 'paper', journal: Record<string, unknown>): void {
    if (!this.isPaper(mode)) return;
    this.cache = journal;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(this.file(), JSON.stringify(journal, null, 2));
    } catch (err) {
      this.log(`[paper-journal] TVCM-PAPER-WRITE: could not save — ${(err as Error).message}`);
    }
  }

  /**
   * Offers one paper reading. Returns the reset it saw, or null — which is every poll
   * but the one. Writes only when something actually changed, so a 5-second poll does
   * not rewrite the file twelve times a minute.
   */
  observe(mode: 'live' | 'paper', input: Record<string, unknown>): Record<string, unknown> | null {
    if (!this.isPaper(mode)) return null;
    const out = paperJournal.observe(this.get(mode), input);
    // GYM-BACKUP: a paper reset is the one event with no undo, so the copy is taken here —
    // BEFORE the write below replaces what is on disk. A backup that fails must never cost
    // Jim the record it was protecting, so it cannot stop the reset being recorded.
    if (out.reset && this.beforeReset) {
      try { this.beforeReset(out.reset as Record<string, unknown>); }
      catch (err) { this.log(`[paper-journal] backup before reset failed — ${(err as Error).message}`); }
    }
    if (out.added > 0 || out.reset || out.accountChanged) this.save(mode, out.journal);
    if (out.accountChanged) {
      this.log('[paper-journal] the paper account changed — the journal starts again under the new id');
    }
    if (out.reset) {
      const lost = out.reset.lostFillCount;
      const open = Number(out.reset.openQtyAtReset) || 0;
      this.log(`[paper-journal] ${paperJournal.RESET_CODE}: TradingView's paper account was reset — `
        + `${lost} fill${lost === 1 ? '' : 's'} vanished from allExecutions()`
        + (open === 0 ? '' : `, ending a position of ${open > 0 ? '+' : ''}${open}`)
        + '. They are kept here; the day is totalled across the reset.');
    }
    return out.reset ?? null;
  }

  /** One session priced across every segment, or an empty answer in live mode. */
  priceSession(mode: 'live' | 'paper', sessionDate: string,
               opts: Record<string, unknown>): Record<string, unknown> {
    if (!this.isPaper(mode)) {
      return { sessionDate, segments: [], endedByReset: [], resets: [],
               total: { sessionDate, grossPnl: 0, fees: 0, netPnl: 0, contractSides: 0,
                        fillCount: 0, buys: 0, sells: 0, openPositionAtEnd: 0 } };
    }
    return paperJournal.priceSession(this.get(mode), sessionDate, opts);
  }

  /**
   * Every session in the journal, in the engine's own shape, with each segment priced
   * separately and summed. This is what the reader prices paper mode from. Live mode
   * gets an empty result rather than an exception, so a mode flip cannot throw.
   */
  priceAll(mode: 'live' | 'paper', opts: Record<string, unknown>): Record<string, unknown> {
    if (!this.isPaper(mode)) {
      return { sessions: [], trades: [], fills: [], skipped: [], replaced: [], errors: [], warning: null };
    }
    return paperJournal.priceAll(this.get(mode), opts);
  }

  /** Every session the journal holds anything for, newest first. */
  sessions(mode: 'live' | 'paper'): string[] {
    if (!this.isPaper(mode)) return [];
    return paperJournal.sessionsInJournal(this.get(mode));
  }

  /** "Paper account reset at 1:42 PM CT" — one line per reset in a session. */
  resetLines(mode: 'live' | 'paper', sessionDate: string): string[] {
    if (!this.isPaper(mode)) return [];
    return paperJournal.resetLines(this.get(mode), sessionDate);
  }

  /**
   * Jim's own way to start over: empties the journal, keeping only the account id.
   * Refuses in live mode. Returns false when nothing was done.
   */
  startFresh(mode: 'live' | 'paper'): boolean {
    if (!this.isPaper(mode)) return false;
    this.save(mode, paperJournal.startFresh(this.get(mode)));
    this.log('[paper-journal] the paper journal was emptied at Jim’s request');
    return true;
  }
}
