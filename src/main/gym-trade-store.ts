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

const stamps = sharedModule('gym-candles.js') as {
  epochToChicagoStamp: (ms: unknown) => string | null;
};
// GYM-TAG-GUARD's session roll is the SAME 17:00 rule order-history.js already owns. Three
// recent defects came from a rule written twice; this one is imported, not restated.
const sessions = sharedModule('order-history.js') as {
  sessionDateFor: (stamp: string) => string | null;
};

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
/**
 * The setup a trade was traded under (GYM-SETUP-LIST). Nullable and null on every existing
 * row: nothing here tags anything, and an untagged trade must read as untagged rather than
 * as the first setup in the list. Added by ALTER TABLE like the columns above it.
 */
const SETUP_COLUMN: Array<[string, string]> = [['setup_id', 'INTEGER']];

/**
 * GYM-TAG-GUARD: the click as Chicago wall-clock text, so "was this trade open when he
 * clicked?" is a string comparison against `entry_time` and `exit_time` rather than a zone
 * conversion. Added by ALTER TABLE, like every other column introduced after the fact.
 */
const PENDING_TAG_COLUMN: Array<[string, string]> = [['set_stamp', 'TEXT']];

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

/**
 * Jim's own short list of setups a trade can be tagged with (GYM-SETUP-LIST).
 *
 * `name` is UNIQUE so the list cannot hold the same setup twice. **Nothing is ever deleted
 * out from under a trade**: a setup Jim stops trading is *retired* — taken off the list he
 * picks from while staying readable by id — because a trade tagged last month must still be
 * able to say what it was tagged with.
 *
 * `created_at` and `retired_at` are epoch milliseconds, not calendar dates. The prompt asked
 * for "null or date" and a timestamp is a date with the zone question left alone; prompt 73
 * lost a day's snapshots to an inverted Chicago offset, and every other stamp in this file is
 * already epoch ms.
 */
const CREATE_GYM_SETUPS = `
  CREATE TABLE IF NOT EXISTS gym_setups (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT    NOT NULL UNIQUE,
    description TEXT,
    created_at  INTEGER NOT NULL,
    retired_at  INTEGER            -- NULL while Jim still trades it
  );
`;

/** The setup the list starts with — Jim's own, in his own words. */
const SEED_SETUP = {
  name: 'Trend pullback (1-min)',
  description: 'Pullback entry in a strong trend on the 1-minute chart',
};

/**
 * The setup Jim picked while a position was still open (GYM-TAG-BUTTON).
 *
 * A trade row only exists in `gym_trades` once the round trip **closes**, so a click made at
 * entry has nothing to write to yet. It is held here instead — in `gym.db`, not in memory,
 * so restarting TVCM mid-position does not lose what Jim already said — and applied to the
 * round trip when it is saved.
 *
 * One row, ever: `CHECK (id = 1)`. There is one open position at a time, so a second pending
 * tag would be a second answer to one question.
 *
 * `after_trade_id` is the highest `gym_trades.id` at the moment of the click. The tag is then
 * only ever applied to a trade saved *after* that, which is plain integer comparison — no
 * parsing of Chicago wall-clock stamps, the trap that cost prompt 73 a day's snapshots.
 */
const CREATE_GYM_PENDING_TAG = `
  CREATE TABLE IF NOT EXISTS gym_pending_tag (
    id             INTEGER PRIMARY KEY CHECK (id = 1),
    setup_id       INTEGER NOT NULL,
    set_at         INTEGER NOT NULL,
    after_trade_id INTEGER NOT NULL
  );
`;

/**
 * What each paper segment's account started with (GYM-PNL-VIEW).
 *
 * TVCM has no runtime source for the balance — TradingView's paper feed never reports one,
 * so the journal's `lastBalance` has been null for the whole record. The only honest way to
 * show a balance is to remember what the account OPENED with and add the gross made since.
 *
 * Segment 0 is seeded with $1,000.00: prompt 83 worked that figure back from TradingView's
 * own closing balance across three days and it landed on the round thousand exactly. A
 * segment created by a reset has **no** opening balance until Jim enters one — a guess here
 * would be a wrong balance stated as a fact on every screen that shows it.
 */
const CREATE_GYM_SEGMENT_BALANCE = `
  CREATE TABLE IF NOT EXISTS gym_segment_balance (
    segment         INTEGER PRIMARY KEY,
    opening_balance REAL    NOT NULL,
    set_at          INTEGER NOT NULL,
    source          TEXT    NOT NULL   -- 'seeded' or 'jim'
  );
`;

/** What a paper account opens at, and what segment 0 is seeded with. */
const SEED_OPENING_BALANCE = 1000;

/**
 * The costly habits found in a trade (GYM-PSYCH-CALC).
 *
 * `(trade_key, flag)` is the key, so recomputing is a replace rather than a second opinion —
 * the same trades must always give the same rows. `rule_version` is stored beside each row
 * so a flag written under an older rule can be told from one written under today's.
 */
const CREATE_GYM_TRADE_FLAGS = `
  CREATE TABLE IF NOT EXISTS gym_trade_flags (
    trade_key    TEXT    NOT NULL,
    flag         TEXT    NOT NULL,
    rule_version INTEGER NOT NULL,
    rule         TEXT,
    measure      REAL,
    cost_usd     REAL    NOT NULL,
    computed_at  INTEGER NOT NULL,
    PRIMARY KEY (trade_key, flag)
  );
  CREATE INDEX IF NOT EXISTS idx_gym_trade_flags_flag ON gym_trade_flags(flag);
`;

