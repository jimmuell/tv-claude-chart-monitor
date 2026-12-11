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
  isClosed: (trade: unknown) => boolean;
  closingOrderId: (trade: unknown) => string | null;
  exitFor: (trade: unknown, journalIndex: unknown, liveIndex: unknown) =>
    { exit_type: string; exit_order_type: number | null; exit_bracket: number | null; exit_source: string } | null;
};

/**
 * How a trade ended, added after the table already held rows — see addLaterColumns().
 * Exported so a test can hold it against the keys `classifyExit` returns; the two drifting
 * apart would break an INSERT on a live write rather than in the suite (GYM-SIDE-RULE).
 */
export const EXIT_COLUMNS: Array<[string, string]> = [
  ['exit_type',       'TEXT'],
  ['exit_order_type', 'INTEGER'],
  ['exit_bracket',    'INTEGER'],
  ['exit_source',     'TEXT'],
];

/**
 * How far price went against the trade and how far it went for it (GYM-MAX-MOVE). Added by
 * ALTER TABLE for the same reason the exit columns were: the rows already exist and the
 * measurements are useless if the trades they describe are lost. Exported so a test can hold
 * it against what `excursionRow()` returns — the two drifting apart would break a live
 * UPDATE rather than the suite.
 */
export const EXCURSION_COLUMNS: Array<[string, string]> = [
  ['max_adverse_pts',              'REAL'],
  ['max_favorable_pts',            'REAL'],
  ['after_exit_favorable_pts',     'REAL'],
  ['max_adverse_dollars',          'REAL'],
  ['max_favorable_dollars',        'REAL'],
  ['after_exit_favorable_dollars', 'REAL'],
  ['excursion_partial_bars',       'INTEGER'],
  ['excursion_note',               'TEXT'],
];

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

/**
 * The price action around one trade (GYM-CANDLE-SNAP). `trade_key` is the PRIMARY KEY, so
 * a trade can have at most one snapshot and writing it twice is a no-op — the same
 * guarantee `gym_trades` gets from its UNIQUE key.
 */
const CREATE_GYM_TRADE_CANDLES = `
  CREATE TABLE IF NOT EXISTS gym_trade_candles (
    trade_key          TEXT    PRIMARY KEY,
    timeframe          TEXT,
    expected_timeframe INTEGER NOT NULL DEFAULT 0,
    first_bar_time     INTEGER,
    last_bar_time      INTEGER,
    bar_count          INTEGER NOT NULL,
    partial            INTEGER NOT NULL DEFAULT 0,
    partial_reason     TEXT,
    bars_json          TEXT    NOT NULL,
    stored_at          INTEGER NOT NULL
  );
`;

/** The snapshot columns, in the order the INSERT binds them. */
const CANDLE_COLUMNS = ['trade_key', 'timeframe', 'expected_timeframe', 'first_bar_time',
  'last_bar_time', 'bar_count', 'partial', 'partial_reason', 'bars_json'];

/**
 * What TVCM was saying when the trade was entered (GYM-CONTEXT-SNAP). `trade_key` is the
 * PRIMARY KEY, so one row per trade and writing it twice is a no-op.
 */
const CREATE_GYM_TRADE_CONTEXT = `
  CREATE TABLE IF NOT EXISTS gym_trade_context (
    trade_key          TEXT    PRIMARY KEY,
    entry_time_of_day  TEXT,
    minutes_since_open INTEGER,
    ai_verdict         TEXT,
    ai_direction       TEXT,
    ai_confidence      REAL,
    ai_structure       TEXT,
    ai_at              INTEGER,
    ai_age_minutes     INTEGER,
    -- NULLABLE on purpose (GYM-CONTEXT-MORE): NULL means no bars were stored so nobody
    -- looked; '[]' means the detector ran and found nothing. A coach that cannot tell
    -- those apart would call a missing snapshot a clean chart.
    patterns_json      TEXT,
    pattern_count      INTEGER,
    notes              TEXT,
    stored_at          INTEGER NOT NULL
  );
`;

