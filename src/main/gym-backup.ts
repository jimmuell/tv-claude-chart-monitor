// gym-backup.ts — copies of the two files that hold Jim's trading record (GYM-BACKUP).
//
// `gym.db` is the permanent record of every closed trade, its candles, its context and its
// excursion figures. `paper-fills.json` is TVCM's ONLY copy of the fills TradingView throws
// away when the paper account is reset. Until now neither has ever had a second copy, on a
// machine that also runs a trading app that restarts several times a day.
//
// Three moments are worth a copy: once per trading day, **immediately before a paper reset**
// (the one event with no undo), and whenever Jim asks.
//
// Nothing here moves, rewrites or deletes a live file. The only deletion is retention, and
// it only ever touches folders under `backups/` that this module wrote.

import fs   from 'fs';
import path from 'path';
import type Database from 'better-sqlite3';
import { sharedModule } from './shared-require';

const stamps = sharedModule('gym-candles.js') as {
  epochToChicagoStamp: (ms: unknown) => string | null;
};
// The same 17:00 rule the rest of TVCM uses, imported rather than restated.
const sessions = sharedModule('order-history.js') as {
  sessionDateFor: (stamp: string) => string | null;
};

export const DAILY     = 'daily';
export const PRE_RESET = 'pre-reset';
export const MANUAL    = 'manual';

/** How many daily copies to keep. Pre-reset and manual ones are never pruned. */
export const KEEP_DAILY = 30;

const FOLDER      = 'backups';
const DB_NAME     = 'gym.db';
const FILLS_NAME  = 'paper-fills.json';
const META_NAME   = 'meta.json';

export interface BackupFile { name: string; bytes: number }

export interface BackupResult {
  ok: boolean;
  reason: string;
  folder: string | null;
  files: BackupFile[];
  sessionDate: string | null;
  /** Anything worth saying that is not a failure — a file that was not there, say. */
  note: string | null;
  error: string | null;
}

export interface BackupEntry {
  name: string;
  folder: string;
  reason: string;
  sessionDate: string | null;
  takenAt: number;
}

export interface GymBackupDeps {
  userDataPath: string;
  /** The live gym.db handle, or null before the record is open. */
  database: () => Database.Database | null;
  now?: () => number;
}

export class GymBackup {
  private deps: GymBackupDeps;
  private now: () => number;

  constructor(deps: GymBackupDeps) {
    this.deps = deps;
    this.now = deps.now ?? (() => Date.now());
  }

  /** Where the copies live: userData/backups. */
  get folder(): string {
    return path.join(this.deps.userDataPath, FOLDER);
  }

  /** The trading day a moment belongs to — the 17:00 rule, not midnight. */
  private sessionNow(): string | null {
    const stamp = stamps.epochToChicagoStamp(this.now());
    return stamp === null ? null : sessions.sessionDateFor(stamp);
  }

  /** "2026-12-12_1230-manual" — sortable, and it says why it was taken. */
  private folderName(reason: string): string {
    const stamp = stamps.epochToChicagoStamp(this.now()) ?? '';
    const [date, time] = stamp.split(' ');
    return `${date}_${(time ?? '').slice(0, 5).replace(':', '')}-${reason}`;
  }

  /**
   * Takes one copy now. The database is snapshotted with `VACUUM INTO`, which asks SQLite
   * for a consistent copy of a file it is still writing to — a plain file copy of an open
   * database can catch it mid-write and produce something that will not open.
   */
  backupNow(reason: string): BackupResult {
    const blank: BackupResult = { ok: false, reason, folder: null, files: [],
      sessionDate: null, note: null, error: null };
    const db = this.deps.database();
    if (!db) return { ...blank, error: 'the trade record is not open, so there is nothing to copy' };

    const dest = path.join(this.folder, this.folderName(reason));
    try {
      fs.mkdirSync(dest, { recursive: true });
      // VACUUM INTO refuses to overwrite, which is what we want: it can only ever create.
      db.prepare('VACUUM INTO ?').run(path.join(dest, DB_NAME));

      const files: BackupFile[] = [{ name: DB_NAME,
        bytes: fs.statSync(path.join(dest, DB_NAME)).size }];
      let note: string | null = null;
      const fills = path.join(this.deps.userDataPath, FILLS_NAME);
      if (fs.existsSync(fills)) {
        fs.copyFileSync(fills, path.join(dest, FILLS_NAME));
        files.push({ name: FILLS_NAME, bytes: fs.statSync(path.join(dest, FILLS_NAME)).size });
      } else {
        // Before Jim's first paper fill there is no such file. A backup that refused then
        // would be a backup that never runs.
        note = `no ${FILLS_NAME} yet — nothing to copy`;
      }

      const sessionDate = this.sessionNow();
      const meta = { reason, sessionDate, takenAt: this.now(),
                     counts: this.countsOf(db), files, note };
      fs.writeFileSync(path.join(dest, META_NAME), JSON.stringify(meta, null, 2));
      return { ok: true, reason, folder: dest, files, sessionDate, note, error: null };
    } catch (err) {
      // A half-written folder would be worse than none: it would read as a backup.
      try { fs.rmSync(dest, { recursive: true, force: true }); } catch { /* best effort */ }
      return { ...blank, error: (err as Error).message };
    }
  }

  /** What the copy holds, written beside it so a restore can be checked before it is trusted. */
  private countsOf(db: Database.Database): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const t of ['gym_trades', 'gym_setups', 'gym_trade_candles', 'gym_trade_context']) {
      try {
        counts[t] = (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
      } catch { /* a table this build does not have yet */ }
    }
    return counts;
  }

  /** Takes the day's copy if today has not had one — at the 17:00 roll or first start after. */
  backupDailyIfDue(): BackupResult | null {
    const today = this.sessionNow();
    if (today === null) return null;
    if (this.list().some(b => b.reason === DAILY && b.sessionDate === today)) return null;
    const made = this.backupNow(DAILY);
    if (made.ok) this.prune();
    return made.ok ? made : null;
  }

  /** Every copy on disk, newest first, read from the note each one carries. */
  list(): BackupEntry[] {
    let names: string[] = [];
    try { names = fs.readdirSync(this.folder); } catch { return []; }
    const out: BackupEntry[] = [];
    for (const name of names) {
      const folder = path.join(this.folder, name);
      try {
        const meta = JSON.parse(fs.readFileSync(path.join(folder, META_NAME), 'utf8'));
        out.push({ name, folder, reason: String(meta.reason ?? ''),
          sessionDate: meta.sessionDate ?? null, takenAt: Number(meta.takenAt) || 0 });
      } catch { /* not one of ours, or half-written — left alone rather than deleted */ }
    }
    return out.sort((a, b) => b.takenAt - a.takenAt);
  }

  /**
   * Deletes the daily copies beyond the newest 30. **Pre-reset and manual copies are never
   * pruned**: a pre-reset copy is the one nobody can take again, and a copy Jim asked for
   * himself is not ours to delete. Anything in the folder that is not one of ours is left
   * alone entirely. Returns how many were removed.
   */
  prune(): number {
    const daily = this.list().filter(b => b.reason === DAILY);
    let removed = 0;
    for (const old of daily.slice(KEEP_DAILY)) {
      try { fs.rmSync(old.folder, { recursive: true, force: true }); removed += 1; }
      catch { /* a copy that will not delete is not worth failing a backup over */ }
    }
    return removed;
  }
}