/**
 * The setup the app read off the chart for a trade (GYM-SETUP-DETECT).
 *
 * Separate from `gym_trades.setup_id`, which is Jim's own tag: the app's reading and his
 * must never overwrite each other. `trade_key` is the key, so one reading per trade, and
 * `rule_version` is stored so a label written under an older rule can be told apart —
 * and re-detecting under the same version is a no-op.
 */
const CREATE_GYM_TRADE_SETUP = `
  CREATE TABLE IF NOT EXISTS gym_trade_setup (
    trade_key    TEXT    PRIMARY KEY,
    label        TEXT,
    reason       TEXT,
    features_json TEXT,
    rule_version INTEGER NOT NULL,
    detected_at  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_gym_trade_setup_label ON gym_trade_setup(label);
`;

/** One detected setup, as stored. */
export interface GymTradeSetupRow {
  trade_key: string;
  label: string | null;
  reason: string | null;
  features_json: string | null;
  rule_version: number;
  detected_at: number;
}

/**
 * The fact-based critique of one trade (GYM-TRADE-CRITIQUE). One row per trade, with
 * `rule_version` stored so a critique written under older wording can be told apart — and
 * re-critiquing under the same version replaces rather than adds.
 */
const CREATE_GYM_TRADE_CRITIQUE = `
  CREATE TABLE IF NOT EXISTS gym_trade_critique (
    trade_key    TEXT    PRIMARY KEY,
    verdict      TEXT,
    supports_json TEXT,
    against_json  TEXT,
    rule_version INTEGER NOT NULL,
    written_at   INTEGER NOT NULL
  );
`;

/**
 * The AYN indicator's Buy/Sell labels, as they were the first moment TVCM saw them
 * (GYM-SIGNAL-STORE).
 *
 * Keyed by symbol + timeframe + bar time, because that is what identifies a signal; the
 * label's own id is stored but is NOT the key — the script re-creates labels and the id
 * changes while the signal does not. `first_seen_at` is written once and never updated:
 * the gap between what the chart said then and what it says now is the whole experiment.
 */
const CREATE_GYM_SIGNAL = `
  CREATE TABLE IF NOT EXISTS gym_signal (
    symbol                   TEXT    NOT NULL,
    resolution               TEXT    NOT NULL,
    bar_time                 INTEGER NOT NULL,
    side                     TEXT    NOT NULL,
    price                    REAL    NOT NULL,
    label_id                 INTEGER,
    first_seen_at            INTEGER NOT NULL,
    last_seen_at             INTEGER NOT NULL,
    bar_closed_at_first_seen INTEGER NOT NULL DEFAULT 0,
    status                   TEXT    NOT NULL DEFAULT 'live',
    PRIMARY KEY (symbol, resolution, bar_time)
  );
  CREATE INDEX IF NOT EXISTS idx_gym_signal_seen ON gym_signal(first_seen_at);
`;

/**
 * Every time a stored label later disagreed with the chart — the repaint log.
 *
 * Append only. A row here is evidence, so nothing in it is ever corrected: the kinds are
 * VANISHED, REAPPEARED, SIDE_CHANGED, PRICE_CHANGED and LATE_OLDER_BAR (a label that
 * appeared on a bar older than the newest one already recorded).
 */
const CREATE_GYM_SIGNAL_CHANGE = `
  CREATE TABLE IF NOT EXISTS gym_signal_change (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol     TEXT    NOT NULL,
    resolution TEXT    NOT NULL,
    bar_time   INTEGER NOT NULL,
    seen_at    INTEGER NOT NULL,
    kind       TEXT    NOT NULL,
    old        TEXT,
    new        TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_gym_signal_change_bar
    ON gym_signal_change(symbol, resolution, bar_time);
`;

/** One recorded signal. */
export interface GymSignalRow {
  symbol: string;
  resolution: string;
  bar_time: number;
  side: string;
  price: number;
  label_id: number | null;
  first_seen_at: number;
  last_seen_at: number;
  bar_closed_at_first_seen: number;
  status: string;
}

/** One logged disagreement between the record and a later reading. */
export interface GymSignalChangeRow {
  id: number;
  symbol: string;
  resolution: string;
  bar_time: number;
  seen_at: number;
  kind: string;
  old: string | null;
  new: string | null;
}

/** One stored critique. */
export interface GymTradeCritiqueRow {
  trade_key: string;
  verdict: string | null;
  supports_json: string | null;
  against_json: string | null;
  rule_version: number;
  written_at: number;
}

/** One habit flag, as stored. */
export interface GymTradeFlagRow {
  trade_key: string;
  flag: string;
  rule_version: number;
  rule: string | null;
  measure: number | null;
  cost_usd: number;
  computed_at: number;
}

/** One segment's opening balance, as stored. */
export interface GymSegmentBalanceRow {
  segment: number;
  opening_balance: number;
  set_at: number;
  source: string;
}

/** The setup chosen while a position is open, waiting for that round trip to close. */
export interface PendingTagRow {
  setup_id: number;
  set_at: number;
  after_trade_id: number;
  /** The click as Chicago wall-clock text — see PENDING_TAG_COLUMN. */
  set_stamp: string | null;
}