/** The context columns, in the order the INSERT binds them. */
const CONTEXT_COLUMNS = ['trade_key', 'entry_time_of_day', 'minutes_since_open',
  'ai_verdict', 'ai_direction', 'ai_confidence', 'ai_structure', 'ai_at', 'ai_age_minutes',
  'patterns_json', 'pattern_count', 'notes'];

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
    this.db.exec(CREATE_GYM_TRADE_CANDLES);
    this.db.exec(CREATE_GYM_TRADE_CONTEXT);
    this.addLaterColumns();
    this.clearEmptyCandleSnapshots();
  }

  /**
   * Adds every column introduced after the table already had rows — the GYM-EXIT-TYPE
   * labels and the GYM-MAX-MOVE excursion figures. ALTER TABLE, never DROP: the trades
   * already saved keep everything they had and simply gain nulls, which the labelling and
   * measuring passes then fill in.
   */
  private addLaterColumns(): void {
    const have = new Set((this.db.prepare('PRAGMA table_info(gym_trades)').all() as Array<{ name: string }>)
      .map(c => c.name));
    for (const [name, type] of EXIT_COLUMNS.concat(EXCURSION_COLUMNS)) {
      if (!have.has(name)) this.db.exec(`ALTER TABLE gym_trades ADD COLUMN ${name} ${type}`);
    }
  }

  /** The handle, for tests and for anything that later needs to read alongside. */
  get database(): Database.Database { return this.db; }

  /**
   * Writes every closed trade in a priceAll result, skipping any already stored.
   * Returns how many rows were actually added.
   */
  save(priced: unknown, account: unknown, indexes?: { journal?: unknown; live?: unknown }): number {
    const rows = gym.rowsFrom(priced, account);
    // GYM-EXIT-TYPE: label each row as it is written, from the closing fill's stored order.
    const trades = (priced as { trades?: unknown[] })?.trades ?? [];
    const labelByKey = new Map<string, Record<string, unknown>>();
    for (const t of trades) {
      if (!gym.isClosed(t)) continue;
      const seg = (t as { paperSegment?: unknown }).paperSegment;
      // null means "no evidence consulted yet" — the row is left unlabelled for a later pass.
      const label = gym.exitFor(t, indexes?.journal ?? null, indexes?.live ?? null);
      if (label) labelByKey.set(gym.tradeKey(t, account, seg), label as unknown as Record<string, unknown>);
    }
    // Every exit column is bound on every insert, so an unlabelled row stores nulls
    // rather than failing on a missing parameter.
    const blank = Object.fromEntries(EXIT_COLUMNS.map(([n]) => [n, null]));
    for (const r of rows) Object.assign(r, blank, labelByKey.get(String(r.trade_key)) ?? {});
    if (rows.length === 0) return 0;
    const cols = gym.COLUMNS.concat(EXIT_COLUMNS.map(([n]) => n));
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

  /**
   * Labels rows that have no exit_type yet, from the fills' stored order fields or, for
   * trades older than that capture, from whatever is left of TradingView's 100-order
   * window. **A row already labelled is never touched** — a label is evidence of what the
   * data said when it could still be read, and re-running must not quietly revise it.
   * Returns how many rows gained a label.
   */
  relabel(priced: unknown, account: unknown, indexes?: { journal?: unknown; live?: unknown }): number {
    const pending = new Set((this.db.prepare(
      'SELECT trade_key FROM gym_trades WHERE exit_type IS NULL').all() as Array<{ trade_key: string }>)
      .map(r => r.trade_key));
    if (pending.size === 0) return 0;
    const stmt = this.db.prepare(
      'UPDATE gym_trades SET exit_type=@exit_type, exit_order_type=@exit_order_type, ' +
      'exit_bracket=@exit_bracket, exit_source=@exit_source ' +
      'WHERE trade_key=@trade_key AND exit_type IS NULL');
    const trades = ((priced as { trades?: unknown[] })?.trades ?? []).filter(t => gym.isClosed(t));
    const run = this.db.transaction((batch: unknown[]) => {
      let n = 0;
      for (const t of batch) {
        const key = gym.tradeKey(t, account, (t as { paperSegment?: unknown }).paperSegment);
        if (!pending.has(key)) continue;
        const label = gym.exitFor(t, indexes?.journal ?? null, indexes?.live ?? null);
        if (!label) continue;   // nothing was consulted; leave it for a pass that can answer
        n += stmt.run({ ...label, trade_key: key }).changes;
      }
      return n;
    });
    return run(trades) as number;
  }

  /** How many trades carry each exit type, and where each label's evidence came from. */
  exitCounts(): Array<{ exit_type: string | null; exit_source: string | null; trades: number }> {
    return this.db.prepare(
      'SELECT exit_type, exit_source, COUNT(*) AS trades FROM gym_trades ' +
      'GROUP BY exit_type, exit_source ORDER BY exit_type, exit_source'
    ).all() as Array<{ exit_type: string | null; exit_source: string | null; trades: number }>;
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

  /**
   * Drops candle snapshots that contain no bars (GYM-CANDLE-EMPTY).
   *
   * Runs at startup because this build never writes one, so anything found was left by an
   * older build — and the row is permanent, so it would use up the trade's one slot for a
   * window containing nothing. Self-healing on purpose: the fix cannot take effect until
   * TVCM restarts, and by then the old build will have written more.
   */
  private clearEmptyCandleSnapshots(): void {
    const removed = this.db.prepare('DELETE FROM gym_trade_candles WHERE bar_count = 0').run().changes;
    if (removed > 0) console.log(`[gym-candles] cleared ${removed} empty snapshot(s) left by an older build`);
  }

  /**
   * Closed trades that have no candle snapshot yet, newest exit first. The caller decides
   * which are old enough — this only says which are missing.
   */
  tradesWithoutCandles(limit = 25): Array<{ trade_key: string; entry_time: string | null; exit_time: string | null }> {
    return this.db.prepare(`
      SELECT t.trade_key, t.entry_time, t.exit_time
      FROM gym_trades t LEFT JOIN gym_trade_candles c ON c.trade_key = t.trade_key
      WHERE c.trade_key IS NULL AND t.exit_time IS NOT NULL
      ORDER BY t.exit_time DESC LIMIT ?
    `).all(limit) as Array<{ trade_key: string; entry_time: string | null; exit_time: string | null }>;
  }

  /** Stores one trade's candle window. Writing the same trade twice changes nothing. */
  saveCandles(row: Record<string, unknown>): number {
    const stmt = this.db.prepare(
      `INSERT OR IGNORE INTO gym_trade_candles (${CANDLE_COLUMNS.join(', ')}, stored_at) ` +
      `VALUES (${CANDLE_COLUMNS.map(c => '@' + c).join(', ')}, @stored_at)`);
    return stmt.run({ ...row, stored_at: this.now() }).changes;
  }

  /** One trade's saved window, with the bars parsed back out. Null when there is none. */
  candlesFor(tradeKey: string): Record<string, unknown> | null {
    const row = this.db.prepare('SELECT * FROM gym_trade_candles WHERE trade_key=?')
      .get(tradeKey) as Record<string, unknown> | undefined;
    if (!row) return null;
    return { ...row, bars: JSON.parse(String(row.bars_json)) };
  }

  /** How many snapshots exist, how many are short, and how many are not the 1-minute chart. */
  candleCounts(): { snapshots: number; partial: number; wrongTimeframe: number; bars: number } {
    return this.db.prepare(`
      SELECT COUNT(*) AS snapshots,
             SUM(partial) AS partial,
             SUM(CASE WHEN expected_timeframe = 0 THEN 1 ELSE 0 END) AS wrongTimeframe,
             COALESCE(SUM(bar_count), 0) AS bars
      FROM gym_trade_candles
    `).get() as { snapshots: number; partial: number; wrongTimeframe: number; bars: number };
  }

  /**
   * Trades with candles but no excursion figures yet, newest exit first. A trade with no
   * snapshot is never offered — there is nothing to measure, and a missing snapshot must
   * not be recorded as a flat trade.
   */
  tradesNeedingExcursion(limit = 25): Array<{ trade_key: string; side: string | null;
      entry_price: number | null; exit_price: number | null;
      entry_time: string | null; exit_time: string | null }> {
    return this.db.prepare(`
      SELECT t.trade_key, t.side, t.entry_price, t.exit_price, t.entry_time, t.exit_time
      FROM gym_trades t JOIN gym_trade_candles c ON c.trade_key = t.trade_key
      WHERE t.max_adverse_pts IS NULL AND c.bar_count > 0
      ORDER BY t.exit_time DESC LIMIT ?
    `).all(limit) as Array<{ trade_key: string; side: string | null;
      entry_price: number | null; exit_price: number | null;
      entry_time: string | null; exit_time: string | null }>;
  }

  /**
   * Writes one trade's excursion figures. **Never overwrites a non-null value** — a stored
   * measurement is evidence of what the saved bars said, and a re-measurement must not
   * revise it silently. Returns 1 when a row was filled, 0 when it was already measured.
   */
  setExcursion(tradeKey: string, row: Record<string, unknown>): number {
    const names = EXCURSION_COLUMNS.map(([n]) => n);
    const sql = `UPDATE gym_trades SET ${names.map(n => `${n} = @${n}`).join(', ')} `
      + 'WHERE trade_key = @trade_key AND max_adverse_pts IS NULL';
    const params: Record<string, unknown> = { trade_key: tradeKey };
    for (const n of names) params[n] = row[n] ?? null;
    return this.db.prepare(sql).run(params).changes;
  }

  /** How many trades carry excursion figures, and how many had a partly-inside bar. */
  excursionCounts(): { measured: number; unmeasured: number; partial: number; ranOn: number } {
    return this.db.prepare(`
      SELECT SUM(CASE WHEN max_adverse_pts IS NOT NULL THEN 1 ELSE 0 END) AS measured,
             SUM(CASE WHEN max_adverse_pts IS NULL     THEN 1 ELSE 0 END) AS unmeasured,
             SUM(CASE WHEN excursion_partial_bars > 0  THEN 1 ELSE 0 END) AS partial,
             SUM(CASE WHEN after_exit_favorable_pts > 0 THEN 1 ELSE 0 END) AS ranOn
      FROM gym_trades
    `).get() as { measured: number; unmeasured: number; partial: number; ranOn: number };
  }

  /** Closed trades with no context row yet, newest exit first. */
  tradesWithoutContext(limit = 25): Array<{ trade_key: string; entry_time: string | null; exit_time: string | null }> {
    return this.db.prepare(`
      SELECT t.trade_key, t.entry_time, t.exit_time
      FROM gym_trades t LEFT JOIN gym_trade_context c ON c.trade_key = t.trade_key
      WHERE c.trade_key IS NULL AND t.entry_time IS NOT NULL
      ORDER BY t.exit_time DESC LIMIT ?
    `).all(limit) as Array<{ trade_key: string; entry_time: string | null; exit_time: string | null }>;
  }

  /** Stores one trade's entry context. Writing the same trade twice changes nothing. */
  saveContext(row: Record<string, unknown>): number {
    const stmt = this.db.prepare(
      `INSERT OR IGNORE INTO gym_trade_context (${CONTEXT_COLUMNS.join(', ')}, stored_at) ` +
      `VALUES (${CONTEXT_COLUMNS.map(c => '@' + c).join(', ')}, @stored_at)`);
    return stmt.run({ ...row, stored_at: this.now() }).changes;
  }

  /** Context rows that have no patterns yet, so a later pass can fill them in. */
  contextsWithoutPatterns(limit = 25): Array<{ trade_key: string; entry_time: string | null; session_date: string | null }> {
    return this.db.prepare(`
      SELECT c.trade_key, t.entry_time, t.session_date
      FROM gym_trade_context c JOIN gym_trades t ON t.trade_key = c.trade_key
      WHERE c.patterns_json IS NULL AND t.entry_time IS NOT NULL
      ORDER BY t.exit_time DESC LIMIT ?
    `).all(limit) as Array<{ trade_key: string; entry_time: string | null; session_date: string | null }>;
  }

  /**
   * Fills in the patterns for a context row that has none yet. **Never overwrites a
   * non-null value** — a stored answer is evidence of what the data said at the time.
   */
  setContextPatterns(tradeKey: string, patterns: unknown[] | null): number {
    if (patterns === null) return 0;
    return this.db.prepare(
      'UPDATE gym_trade_context SET patterns_json=?, pattern_count=? ' +
      'WHERE trade_key=? AND patterns_json IS NULL')
      .run(JSON.stringify(patterns), patterns.length, tradeKey).changes;
  }

  /** One trade's saved context, with the patterns parsed back out. Null when there is none. */
  contextFor(tradeKey: string): Record<string, unknown> | null {
    const row = this.db.prepare('SELECT * FROM gym_trade_context WHERE trade_key=?')
      .get(tradeKey) as Record<string, unknown> | undefined;
    if (!row) return null;
    return { ...row, patterns: row.patterns_json === null ? null : JSON.parse(String(row.patterns_json)) };
  }

  /** How many contexts exist, and how many of them actually found an AI read or a pattern. */
  contextCounts(): { rows: number; withAi: number; withPatterns: number;
                     lookedFoundNone: number; neverLooked: number } {
    return this.db.prepare(`
      SELECT COUNT(*) AS rows,
             SUM(CASE WHEN ai_verdict IS NOT NULL THEN 1 ELSE 0 END) AS withAi,
             SUM(CASE WHEN pattern_count > 0 THEN 1 ELSE 0 END) AS withPatterns,
             SUM(CASE WHEN pattern_count = 0 THEN 1 ELSE 0 END) AS lookedFoundNone,
             SUM(CASE WHEN patterns_json IS NULL THEN 1 ELSE 0 END) AS neverLooked
      FROM gym_trade_context
    `).get() as { rows: number; withAi: number; withPatterns: number;
                  lookedFoundNone: number; neverLooked: number };
  }

  /** Closes the handle. Tests use it; the app holds one open for its lifetime. */
  close(): void { this.db.close(); }
}
