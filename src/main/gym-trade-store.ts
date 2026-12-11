// gym-trade-store.ts — the permanent record of every closed paper trade (GYM-TRADE-STORE).
//
// **Its own file, not trades.db.** `trade-store.ts` owns `trades` and `trade_lessons` for
// the order path, and its migration is destructive by design: when SCHEMA_VERSION moves it
// logs "dropping and recreating" and drops the table. It also keeps one shared
// `PRAGMA user_version`, so a record kept beside it would have its survival decided by a
// constant in someone else's file. A record that every later TradingGYM feature hangs off
// — setup tags, candle snapshots, reports, the ready-for-live scorecard — must not be one
// version bump away from being deleted. So `gym.db` is separate, and nothing in here
// drops anything.
//
// What gets stored, and the keying that stops duplicates, lives in
// `src/shared/gym-trades.js`, which is pure and tested under plain `npm test`.

import path from 'path';
import Database from 'better-sqlite3';
import { sharedModule } from './shared-require';

const gym = sharedModule('gym-trades.js') as {
  COLUMNS: string[];
  rowsFrom: (priced: unknown, account: unknown) => Array<Record<string, unknown>>;
  tradeKey: (trade: unknown, account: unknown, segment: unknown) => string;
};

/**
 * One row per closed paper round trip. `trade_key` is UNIQUE, which is what makes writing
 * the same trade twice a no-op rather than a duplicate — see `INSERT OR IGNORE` below.
 */
const CREATE_GYM_TRADES = `
  CREATE TABLE IF NOT EXISTS gym_trades (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    trade_key        TEXT    NOT NULL UNIQUE,
    account          TEXT    NOT NULL,
    paper_segment    INTEGER NOT NULL,
    session_date     TEXT,
    side             TEXT,
    contracts        INTEGER NOT NULL,
    entry_time       TEXT,
    entry_price      REAL,
    exit_time        TEXT,
    exit_price       REAL,
    gross_pnl        REAL,
    fees             REAL,
    net_pnl          REAL,
    crosses_boundary INTEGER NOT NULL DEFAULT 0,
    ended_by_reset   INTEGER NOT NULL DEFAULT 0,
    fill_count       INTEGER NOT NULL DEFAULT 0,
    stored_at        INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_gym_trades_session ON gym_trades(session_date);
  CREATE INDEX IF NOT EXISTS idx_gym_trades_exit    ON gym_trades(exit_time);
`;

export interface GymTradeRow {
  id: number;
  trade_key: string;
  account: string;
  paper_segment: number;
  session_date: string | null;
  side: string | null;
  contracts: number;
  entry_time: string | null;
  entry_price: number | null;
  exit_time: string | null;
  exit_price: number | null;
  gross_pnl: number | null;
  fees: number | null;
  net_pnl: number | null;
  crosses_boundary: number;
  ended_by_reset: number;
  fill_count: number;
  stored_at: number;
}

export class GymTradeStore {
  private db: Database.Database;
  private now: () => number;

  constructor(userDataPath: string, options?: { fileName?: string; now?: () => number }) {
    this.db = new Database(path.join(userDataPath, options?.fileName ?? 'gym.db'));
    this.now = options?.now ?? (() => Date.now());
    this.db.exec(CREATE_GYM_TRADES);
  }

  /** The handle, for tests and for anything that later needs to read alongside. */
  get database(): Database.Database { return this.db; }

  /**
   * Writes every closed trade in a priceAll result, skipping any already stored.
   * Returns how many rows were actually added.
   */
  save(priced: unknown, account: unknown): number {
    const rows = gym.rowsFrom(priced, account);
    if (rows.length === 0) return 0;
    const cols = gym.COLUMNS;
    const stmt = this.db.prepare(
      `INSERT OR IGNORE INTO gym_trades (${cols.join(', ')}, stored_at) ` +
      `VALUES (${cols.map(c => '@' + c).join(', ')}, @stored_at)`);
    const at = this.now();
    const insertAll = this.db.transaction((batch: Array<Record<string, unknown>>) => {
      let added = 0;
      for (const r of batch) added += stmt.run({ ...r, stored_at: at }).changes;
      return added;
    });
    return insertAll(rows) as number;
  }

  /** Every stored trade, oldest exit first. */
  all(): GymTradeRow[] {
    return this.db.prepare('SELECT * FROM gym_trades ORDER BY exit_time, id').all() as GymTradeRow[];
  }

  /** How many trades are on record. */
  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM gym_trades').get() as { n: number }).n;
  }

  /** Per-session counts and totals, for the reconciliation this store has to survive. */
  bySession(): Array<{ session_date: string; trades: number; gross: number; fees: number; net: number; contracts: number }> {
    return this.db.prepare(`
      SELECT session_date,
             COUNT(*)              AS trades,
             ROUND(SUM(gross_pnl), 2) AS gross,
             ROUND(SUM(fees), 2)      AS fees,
             ROUND(SUM(net_pnl), 2)   AS net,
             SUM(contracts)        AS contracts
      FROM gym_trades GROUP BY session_date ORDER BY session_date
    `).all() as Array<{ session_date: string; trades: number; gross: number; fees: number; net: number; contracts: number }>;
  }

  /** Closes the handle. Tests use it; the app holds one open for its lifetime. */
  close(): void { this.db.close(); }
}