/** One row of Jim's setup list. */
export interface GymSetupRow {
  id: number;
  name: string;
  description: string | null;
  created_at: number;
  retired_at: number | null;
}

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
  /** GYM-SETUP-LIST: which setup Jim was trading, or null while untagged. */
  setup_id: number | null;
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
    this.db.exec(CREATE_GYM_SETUPS);
    this.db.exec(CREATE_GYM_PENDING_TAG);
    this.db.exec(CREATE_GYM_SEGMENT_BALANCE);
    this.db.exec(CREATE_GYM_TRADE_FLAGS);
    this.db.exec(CREATE_GYM_TRADE_SETUP);
    this.db.exec(CREATE_GYM_TRADE_CRITIQUE);
    this.db.exec(CREATE_GYM_SIGNAL);
    this.db.exec(CREATE_GYM_SIGNAL_CHANGE);
    this.addLaterColumns();
    this.seedSetups();
    this.seedOpeningBalance();
    this.clearEmptyCandleSnapshots();
  }

  /**
   * Adds every column introduced after the table already had rows — the GYM-EXIT-TYPE
   * labels, the GYM-MAX-MOVE excursion figures and the GYM-SETUP-LIST tag. ALTER TABLE,
   * never DROP: the trades
   * already saved keep everything they had and simply gain nulls, which the labelling and
   * measuring passes then fill in.
   */
  private addLaterColumns(): void {
    const have = new Set((this.db.prepare('PRAGMA table_info(gym_trades)').all() as Array<{ name: string }>)
      .map(c => c.name));
    for (const [name, type] of EXIT_COLUMNS.concat(EXCURSION_COLUMNS, SETUP_COLUMN)) {
      if (!have.has(name)) this.db.exec(`ALTER TABLE gym_trades ADD COLUMN ${name} ${type}`);
    }
    const havePending = new Set((this.db.prepare('PRAGMA table_info(gym_pending_tag)')
      .all() as Array<{ name: string }>).map(c => c.name));
    for (const [name, type] of PENDING_TAG_COLUMN) {
      if (!havePending.has(name)) {
        this.db.exec(`ALTER TABLE gym_pending_tag ADD COLUMN ${name} ${type}`);
      }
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

  /**
   * Puts Jim's one setup in the list the first time the database is opened, and never again.
   *
   * The guard is **"the table is empty"**, not "no row has this name". Seeding on the name
   * would quietly re-insert the original the first time Jim renames it, because the rename
   * frees the name up — which is a list that grows a duplicate every restart.
   */
  private seedSetups(): void {
    const { n } = this.db.prepare('SELECT COUNT(*) AS n FROM gym_setups').get() as { n: number };
    if (n > 0) return;
    this.db.prepare('INSERT INTO gym_setups (name, description, created_at) VALUES (?, ?, ?)')
      .run(SEED_SETUP.name, SEED_SETUP.description, this.now());
  }

  /**
   * Puts $1,000 against segment 0 the first time the database is opened, and never again.
   *
   * Guarded on the table being empty rather than on the row existing, for the same reason
   * the setup seed is: a balance Jim later corrects must not be quietly re-seeded over.
   */
  private seedOpeningBalance(): void {
    const { n } = this.db.prepare('SELECT COUNT(*) AS n FROM gym_segment_balance')
      .get() as { n: number };
    if (n > 0) return;
    this.db.prepare(
      'INSERT INTO gym_segment_balance (segment, opening_balance, set_at, source) '
      + "VALUES (0, ?, ?, 'seeded')").run(SEED_OPENING_BALANCE, this.now());
  }

  /** Every segment's opening balance, oldest segment first. */
  segmentBalances(): GymSegmentBalanceRow[] {
    return this.db.prepare('SELECT * FROM gym_segment_balance ORDER BY segment')
      .all() as GymSegmentBalanceRow[];
  }

  /** One segment's opening balance, or null and the reason nobody can say what it was. */
  openingBalanceFor(segment: number): { balance: number | null; source: string | null;
      set_at: number | null; reason: string | null } {
    const row = this.db.prepare('SELECT * FROM gym_segment_balance WHERE segment=?')
      .get(segment) as GymSegmentBalanceRow | undefined;
    if (!row) {
      return { balance: null, source: null, set_at: null,
        reason: `no opening balance for segment ${segment} — enter the starting balance` };
    }
    return { balance: row.opening_balance, source: row.source, set_at: row.set_at, reason: null };
  }

  /** Records what a segment started with, as Jim's own figure. A real 0 is a balance. */
  setOpeningBalance(segment: number, amount: unknown): { ok: boolean; reason: string | null } {
    // Checked BEFORE coercion: Number(null) is 0 and 0 is finite, so a missing figure would
    // otherwise be stored as a broke account. GYM-PNL-CALC lost an afternoon to that.
    const absent = amount === null || amount === undefined
      || (typeof amount === 'string' && (amount as string).trim() === '');
    const n = absent ? NaN : Number(amount);
    if (!Number.isFinite(n)) return { ok: false, reason: 'that is not an amount' };
    if (n < 0) return { ok: false, reason: 'an opening balance cannot be negative' };
    this.db.prepare(
      'INSERT OR REPLACE INTO gym_segment_balance (segment, opening_balance, set_at, source) '
      + "VALUES (?, ?, ?, 'jim')").run(segment, Math.round(n * 100) / 100, this.now());
    return { ok: true, reason: null };
  }

  /** The balances as the plain map `periodPnl` reads. */
  openingBalanceMap(): Record<number, number> {
    const out: Record<number, number> = {};
    for (const r of this.segmentBalances()) out[r.segment] = r.opening_balance;
    return out;
  }

  /**
   * Replaces the habit flags for exactly the trades given, in one transaction.
   *
   * **Idempotent by construction**: every flag belonging to those trades is removed first,
   * then the new set written, so recomputing the same trades can only ever produce the same
   * rows — never a second opinion sitting beside the first. Trades outside the list are
   * untouched. Returns how many flags are now stored for them.
   */
  replaceFlags(tradeKeys: string[], flags: Array<Record<string, unknown>>): number {
    const keys = tradeKeys.filter(k => typeof k === 'string' && k !== '');
    if (keys.length === 0) return 0;
    const del = this.db.prepare('DELETE FROM gym_trade_flags WHERE trade_key = ?');
    const ins = this.db.prepare(
      'INSERT OR REPLACE INTO gym_trade_flags '
      + '(trade_key, flag, rule_version, rule, measure, cost_usd, computed_at) '
      + 'VALUES (@trade_key, @flag, @rule_version, @rule, @measure, @cost_usd, @computed_at)');
    const at = this.now();
    const run = this.db.transaction(() => {
      for (const k of keys) del.run(k);
      let n = 0;
      for (const f of flags) {
        if (!keys.includes(String(f.trade_key))) continue;   // never write outside the batch
        ins.run({
          trade_key: String(f.trade_key), flag: String(f.flag),
          rule_version: Number(f.rule_version) || 0, rule: f.rule ?? null,
          measure: f.measure ?? null, cost_usd: Number(f.cost_usd) || 0, computed_at: at,
        });
        n += 1;
      }
      return n;
    });
    return run() as number;
  }

  /**
   * Trades with candles but no setup reading under the current rules, newest exit first.
   * A trade with no snapshot is never offered — there are no bars to read a setup from.
   */
  tradesNeedingSetup(ruleVersion: number, limit = 25): Array<{ trade_key: string;
      side: string | null; entry_price: number | null; entry_time: string | null }> {
    return this.db.prepare(`
      SELECT t.trade_key, t.side, t.entry_price, t.entry_time
      FROM gym_trades t
      JOIN gym_trade_candles c ON c.trade_key = t.trade_key
      LEFT JOIN gym_trade_setup s ON s.trade_key = t.trade_key AND s.rule_version = ?
      WHERE s.trade_key IS NULL AND c.bar_count > 0
      ORDER BY t.exit_time DESC LIMIT ?
    `).all(ruleVersion, limit) as Array<{ trade_key: string; side: string | null;
      entry_price: number | null; entry_time: string | null }>;
  }

  /**
   * Writes one trade's detected setup. **Never touches `gym_trades.setup_id`** — that is
   * Jim's own tag and this is the app's reading; they are different opinions and both are
   * kept. Re-detecting under the same rule version replaces the row rather than adding one.
   */
  saveSetup(tradeKey: string, found: Record<string, unknown>): number {
    return this.db.prepare(
      'INSERT OR REPLACE INTO gym_trade_setup '
      + '(trade_key, label, reason, features_json, rule_version, detected_at) '
      + 'VALUES (?, ?, ?, ?, ?, ?)')
      .run(tradeKey, (found.label as string) ?? null, (found.reason as string) ?? null,
        found.features ? JSON.stringify(found.features) : null,
        Number(found.rule_version) || 0, this.now()).changes;
  }

  /** One trade's detected setup, with its features already parsed. */
  setupFor(tradeKey: string): (GymTradeSetupRow & { features: unknown }) | null {
    const row = this.db.prepare('SELECT * FROM gym_trade_setup WHERE trade_key=?')
      .get(tradeKey) as GymTradeSetupRow | undefined;
    if (!row) return null;
    let features: unknown = null;
    try { features = row.features_json ? JSON.parse(row.features_json) : null; }
    catch { /* a row this build cannot read keeps its label, loses its numbers */ }
    return { ...row, features };
  }

  /** How many trades got each label — the shape of how Jim actually trades. */
  setupCounts(): Array<{ label: string | null; trades: number }> {
    return this.db.prepare(`
      SELECT label, COUNT(*) AS trades FROM gym_trade_setup
      GROUP BY label ORDER BY trades DESC
    `).all() as Array<{ label: string | null; trades: number }>;
  }

  /**
   * Closed trades with no critique under the current wording, newest exit first. Every
   * closed trade is offered — unlike the setup reading, a critique can be written from the
   * trade alone, and a trade with no candles simply has fewer lines.
   */
  tradesNeedingCritique(ruleVersion: number, limit = 25): Array<{ trade_key: string;
      exit_time: string | null }> {
    return this.db.prepare(`
      SELECT t.trade_key, t.exit_time FROM gym_trades t
      LEFT JOIN gym_trade_critique c ON c.trade_key = t.trade_key AND c.rule_version = ?
      WHERE c.trade_key IS NULL AND t.exit_time IS NOT NULL
      ORDER BY t.exit_time DESC LIMIT ?
    `).all(ruleVersion, limit) as Array<{ trade_key: string; exit_time: string | null }>;
  }

  /** Everything one critique needs, in one read: the trade, its setup, its context. */
  critiqueInputsFor(tradeKey: string): Record<string, unknown> | null {
    const row = this.db.prepare(`
      SELECT t.*, s.label AS setup_label, s.reason AS setup_reason,
             s.features_json AS setup_features,
             x.ai_verdict, x.ai_direction, x.ai_age_minutes, x.minutes_since_open,
             x.patterns_json, c.bars_json
      FROM gym_trades t
      LEFT JOIN gym_trade_setup s   ON s.trade_key = t.trade_key
      LEFT JOIN gym_trade_context x ON x.trade_key = t.trade_key
      LEFT JOIN gym_trade_candles c ON c.trade_key = t.trade_key
      WHERE t.trade_key = ?
    `).get(tradeKey) as Record<string, unknown> | undefined;
    if (!row) return null;
    const parse = (text: unknown): unknown => {
      try { return text ? JSON.parse(String(text)) : null; } catch { return null; }
    };
    return {
      trade: row,
      // A setup nobody read is null, not an empty label — the critique omits the line.
      setup: row.setup_label
        ? { label: row.setup_label, reason: row.setup_reason, features: parse(row.setup_features) }
        : null,
      context: row.ai_verdict || row.patterns_json || row.minutes_since_open !== null
        ? { ai_verdict: row.ai_verdict, ai_direction: row.ai_direction,
            ai_age_minutes: row.ai_age_minutes, minutes_since_open: row.minutes_since_open,
            patterns: parse(row.patterns_json) }
        : null,
      flags: this.flagsFor(tradeKey),
      bars: parse(row.bars_json) ?? [],
    };
  }

  /** Writes one trade's critique; the same wording twice replaces rather than doubles. */
  saveCritique(tradeKey: string, critique: Record<string, unknown>): number {
    return this.db.prepare(
      'INSERT OR REPLACE INTO gym_trade_critique '
      + '(trade_key, verdict, supports_json, against_json, rule_version, written_at) '
      + 'VALUES (?, ?, ?, ?, ?, ?)')
      .run(tradeKey, (critique.verdict as string) ?? null,
        JSON.stringify(critique.supports ?? []), JSON.stringify(critique.against ?? []),
        Number(critique.rule_version) || 0, this.now()).changes;
  }

  /** One trade's critique, with its two lists already parsed. */
  critiqueFor(tradeKey: string): (GymTradeCritiqueRow & { supports: string[]; against: string[] }) | null {
    const row = this.db.prepare('SELECT * FROM gym_trade_critique WHERE trade_key=?')
      .get(tradeKey) as GymTradeCritiqueRow | undefined;
    if (!row) return null;
    const list = (text: string | null): string[] => {
      try { const v = text ? JSON.parse(text) : []; return Array.isArray(v) ? v : []; }
      catch { return []; }
    };
    return { ...row, supports: list(row.supports_json), against: list(row.against_json) };
  }

  /** How many trades closed in one trading day — what decides the coach card's period. */
  tradeCountFor(sessionDate: string): number {
    return (this.db.prepare(
      'SELECT COUNT(*) AS n FROM gym_trades WHERE session_date = ? AND exit_time IS NOT NULL')
      .get(sessionDate) as { n: number }).n;
  }

  /** The trading days that actually have trades, oldest first — weekends simply absent. */
  tradedDays(limit = 10): string[] {
    return (this.db.prepare(`
      SELECT DISTINCT session_date FROM gym_trades
      WHERE session_date IS NOT NULL AND exit_time IS NOT NULL
      ORDER BY session_date DESC LIMIT ?
    `).all(limit) as Array<{ session_date: string }>)
      .map(r => r.session_date).reverse();
  }

  /** Every habit flag on one trade. */
  flagsFor(tradeKey: string): GymTradeFlagRow[] {
    return this.db.prepare('SELECT * FROM gym_trade_flags WHERE trade_key=? ORDER BY flag')
      .all(tradeKey) as GymTradeFlagRow[];
  }

  /**
   * How many of each habit, and what each cost, over a range of trading days.
   *
   * `ruleVersion` matters more than it looks. The flags are rewritten one trade per tick
   * after a rule changes, so for a few minutes the table holds rows from both versions —
   * and without this filter a screen would show the old flag name beside the new one.
   * Filtering means the totals only ever describe one set of rules.
   */
  flagTotals(from?: string, to?: string, ruleVersion?: number):
      Array<{ flag: string; trades: number; cost_usd: number }> {
    const clauses: string[] = [];
    const args: Array<string | number> = [];
    const join = from && to ? 'JOIN gym_trades t ON t.trade_key = f.trade_key ' : '';
    if (from && to) { clauses.push('t.session_date >= ?', 't.session_date <= ?'); args.push(from, to); }
    if (typeof ruleVersion === 'number') { clauses.push('f.rule_version = ?'); args.push(ruleVersion); }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    return this.db.prepare(`
      SELECT f.flag, COUNT(*) AS trades, ROUND(SUM(f.cost_usd), 2) AS cost_usd
      FROM gym_trade_flags f ${join}${where}
      GROUP BY f.flag ORDER BY cost_usd DESC
    `).all(...args) as Array<{ flag: string; trades: number; cost_usd: number }>;
  }

  /** The trades behind one habit in a range — what a click on the row opens. */
  flagTrades(flag: string, from?: string, to?: string, ruleVersion?: number):
      Array<{ trade_key: string; exit_time: string | null; side: string | null;
              contracts: number; net_pnl: number | null; cost_usd: number; rule: string | null }> {
    const clauses = ['f.flag = ?'];
    const args: Array<string | number> = [flag];
    if (from && to) { clauses.push('t.session_date >= ?', 't.session_date <= ?'); args.push(from, to); }
    if (typeof ruleVersion === 'number') { clauses.push('f.rule_version = ?'); args.push(ruleVersion); }
    return this.db.prepare(`
      SELECT f.trade_key, t.exit_time, t.side, t.contracts, t.net_pnl, f.cost_usd, f.rule
      FROM gym_trade_flags f JOIN gym_trades t ON t.trade_key = f.trade_key
      WHERE ${clauses.join(' AND ')}
      ORDER BY f.cost_usd DESC, t.exit_time DESC
    `).all(...args) as Array<{ trade_key: string; exit_time: string | null; side: string | null;
      contracts: number; net_pnl: number | null; cost_usd: number; rule: string | null }>;
  }

  /** Every flag on the trades in a range, keyed by trade — for the spreadsheet's column. */
  flagsByTrade(from: string, to: string, ruleVersion?: number): Record<string, string[]> {
    const clauses = ['t.session_date >= ?', 't.session_date <= ?'];
    const args: Array<string | number> = [from, to];
    if (typeof ruleVersion === 'number') { clauses.push('f.rule_version = ?'); args.push(ruleVersion); }
    const rows = this.db.prepare(`
      SELECT f.trade_key, f.flag FROM gym_trade_flags f
      JOIN gym_trades t ON t.trade_key = f.trade_key
      WHERE ${clauses.join(' AND ')} ORDER BY f.flag
    `).all(...args) as Array<{ trade_key: string; flag: string }>;
    const out: Record<string, string[]> = {};
    for (const r of rows) (out[r.trade_key] ??= []).push(r.flag);
    return out;
  }

  /** The setups Jim can pick from right now — retired ones are left out. */
  activeSetups(): GymSetupRow[] {
    return this.db.prepare(
      'SELECT * FROM gym_setups WHERE retired_at IS NULL ORDER BY created_at, id')
      .all() as GymSetupRow[];
  }

  /** Every setup ever, retired included — what a report needs to name old trades' setups. */
  allSetups(): GymSetupRow[] {
    return this.db.prepare('SELECT * FROM gym_setups ORDER BY created_at, id').all() as GymSetupRow[];
  }

  /** One setup by id, retired or not, so an old trade can always say what it was tagged with. */
  setupById(id: unknown): GymSetupRow | null {
    const row = this.db.prepare('SELECT * FROM gym_setups WHERE id=?').get(id) as
      GymSetupRow | undefined;
    return row ?? null;
  }

  /** Adds a setup to the list; returns null if it has no name or the name is already taken. */
  addSetup(name: unknown, description?: unknown): GymSetupRow | null {
    const clean = typeof name === 'string' ? name.trim() : '';
    if (clean === '') return null;
    const text = typeof description === 'string' && description.trim() !== ''
      ? description.trim() : null;
    try {
      const id = this.db.prepare(
        'INSERT INTO gym_setups (name, description, created_at) VALUES (?, ?, ?)')
        .run(clean, text, this.now()).lastInsertRowid;
      return this.setupById(id);
    } catch {
      // The UNIQUE name rejected it: one name, one setup. Refusing is the answer, not a crash.
      return null;
    }
  }

  /** Renames a setup, and reworded its description if one is given; 0 if nothing changed. */
  renameSetup(id: unknown, name: unknown, description?: unknown): number {
    const clean = typeof name === 'string' ? name.trim() : '';
    if (clean === '') return 0;
    const keep = this.setupById(id);
    if (!keep) return 0;
    const text = description === undefined ? keep.description
      : (typeof description === 'string' && description.trim() !== '' ? description.trim() : null);
    try {
      return this.db.prepare('UPDATE gym_setups SET name=?, description=? WHERE id=?')
        .run(clean, text, id).changes;
    } catch {
      return 0;   // the new name is another setup's name
    }
  }

  /** Takes a setup off Jim's list without touching the trades tagged with it. */
  retireSetup(id: unknown): number {
    return this.db.prepare('UPDATE gym_setups SET retired_at=? WHERE id=? AND retired_at IS NULL')
      .run(this.now(), id).changes;
  }

  /** Puts a retired setup back on the list. */
  reviveSetup(id: unknown): number {
    return this.db.prepare('UPDATE gym_setups SET retired_at=NULL WHERE id=?').run(id).changes;
  }

  /**
   * Deletes a setup outright, and **refuses if any trade is tagged with it** — deleting it
   * would leave those trades pointing at nothing. Retiring is the answer in that case.
   */
  removeSetup(id: unknown): { removed: boolean; reason: string | null } {
    const { n } = this.db.prepare('SELECT COUNT(*) AS n FROM gym_trades WHERE setup_id=?')
      .get(id) as { n: number };
    if (n > 0) {
      return { removed: false,
        reason: `${n} trade${n === 1 ? ' is' : 's are'} tagged with this setup — retire it instead` };
    }
    const changes = this.db.prepare('DELETE FROM gym_setups WHERE id=?').run(id).changes;
    return { removed: changes > 0, reason: changes > 0 ? null : 'no such setup' };
  }

  /** A setup that exists and has not been retired, or null with the reason it is unusable. */
  private usableSetup(id: unknown): { setup: GymSetupRow | null; reason: string | null } {
    const setup = typeof id === 'number' && Number.isInteger(id) ? this.setupById(id) : null;
    if (!setup) return { setup: null, reason: 'that setup is not on the list' };
    if (setup.retired_at !== null) {
      return { setup: null, reason: `"${setup.name}" is retired — put it back to tag with it` };
    }
    return { setup, reason: null };
  }

  /**
   * Records the setup Jim is trading right now, to be applied when the position closes.
   * Passing null clears it, which is how one button both sets and unsets a choice.
   *
   * **Rule 1 (GYM-TAG-GUARD): only while a position is open.** A click made when flat has
   * no round trip to belong to, and the one it would eventually reach is a trade Jim has
   * not thought about yet. The strip tags the last closed trade instead. Clearing is always
   * allowed — he must be able to undo whatever he is holding, flat or not.
   */
  setPendingTag(setupId: unknown,
      opts?: { positionOpen?: boolean; atStamp?: string }): { ok: boolean; reason: string | null } {
    if (setupId === null) {
      this.db.prepare('DELETE FROM gym_pending_tag').run();
      return { ok: true, reason: null };
    }
    if (opts?.positionOpen !== true) {
      return { ok: false, reason: 'no position open — tag the last closed trade instead' };
    }
    const { setup, reason } = this.usableSetup(setupId);
    if (!setup) return { ok: false, reason };
    const { maxId } = this.db.prepare('SELECT COALESCE(MAX(id), 0) AS maxId FROM gym_trades')
      .get() as { maxId: number };
    const at = this.now();
    this.db.prepare(
      'INSERT OR REPLACE INTO gym_pending_tag (id, setup_id, set_at, after_trade_id, set_stamp) ' +
      'VALUES (1, ?, ?, ?, ?)')
      .run(setup.id, at, maxId, opts.atStamp ?? stamps.epochToChicagoStamp(at));
    return { ok: true, reason: null };
  }

  /** The setup waiting to be applied to the open position, or null if Jim has not chosen. */
  pendingTag(): PendingTagRow | null {
    const row = this.db.prepare('SELECT * FROM gym_pending_tag WHERE id = 1').get() as
      PendingTagRow | undefined;
    return row ?? null;
  }

  /**
   * Puts the pending tag on the round trip Jim actually clicked during, then spends it.
   *
   * **Rule 2 (GYM-TAG-GUARD): the trade must have been OPEN at the click** — entry at or
   * before it, exit after it. Prompt 79 took whichever trade closed last, which quietly
   * tagged the wrong one when Jim closed and reopened inside a tick. All three times are
   * Chicago wall-clock text in the same format, so this is a string comparison and no zone
   * conversion happens here at all.
   *
   * Any other round trip saved while the tag was pending **spends it**: Jim moved on, and a
   * choice that missed its trade must never drift onto a later one. An already tagged trade
   * is skipped either way — his own choice outranks the pending one.
   */
  applyPendingTag(): { trade_key: string; setup_id: number } | null {
    const pending = this.pendingTag();
    if (!pending) return null;
    const fresh = this.db.prepare(`
      SELECT trade_key, entry_time, exit_time FROM gym_trades
      WHERE id > ? AND exit_time IS NOT NULL
      ORDER BY exit_time ASC, id ASC
    `).all(pending.after_trade_id) as
      Array<{ trade_key: string; entry_time: string | null; exit_time: string | null }>;
    if (fresh.length === 0) return null;      // nothing closed yet; the position is still on

    const click = pending.set_stamp;
    const mine = click === null ? undefined : fresh.find(t =>
      t.entry_time !== null && t.exit_time !== null
      && t.entry_time <= click && t.exit_time > click);
    // Either way the tag is spent: a trade closed while it was pending, so the question
    // "which trade did he mean?" has been answered, even when the answer is "not this one".
    this.db.prepare('DELETE FROM gym_pending_tag').run();
    if (!mine) return null;
    const changed = this.db.prepare(
      'UPDATE gym_trades SET setup_id = ? WHERE trade_key = ? AND setup_id IS NULL')
      .run(pending.setup_id, mine.trade_key).changes;
    return changed > 0 ? { trade_key: mine.trade_key, setup_id: pending.setup_id } : null;
  }

  /**
   * Throws away a pending tag that can no longer belong to anything (rule 3).
   *
   * Two ways it goes stale: **Jim is flat** with nothing left to apply it to, and **the
   * 17:00 session has rolled**, which makes the choice part of a day that is over. Returns
   * 1 when one was cleared.
   *
   * `observedAt` guards a one-tick race: the feed's state is read a moment before this runs,
   * and a reading taken BEFORE the click cannot say Jim is flat now. Without it, choosing a
   * setup on the first tick of a new position would throw the choice straight away.
   */
  clearStalePendingTag(opts: { positionOpen?: boolean; observedAt?: number;
      nowStamp?: string }): number {
    const pending = this.pendingTag();
    if (!pending) return 0;
    const now = opts.nowStamp ?? stamps.epochToChicagoStamp(this.now());
    const rolled = pending.set_stamp !== null && now !== null
      && sessions.sessionDateFor(pending.set_stamp) !== sessions.sessionDateFor(now);
    const wentFlat = opts.positionOpen !== true
      && typeof opts.observedAt === 'number' && opts.observedAt > pending.set_at;
    if (!rolled && !wentFlat) return 0;
    return this.db.prepare('DELETE FROM gym_pending_tag').run().changes;
  }

  /**
   * Tags one closed trade, which is how Jim fixes a tag he forgot or got wrong. Null takes
   * the tag off. This is the only thing allowed to change a tag that is already set.
   */
  tagTrade(tradeKey: string, setupId: unknown): { tagged: boolean; reason: string | null } {
    if (setupId !== null) {
      const { setup, reason } = this.usableSetup(setupId);
      if (!setup) return { tagged: false, reason };
    }
    const changes = this.db.prepare('UPDATE gym_trades SET setup_id = ? WHERE trade_key = ?')
      .run(setupId === null ? null : setupId, tradeKey).changes;
    return { tagged: changes > 0, reason: changes > 0 ? null : 'no such trade' };
  }

  /** The most recently closed trade, with the name of its setup if it has one. */
  lastClosedTrade(): (GymTradeRow & { setup_name: string | null }) | null {
    const row = this.db.prepare(`
      SELECT t.*, s.name AS setup_name
      FROM gym_trades t LEFT JOIN gym_setups s ON s.id = t.setup_id
      WHERE t.exit_time IS NOT NULL
      ORDER BY t.exit_time DESC, t.id DESC LIMIT 1
    `).get() as (GymTradeRow & { setup_name: string | null }) | undefined;
    return row ?? null;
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

  // ── The AYN signal watch (GYM-SIGNAL-STORE) ──────────────────────────

  /** Every signal on record for one chart, oldest bar first. */
  signalsFor(symbol: string, resolution: string): GymSignalRow[] {
    return this.db.prepare(
      'SELECT * FROM gym_signal WHERE symbol=? AND resolution=? ORDER BY bar_time')
      .all(symbol, String(resolution)) as GymSignalRow[];
  }

  /** The whole record, newest bar first — what the report and the next task will read. */
  allSignals(limit = 500): GymSignalRow[] {
    return this.db.prepare('SELECT * FROM gym_signal ORDER BY bar_time DESC LIMIT ?')
      .all(limit) as GymSignalRow[];
  }

  /** The repaint log, newest first. */
  signalChanges(limit = 200): GymSignalChangeRow[] {
    return this.db.prepare('SELECT * FROM gym_signal_change ORDER BY id DESC LIMIT ?')
      .all(limit) as GymSignalChangeRow[];
  }

  /**
   * Writes one comparison: new signals, the changes it found, and a touch of last_seen_at
   * for everything the reading carried.
   *
   * `first_seen_at` is only ever written by the INSERT — `ON CONFLICT DO NOTHING` means a
   * signal already on record keeps the moment TVCM first saw it, whatever the chart says
   * now. One transaction, so a reading is recorded whole or not at all.
   */
  recordSignalReading(result: {
    ok?: boolean;
    symbol?: string | null;
    resolution?: string | null;
    inserts?: Array<Record<string, unknown>>;
    changes?: Array<Record<string, unknown>>;
    seen?: number[];
    vanished?: number[];
    /** When the reading was taken; last_seen_at is stamped with it. */
    seenAt?: number;
  }): { inserted: number; changed: number; touched: number; vanished: number } {
    const counts = { inserted: 0, changed: 0, touched: 0, vanished: 0 };
    if (!result || result.ok !== true) return counts;   // no reading: write nothing
    const symbol = String(result.symbol ?? '');
    const resolution = String(result.resolution ?? '');
    if (!symbol || !resolution) return counts;

    const insert = this.db.prepare(`
      INSERT INTO gym_signal (symbol, resolution, bar_time, side, price, label_id,
                              first_seen_at, last_seen_at, bar_closed_at_first_seen, status)
      VALUES (@symbol, @resolution, @bar_time, @side, @price, @label_id,
              @first_seen_at, @last_seen_at, @bar_closed_at_first_seen, 'live')
      ON CONFLICT (symbol, resolution, bar_time) DO NOTHING
    `);
    const logChange = this.db.prepare(`
      INSERT INTO gym_signal_change (symbol, resolution, bar_time, seen_at, kind, old, new)
      VALUES (@symbol, @resolution, @bar_time, @seen_at, @kind, @old, @new)
    `);
    const touch = this.db.prepare(
      "UPDATE gym_signal SET last_seen_at=?, status='live' WHERE symbol=? AND resolution=? AND bar_time=?");
    const markGone = this.db.prepare(
      "UPDATE gym_signal SET status='vanished' WHERE symbol=? AND resolution=? AND bar_time=?");

    this.db.transaction(() => {
      for (const row of result.inserts ?? []) {
        counts.inserted += insert.run({
          symbol, resolution,
          bar_time: Number(row.bar_time),
          side: String(row.side),
          price: Number(row.price),
          label_id: row.label_id === null || row.label_id === undefined ? null : Number(row.label_id),
          first_seen_at: Number(row.first_seen_at),
          last_seen_at: Number(row.last_seen_at ?? row.first_seen_at),
          bar_closed_at_first_seen: Number(row.bar_closed_at_first_seen ?? 0),
        }).changes;
      }
      for (const c of result.changes ?? []) {
        logChange.run({
          symbol, resolution,
          bar_time: Number(c.bar_time),
          seen_at: Number(c.seen_at),
          kind: String(c.kind),
          old: c.old === null || c.old === undefined ? null : String(c.old),
          new: c.new === null || c.new === undefined ? null : String(c.new),
        });
        counts.changed += 1;
      }
      for (const barTime of result.seen ?? []) {
        counts.touched += touch.run(Number(result.seenAt) || this.now(),
                                    symbol, resolution, Number(barTime)).changes;
      }
      for (const barTime of result.vanished ?? []) {
        counts.vanished += markGone.run(symbol, resolution, Number(barTime)).changes;
      }
    })();
    return counts;
  }

  /** What the watch has collected so far, for the report and a later panel line. */
  signalCounts(): { signals: number; live: number; vanished: number; changes: number } {
    const s = this.db.prepare(`
      SELECT COUNT(*) AS signals,
             SUM(CASE WHEN status='live' THEN 1 ELSE 0 END) AS live,
             SUM(CASE WHEN status='vanished' THEN 1 ELSE 0 END) AS vanished
      FROM gym_signal`).get() as { signals: number; live: number | null; vanished: number | null };
    const c = this.db.prepare('SELECT COUNT(*) AS n FROM gym_signal_change').get() as { n: number };
    return { signals: s.signals, live: s.live ?? 0, vanished: s.vanished ?? 0, changes: c.n };
  }

  /** Closes the handle. Tests use it; the app holds one open for its lifetime. */
  close(): void { this.db.close(); }
}
