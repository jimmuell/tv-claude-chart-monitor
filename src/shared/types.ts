export type AppStatus = 'active' | 'inactive';

export type AnalysisStatus = 'idle' | 'capturing' | 'analyzing' | 'complete' | 'error';

// ---------------------------------------------------------------------------
// IPC channel constants
// ---------------------------------------------------------------------------

export const IPC = {
  ANALYZE_RUN:               'analyze:run',
  ANALYZE_STATUS:            'analyze:status',
  SNAPSHOT_RAW:              'snapshot:raw',
  SCHEDULER_START:           'scheduler:start',
  SCHEDULER_STOP:            'scheduler:stop',
  ANALYSIS_PUSH:             'analysis:push',
  SCHEDULER_NEXT_TICK:       'scheduler:nextTick',
  ANNOTATE_TOGGLE:           'annotate:toggle',
  ANNOTATE_DRAW_ALL:         'annotate:drawAll',
  ANNOTATE_CLEAR_ALL:        'annotate:clearAll',
  ANNOTATE_TRADE_PLAN:       'annotate:tradePlan',
  ANNOTATE_CLEAR_TRADE_PLAN: 'annotate:clearTradePlan',
  SETTINGS_GET:              'settings:get',
  AI_WINDOW_STATUS:          'ai:windowStatus',
  SETTINGS_UPDATE:           'settings:update',
  SCHEDULER_PAUSE:           'scheduler:pause',
  SCHEDULER_RESUME:          'scheduler:resume',
  BRIDGE_RECONNECT:          'bridge:reconnect',
  SETTINGS_KEY_STATUS:       'settings:keyStatus',
  APP_VERSION:               'app:version',
  PNL_GET:                   'pnl:get',
  PNL_PUSH:                  'pnl:push',
  GDRIVE_EXPORT:             'gdrive:export',
  GDRIVE_STATUS:             'gdrive:status',
  GDRIVE_SIGNOUT:            'gdrive:signout',
  ANNOTATE_PATTERN_MARKERS:  'annotate:patternMarkers',
  ALERT_CREATE:              'alert:create',
  ALERT_REMOVE:              'alert:remove',
  AUTO_TRADE_TEST:           'autoTrade:test',
  AUTO_TRADE_STATUS:         'autoTrade:status',
  COOLDOWN_DELETE:           'cooldown:delete',
  COOLDOWN_STATUS:           'cooldown:status',
  TRADE_WINDOW_STATUS:       'tradeWindow:status',
  LOG_RENDERER:              'log:renderer',
  ORDER_IMPORT_GET:          'orderImport:get',
  ORDER_IMPORT_PUSH:         'orderImport:push',
  ORDER_IMPORT_SESSIONS:     'orderImport:sessions',
  ORDER_IMPORT_DETAIL:       'orderImport:detail',
  PNL_WINDOW_CLOSE:          'pnlWindow:close',
  /** GYM-PANEL-SHELL: the panel's Reports button opens the P&L window. */
  PNL_WINDOW_OPEN:           'pnlWindow:open',
  PAPER_MODE_GET:            'paperMode:get',
  PAPER_MODE_SET:            'paperMode:set',
  PAPER_MODE_PUSH:           'paperMode:push',
  CORRECTION_LIST:           'correction:list',
  CORRECTION_ADD:            'correction:add',
  CORRECTION_REMOVE:         'correction:remove',
  CORRECTION_SUGGESTION:     'correction:suggestion',
  /** Paper only: empties TVCM's own copy of the paper fills, at Jim's request. */
  PAPER_JOURNAL_FRESH:       'paperJournal:fresh',
  /** TVCM-57: box a pattern's own candles on Jim's chart, and take the box away again. */
  CHART_MARK_SHOW:           'chartMark:show',
  CHART_MARK_CLEAR:          'chartMark:clear',
  /** TVCM-58: every pattern of today's session, and the marks for them. */
  SESSION_PATTERNS_SCAN:     'sessionPatterns:scan',
  SESSION_MARKS_SHOW:        'sessionMarks:show',
  SESSION_MARKS_HIDE:        'sessionMarks:hide',
  /** TVCM-61: the analysis mode changed without the panel asking. */
  AI_WINDOW_STATUS_PUSH:     'ai:windowStatusPush',
  /** TVCM-64: Jim changed the chart's timeframe or symbol — TVCM's marks were stale. */
  CHART_CHANGED:             'chart:changed',
  /** GYM-SETUP-LIST: Jim's own short list of setups a trade can be tagged with. */
  GYM_SETUPS_LIST:           'gymSetups:list',
  GYM_SETUPS_ADD:            'gymSetups:add',
  GYM_SETUPS_RENAME:         'gymSetups:rename',
  GYM_SETUPS_RETIRE:         'gymSetups:retire',
  GYM_SETUPS_REMOVE:         'gymSetups:remove',
  /** GYM-TAG-BUTTON: one click names the setup being traded. */
  GYM_TAG_STATUS:            'gymTag:status',
  GYM_TAG_PENDING:           'gymTag:pending',
  GYM_TAG_TRADE:             'gymTag:trade',
  /** GYM-PNL-VIEW: the money for a range of trading days, and the opening balances. */
  GYM_PERIOD_PNL:            'gymPnl:period',
  GYM_BALANCES_GET:          'gymPnl:balances',
  GYM_BALANCE_SET:           'gymPnl:setBalance',
  GYM_TODAY:                 'gymPnl:today',
  /** GYM-REPORT-XLSX: write the period report as a spreadsheet Jim can keep. */
  GYM_EXPORT_XLSX:           'gymPnl:exportXlsx',
  /** GYM-REPORT-PDF: the same period, printed for paper. */
  GYM_EXPORT_PDF:            'gymPnl:exportPdf',
  /** GYM-FLAGS-VIEW: the costly-habit totals for a range, and the trades behind one. */
  GYM_HABITS:                'gymPnl:habits',
  GYM_HABIT_TRADES:          'gymPnl:habitTrades',
  /** GYM-COACH-CARD: which period the coach card is about. */
  GYM_COACH_BASIS:           'gymPnl:coachBasis',
  /** GYM-SHELL-COUNT: how many trades the record holds for one trading day. */
  GYM_DAY_TRADES:            'gymPnl:dayTrades',
} as const;

// ---------------------------------------------------------------------------
// CommentaryEngine output — matches the SYSTEM_PROMPT JSON schema exactly
// ---------------------------------------------------------------------------

/** One row of Jim's setup list, as the panel sees it (GYM-SETUP-LIST). */
export interface GymSetup {
  id: number;
  name: string;
  description: string | null;
  created_at: number;
  /** null while Jim still trades it; a timestamp once retired. */
  retired_at: number | null;
}

/** One paper segment's opening balance (GYM-PNL-VIEW). */
export interface GymSegmentBalance {
  segment: number;
  opening_balance: number;
  set_at: number;
  /** 'seeded' for the $1,000 a paper account opens at, 'jim' once he has set it. */
  source: string;
}

/** One trading day's line in the period report. */
export interface GymPeriodDay {
  sessionDate: string;
  traded: boolean;
  tradeCount: number;
  contracts: number;
  contractSides: number;
  grossPnl: number;
  fees: number;
  netPnl: number;
  resets: number;
}

/** One trade, named well enough for a report to point at it. */
export interface GymNamedTrade {
  trade_key: string | null;
  sessionDate: string | null;
  exitTime: string | null;
  side: string | null;
  contracts: number;
  netPnl: number;
}

/** Everything the period view draws, from one read (GYM-PNL-VIEW). */
export interface GymPeriodPnl {
  ok: boolean;
  error: string | null;
  from: string | null;
  to: string | null;
  tradeCount: number;
  roundTrips: number;
  contracts: number;
  contractSides: number;
  grossPnl: number;
  fees: number;
  netPnl: number;
  tradedDays: number;
  startingBalance: number | null;
  endingBalance: number | null;
  balanceBasis: string;
  balanceNote: string | null;
  largestWin: GymNamedTrade | null;
  largestLoss: GymNamedTrade | null;
  maxDrawdown: { amount: number; peak: number; trough: number;
                 peakAt: string | null; troughAt: string | null };
  blowOuts: number;
  resets: Array<{ at: number | null; sessionDate: string | null;
                  balanceBefore: number | null; balanceAfter: number | null;
                  lostFillCount: number; openQtyAtReset: unknown; note: string | null }>;
  segments: Array<{ segment: number; tradeCount: number; grossPnl: number;
                    fees: number; netPnl: number; contracts: number }>;
  days: GymPeriodDay[];
}

/** One costly-habit row for a period (GYM-FLAGS-VIEW). */
export interface GymHabitRow {
  flag: string;
  label: string;
  trades: number;
  tradesText: string;
  cost: number;
  costText: string;
}

/** The costly-habit block for a range. */
export interface GymHabits {
  rows: GymHabitRow[];
  totalCost: number;
  note: string;
}

/** One trade behind a habit row. */
export interface GymHabitTrade {
  trade_key: string;
  exit_time: string | null;
  side: string | null;
  contracts: number;
  net_pnl: number | null;
  cost_usd: number;
  rule: string | null;
}

/** What the panel's Setup control draws itself from (GYM-TAG-BUTTON). */
export interface SetupTagStatus {
  positionOpen: boolean;
  setups: GymSetup[];
  pendingSetupId: number | null;
  pendingSetupName: string | null;
  lastClosed: { trade_key: string; exit_time: string | null; side: string | null;
    net_pnl: number | null; setup_id: number | null; setup_name: string | null;
    /** GYM-SETUP-DETECT: what the app read off the chart, or null until it has. */
    setupLabel: string | null;
    /** GYM-TRADE-CRITIQUE: the verdict and the two lists, or null until written. */
    critique: { verdict: string | null; supports: string[]; against: string[] } | null } | null;
}

export type SetupVerdict =
  | 'valid_long'
  | 'valid_short'
  | 'valid_long_was'
  | 'valid_short_was'
  | 'no_trade'
  | 'wait';

export interface TradePlan {
  direction:  'long' | 'short' | 'none';
  /**
   * Numbers, or null. `commentary.js` coerces them, because these feed the chart bracket
   * and the recommendations table as well as the panel — and on 2026-12-02 the model sent
   * sentences (TVCM-59). When it does, the words are kept in the matching `*_text` field
   * so the panel can still show what it said.
   */
  entry:        number | null;
  stop:         number | null;
  target:       number | null;
  rr:           number | null;
  entry_text?:  string;
  stop_text?:   string;
  target_text?: string;
  rr_text?:     string;
  confidence: 'low' | 'medium' | 'high';
  rationale:  string | null;
}

export interface KeyLevel {
  label:    string;
  price:    number;
  color:    'green' | 'red' | 'yellow' | 'blue' | 'gray';
  action:   string;
  priority?: 'primary' | 'secondary';
}

export interface HighestProbabilityTrade {
  setup:       string;
  entry_zone:  string;
  stop:        string;
  targets:     string;
  bias:        'long' | 'short' | 'neutral';
  condition:   string;
}

export interface CandlestickPattern {
  name:       string;                            // e.g. "Bullish Engulfing"
  meaning:    string;                            // 1-sentence plain English for beginners
  signal:     'bullish' | 'bearish' | 'neutral';
  bar_offset: number;                            // 0 = just-closed bar, 1 = one bar back
  /**
   * Which candles this card is about, and whether TVCM's own rules agree with the AI —
   * attached by the main process from `pattern-map.js` (TVCM-55). Absent on a card that
   * predates the feature or when no bars were available.
   */
  view?: PatternView;
}

/** One pattern card resolved against the real candles behind it. */
export interface PatternView {
  /** The canonical patterns.js tag, e.g. 'three-white-soldiers'. */
  tag:           string;
  /** How many candles the pattern is. 1 when the name is not recognised. */
  candles:       number;
  known:         boolean;
  lengthUnknown: boolean;
  /** Index into `chart` of each of the pattern's own candles. */
  chartHighlight: number[];
  /** True / false from patterns.js, or null when it could not be checked. */
  confirmed:     boolean | null;
  confirmText:   string;
  /** The pattern's own candles, oldest first. */
  bars:          OhlcBar[];
  /** The pattern plus context, for the small chart. */
  chart:         OhlcBar[];
}

/** One candle, as the renderer draws it. */
export interface OhlcBar {
  time:  number;   // epoch SECONDS, as TradingView reports it
  open:  number;
  high:  number;
  low:   number;
  close: number;
}

/**
 * What the panel asks the chart to mark: the pattern card itself. The main process works
 * out the box from `view.bars` and the bar width from `view.chart`, so the renderer never
 * has to know how a box is built.
 */
export interface ChartMarkPayload {
  pattern: CandlestickPattern;
}

/** What came back. `removed` lists the TVCM shapes the call took off the chart. */
export interface ChartMarkResult {
  ok:       boolean;
  id?:      string | null;
  removed?: string[];
  error?:   string;
  message?: string;
}

/** What price did after a pattern, over the next N bars. Null fields mean "not yet". */
export interface PatternOutcome {
  pending:    boolean;
  barsSoFar:  number;
  barsWanted: number;
  maxFor:     number | null;
  maxAgainst: number | null;
  netAfter:   number | null;
  wentItsWay: boolean | null;
}

/** One pattern TVCM's own rules found in the session. */
export interface SessionPatternHit {
  tag:       string;
  title:     string;
  short:     string;
  signal:    'bullish' | 'bearish' | 'neutral';
  candles:   number;
  startTime: number;
  endTime:   number;
  high:      number;
  low:       number;
  outcome:   PatternOutcome;
}

/** Per pattern across the session: how often, how often it was right, by how much. */
export interface SessionPatternSummary {
  tag:        string;
  title:      string;
  short:      string;
  signal:     'bullish' | 'bearish' | 'neutral';
  count:      number;
  settled:    number;
  wentItsWay: number;
  avgMove:    number | null;
  rate:       number | null;
  line:       string;
}

/** The whole scan, plus an honest note of how much of the session it could see. */
export interface SessionPatternScan {
  ok:            boolean;
  error?:        string;
  sessionDate:   string | null;
  outcomeBars:   number;
  barsScanned:   number;
  barsInSession: number;
  coveredFrom:   number | null;
  coveredTo:     number | null;
  /** True when the bars TradingView holds do not reach back to the session open. */
  partial:       boolean;
  timeframe:     string | null;
  hits:          SessionPatternHit[];
  summary:       SessionPatternSummary[];
}

/** Which of the session's patterns to put on the chart. */
export interface SessionMarksRequest {
  tags?:    string[];
  signals?: Array<'bullish' | 'bearish' | 'neutral'>;
  cap?:     number;
}

/** What was actually drawn. */
export interface SessionMarksResult {
  ok:      boolean;
  error?:  string;
  shown:   number;
  total:   number;
  capped:  boolean;
  note:    string | null;
  created: number;
  removed: number;
  kept:    number;
  scan?:   SessionPatternScan;
}

/** A chart TVCM's drawings belonged to: which instrument, on which timeframe. */
export interface ChartIdentity {
  symbol:    string;
  timeframe: string;
}

/**
 * TVCM-64: Jim changed the chart under TVCM's own marks, so they were swept and the
 * panel has to re-scan for the chart that is actually there now.
 */
export interface ChartChange {
  from: ChartIdentity;
  to:   ChartIdentity;
  symbolChanged:    boolean;
  timeframeChanged: boolean;
}

/** Which mode TVCM's analysis is in, decided once in ai-gate.js (TVCM-61). */
export interface AiMode {
  mode:             'off' | 'closed' | 'auto' | 'auto-offhours' | 'manual';
  /** The strip's one sentence, e.g. "AUTO · every bar · until 4:30 PM CT". */
  headline:         string;
  /** "9:17 AM CT", or "none yet" — always present, in every mode. */
  lastAnalysisText: string;
  autoOffHours:     boolean;
  /** True when turning the off-hours switch on would actually do something. */
  canAutoOffHours:  boolean;
  manualAllowed:    boolean;
  /** "AI today: 312 in-window · 48 off-hours", so the cost is in front of Jim. */
  callsText:        string;
}

export interface PatternMarker {
  bar_offset: number;
  label:      string;   // max 12 chars (Pine indicator constraint)
  signal:     1 | -1 | 0;  // 1 = bullish, -1 = bearish, 0 = neutral
}

// Payload for 'suggest_level' special cards (Phase 4b.2)
export interface SuggestedLevel {
  price:          number;
  kind:           'support' | 'resistance';
  touchCount:     number;
  firstTouchTime: string | null;
  lastTouchTime:  string | null;
  strength:       number | null;
}

// Payload for 'lifecycle' special cards (Phase 4b.3.b)
export interface LifecycleEvent {
  directive:        'remove' | 'refine' | 'recategorize';
  tracked_level_id: string | null;
  price:            number | null;
  prior_kind:       string | null;
  new_kind:         string | null;
  zone_top:         number | null;
  zone_bottom:      number | null;
  rationale_short:  string;
  evidence:         Record<string, unknown>;
}

export interface CommentaryResult {
  // Standard fields — always present
  headline:                   string;
  objective:                  string;
  steps_what_happened:        string[];
  setup_verdict:              SetupVerdict;
  entry_was:                  string | null;
  what_now:                   string;
  what_not:                   string;
  next_trigger:               string | null;
  key_lesson:                 string | null;
  bottom_line:                string;
  trade_plan:                 TradePlan | null;
  key_levels_to_watch:        KeyLevel[] | null;
  structure_read?:            string;
  highest_probability_trade?: HighestProbabilityTrade | null;
  confidence:                 number;

  // Detected candlestick patterns (optional — null for special-card kinds)
  candlestick_patterns?: CandlestickPattern[] | null;

  // Special-card discriminator (undefined for normal LLM-generated cards)
  kind?: 'suggest_level' | 'lifecycle';

  // Present when kind === 'suggest_level'
  suggested_level?:  SuggestedLevel;
  suggested_levels?: SuggestedLevel[];

  // Present when kind === 'lifecycle'
  lifecycle_event?: LifecycleEvent;
}

// ---------------------------------------------------------------------------
// P&L tracking types
// ---------------------------------------------------------------------------

export interface FeeBreakdown {
  perContractRate: number;  // $ per contract PER SIDE
  contractCount:   number;  // contract-sides today (a 5-lot round trip = 10)
  variableFees:    number;  // perContractRate × contractCount
  liquidatedContracts: number; // contracts AMP closed itself at the 15:55 CT cutoff
  liquidationFees: number;  // $2.50 × liquidatedContracts — AMP really debits this
  dailyFixed:      number;  // flat daily + amortized data feed — reported only, NOT charged
  totalFees:       number;  // variableFees + liquidationFees; dailyFixed is excluded
}

export interface PnlSnapshot {
  sessionDate:     string;   // 'YYYY-MM-DD'
  tradeCount:      number;   // round-trips detected
  grossPnl:        number;   // from TV Realized PnL
  unrealizedPnl:   number;   // from TV Unrealized PnL
  fees:            FeeBreakdown;
  netPnl:          number;   // grossPnl − fees.totalFees
  breakevenPoints: number;   // points on next 1-RT trade to reach net zero
  dataAvailable:   boolean;
  accountType:     'amp_live' | 'paper' | null;
  message?:        string;   // e.g. "trading panel not open"
}

/** One session's numbers as computed from a TradingView Order history export. */
export interface ImportedSession {
  sessionDate:         string;  // 'YYYY-MM-DD', the day the 17:00→17:00 session ends
  fillCount:           number;
  buys:                number;  // contracts bought
  sells:               number;  // contracts sold
  avgBuy:              number | null;
  avgSell:             number | null;
  grossPnl:            number;  // realized, FIFO
  contractSides:       number;  // buys + sells
  roundTrips:          number;  // contractSides / 2, for display only
  fees:                number;
  netPnl:              number;
  openPositionAtStart: number;
  openPositionAtEnd:   number;  // signed contracts still open when the session ended
  // --- paper only, absent on every live session (TVCM-50) ---
  /** Subtotals either side of a paper account reset. Absent, or length > 1. */
  paperSegments?: PaperSegmentSubtotal[];
  /** "Paper account reset at 1:42 PM CT" — one line per reset in this session. */
  paperResets?:   string[];
}

/** One stretch of a paper session between resets, priced on its own. */
export interface PaperSegmentSubtotal {
  index:         number;
  endedByReset:  boolean;
  grossPnl:      number;
  fees:          number;
  netPnl:        number;
  contractSides: number;
  openAtEnd:     number;
}

/** One fill as the engine parsed it, for the raw-rows view. */
export interface ImportedFill {
  orderId:     string;
  symbol:      string;
  side:        'Buy' | 'Sell';
  qty:         number;
  price:       number;
  fillTime:    string;   // 'YYYY-MM-DD HH:MM:SS', Chicago wall clock
  sessionDate: string;
  status:      string;   // TradingView's Status; a Cancelled row can still have filled
  orderType:   string;
}

/** One flat-to-flat trade: opens when the position leaves zero, closes when it returns. */
export interface ImportedTrade {
  id:              number;
  status:          'OPEN' | 'CLOSED';
  direction:       'long' | 'short';
  sessionDate:     string | null;   // the session it CLOSED in; null while open
  openSessionDate: string;
  crossesBoundary: boolean;
  /** Paper only: TradingView's paper account was reset while this trade was open, so it
   *  will never get an exit and none is invented (TVCM-50). */
  endedByReset?:   boolean;
  openTime:        string;
  closeTime:       string | null;
  entryQty:        number;
  exitQty:         number;
  avgEntry:        number | null;
  avgExit:         number | null;   // null while open — never guessed
  maxPositionSize: number;          // peak exposure, not contracts entered
  contractSides:   number;
  gross:           number | null;   // null while open
  fees:            number;          // sides already filled; a cost, not a forecast
  net:             number | null;   // null while open
  orderIds:        string[];
}

/** How a session's trade list relates to its statement-matching total. */
export interface SessionBoundary {
  /** P&L carried in from or out to other sessions by trades that spanned 17:00 CT. */
  boundaryNet:      number;
  outboundTradeIds: number[];
  inboundTradeIds:  number[];
  tradeCount:       number;
  openTradeIds:     number[];
}

/** One row of the past-days picker. */
export interface SessionListItem {
  sessionDate:       string;
  /** Null only for a ledger day TVCM refused to price — never a stand-in for zero. */
  netPnl:            number | null;
  grossPnl:          number | null;
  fees:              number | null;
  contractSides:     number | null;
  tradeCount:        number | null;
  openPositionAtEnd: number | null;
  // --- the daily ledger's columns, absent for a day that only the export holds ---
  /** AMP's own net for the day: opening(next) − opening(day). Null until AMP rolls. */
  ampNet?:           number | null;
  /** TVCM's net less AMP's. Null when either side has no figure. */
  ledgerDifference?: number | null;
  ledgerStatus?:     DailyLedgerStatus | null;
  /** The sentence behind the status: "matches AMP to the cent", or the reason there is none. */
  ledgerNote?:       string | null;
  ledgerSource?:     string | null;
}

/** What is known about one day in the daily ledger. */
export type DailyLedgerStatus = 'ok' | 'differs' | 'not-priced' | 'awaiting-amp' | 'no-trading';

/**
 * One completed session, written down at the roll and reconciled against AMP's own cash
 * movement the next morning. Every money figure is null when `priced` is false: a figure
 * nobody can stand behind is not stored as though it were one (TVCM-49).
 */
export interface DailyLedgerEntry {
  sessionDate:         string;
  /** True when the source saw this session from its FIRST row. */
  priced:              boolean;
  status:              DailyLedgerStatus;
  /** Why there is no figure, when there is none. Null when priced. */
  reason:              string | null;
  grossPnl:            number | null;
  fees:                number | null;
  netPnl:              number | null;
  contractSides:       number | null;
  liquidatedContracts: number | null;
  liquidationFee:      number | null;
  openPositionAtEnd:   number | null;
  tradeCount:          number | null;
  savedAt:             number | null;
  /** Where the figures came from: 'live-feed', 'csv', or a named back-fill. */
  source:              string | null;
  ampNet:              number | null;
  ampFromSession:      string | null;
  ampToSession:        string | null;
  /** The sessions AMP's one cash movement covers, when it covers more than this day. */
  ampSpans:            string[] | null;
  difference:          number | null;
  code:                string | null;
}

/** Everything the Order History window needs for one session. */
export interface SessionDetail {
  sessionDate: string;
  session:     ImportedSession | null;
  trades:      ImportedTrade[];
  fills:       ImportedFill[];
  boundary:    SessionBoundary | null;
}

/** The state of the order-history import: what was read, when, and whether it worked. */
export interface OrderImportState {
  /** The session being shown — the current one, or the newest in the file when the market is shut. */
  session:        ImportedSession | null;
  /** True when `session` is an earlier session shown because the current one has no fills. */
  isFallback:     boolean;
  /** The session date "now" belongs to, regardless of whether it has any fills. */
  currentSession: string | null;
  importedAt:     number | null;   // epoch ms of the last SUCCESSFUL import
  fileName:       string | null;
  filePath:       string | null;
  fillCount:      number;          // fills in the whole file
  skippedRows:    number;
  sessionCount:   number;
  /** Set when the most recent attempt failed; the numbers above are then the last good ones. */
  errorCode:      string | null;
  errorMessage:   string | null;
  /** Epoch ms of the last attempt, successful or not. */
  lastAttemptAt:  number | null;
  watchFolder:    string | null;
}

/** A fill that really happened but is missing from TradingView's records. */
export interface Correction {
  id:          string;
  mode:        'live' | 'paper';
  side:        'Buy' | 'Sell';
  qty:         number;
  price:       number;
  fillTime:    string;        // "YYYY-MM-DD HH:MM:SS", Chicago wall clock
  sessionDate: string;
  symbol:      string;
  reason:      string;
  source:      'inferred from balance' | 'entered by Jim' | 'AMP statement';
  status:      'suggested' | 'added' | 'confirmed';
  windowFrom:  string | null;
  windowTo:    string | null;
  createdAt:   number | null;
}

/** What one trading session opened with, or why TVCM will not say. */
export interface OpeningBalanceRecord {
  sessionDate: string;
  /** The account balance at the session open; null when it is not known. */
  balance:     number | null;
  known:       boolean;
  source:      'feed' | null;
  /** Why it is unknown, in Jim's words. Null when it is known. */
  reason:      string | null;
  capturedAt:  number | null;
}

/** The opening balance actually in use, and which of the three sources won. */
export interface ResolvedOpeningBalance {
  balance: number | null;
  source:  'override' | 'feed' | 'manual' | null;
  known:   boolean;
  reason:  string | null;
}

/** What TVCM thinks is missing, offered to Jim and never applied on its own. */
export interface MissingFillSuggestion {
  side:        'Buy' | 'Sell';
  qty:         number;
  price:       number | null;
  needsPrice:  boolean;
  windowFrom:  string | null;
  windowTo:    string | null;
  unmatchedOrderId?: string | null;
  brokerGross?: number;
  text:        string;
}

/** Why the live feed is or is not reading right now. */
export type LiveFeedGate =
  | 'ok'            // the broker matches the mode and was read
  | 'replay'        // TradingView is in Bar Replay — not available, not a fault
  | 'mismatch'      // the paper toggle disagrees with TradingView's account
  | 'unknown'       // a broker id this build does not recognise
  | 'absent'        // no broker connected
  | 'unreadable'    // the API or the execution shape is not what we know
  | 'disconnected'; // CDP could not be reached

/**
 * What the live order feed knows. Held per mode and NEVER shared between them: a paper
 * reading and a live reading are different accounts' money.
 */
export interface LiveFeedState {
  mode:              'live' | 'paper';
  brokerId:          string | null;
  account:           string | null;
  available:         boolean;
  state:             LiveFeedGate;
  /** Plain English, for the tooltip. Null when everything is fine. */
  reason:            string | null;
  /** What Jim should do about a mismatch, in one sentence. */
  switchHint:        string | null;
  /** The CURRENT session as the feed computes it; past days never come from here. */
  session:           ImportedSession | null;
  /** The newest session the feed CAN see, shown only when the market is shut. */
  fallbackSession:   ImportedSession | null;
  currentSession:    string | null;
  /** Which collection the fills came from: AMP uses orders(), paper uses allExecutions(). */
  source:            'orders' | 'executions' | null;
  executionCount:    number;
  fillCount:         number;
  skippedCount:      number;
  openPositionCount: number | null;
  /** The broker's own realized figure for the session, summed across symbols. */
  brokerProfit:      number | null;
  /** The broker's own live signed open quantity, for the position cross-check. */
  brokerQty:         number | null;
  /** Set when TVCM's open quantity and the broker's have disagreed for too long. */
  positionMismatch:  { since: number; engineQty: number; brokerQty: number } | null;
  /** The fill TVCM believes is missing. Shown to Jim; never applied without his click. */
  suggestion:        MissingFillSuggestion | null;
  /** Ids of the corrections included in this reading's numbers. */
  appliedCorrections: string[];
  /** GYM-EXIT-TYPE (paper only): orderId -> order type/parentType, for labelling old trades. */
  orderTypeIndex?: Record<string, { orderType: number; parentType: number | null }> | null;
  /** TVCM-66: corrections the rules refused, so the Add button can say which rule. */
  correctionsWithheld?:   string[];
  correctionsSuperseded?: string[];
  /** Whether the feed's arithmetic agrees with the broker's, and why not. */
  crossCheck:        { state: 'ok' | 'disagree' | 'blind' | 'unavailable'; code: string | null; delta: number | null; message: string | null } | null;
  /** Epoch ms of the last SUCCESSFUL read. */
  readAt:            number | null;
  lastAttemptAt:     number | null;
  errorCode:         string | null;
  errorMessage:      string | null;
  warn:              boolean;
}

/** The single view the tray, the panel and the Order History window all render. */
export interface MergedPnlState {
  mode:               'live' | 'paper';
  session:            ImportedSession | null;
  source:             'feed' | 'csv' | 'none';
  isFallback:         boolean;
  currentSession:     string | null;
  /** Epoch ms the displayed number was produced — the feed read, or the CSV import. */
  asOf:               number | null;
  asOfSource:         'feed' | 'csv' | null;
  disagreement:       { code: string; feedNet: number; csvNet: number; delta: number; sessionDate: string | null } | null;
  /** True when the number is the feed's last reading for today rather than a live one. */
  lastKnown:          boolean;
  feedStale:          boolean;
  feedState:          LiveFeedGate | null;
  feedReason:         string | null;
  switchHint:         string | null;
  pastSessionsSource: 'ledger+csv' | 'csv' | null;
  /** True when no account can be read, so no figure is shown and the instruction is. */
  accountGateShut: boolean;
  /** Which gate state shut it — 'mismatch', 'absent' or 'unknown'. Null when open. */
  gateState: string | null;
  /** TradingView's broker, so the instruction can name what to switch away from. */
  feedBrokerId: string | null;
  errorCode:          string | null;
  errorMessage:       string | null;
  warn:               boolean;
}

// ---------------------------------------------------------------------------
// App settings — persisted to userData/settings.json
// ---------------------------------------------------------------------------

export type KeyStatus = 'env' | 'override' | 'missing';

export type TradeSession = 'number' | 'full' | 'all';

export interface AppSettings {
  /** GYM-PANEL-SHELL: show the old panel layout exactly, as a safety net. Default off. */
  classicPanel?:       boolean;
  autoDraw:            boolean;
  autoRefresh:         boolean;
  persistLevels:       boolean;
  notifications:       boolean;
  autoTrade:           boolean;  // auto-submit market order on valid_long / valid_short
  /** AI chart analysis at all. On by default; a kill switch rather than the budget. */
  aiAnalysisEnabled:   boolean;
  /** America/Chicago "HH:MM". Inside this window the scheduler may analyse on bar close. */
  aiAutoWindowStart:   string;
  aiAutoWindowEnd:     string;
  autoTradeTestMode:   boolean;  // show Long/Short quick-fire buttons in panel header
  autoTradeStopDollars:   number;  // stop loss in $ per contract (default 15.00)
  autoTradeTargetDollars: number;  // take profit in $ per contract (default 30.00)
  autoTradeTrailingStop:  boolean; // use trailing stop instead of static SL (default false)
  tradeSession:           TradeSession; // auto-trade time window: 'number' | 'full' | 'all'
  cdpPort:             number;
  lineThickness:       1 | 2 | 3;
  labelSize:           'small' | 'normal' | 'large';
  apiKeyOverride:      string;
  // P&L / fee settings
  feePerContractSide:  number;   // $ per contract PER SIDE, default 0.59 (AMP); $1.18 round trip
  // $ per contract AMP closes itself at the 15:55 CT cutoff. Default 2.50, statement-proven.
  feeLiquidationPerContract: number;
  feeLiquidationDaily: number;   // $/day, default 0 — AMP bills none; excluded from net
  feeDataMonthly:      number;   // $/month, default 0 — AMP bills none; excluded from net
  feeTradingDays:      number;   // trading days/month, default 21 (only amortises feeDataMonthly)
  subtractCommissions: boolean;  // deduct commissions from pnl_net; default false (off for paper trading)
  pnlVisible:          boolean;  // legacy: the panel's P&L bar is gone; kept so old settings.json still parses
  // Order-history import (the source of truth for P&L and fees)
  orderImportEnabled:       boolean;  // watch for exports at all; default true
  orderImportFolder:        string;   // '' means ~/Downloads
  orderImportStaleMinutes:  number;   // menu bar warns past this age while the market is open; default 30
  /** Read TradingView's executions directly instead of waiting for a CSV export; default true. */
  liveFeedEnabled:          boolean;
  /** Seconds between live-feed reads; default 5. */
  liveFeedPollSeconds:      number;
  /** TVCM-58: how many bars after a pattern count as "what happened next". */
  patternOutcomeBars:       number;
  /**
   * TVCM-61: analyse every bar OUTSIDE 07:30–16:30 too, for the overnight session.
   * Default off, and it switches itself off again — see `autoOffHoursSetAt`.
   */
  autoOffHours:             boolean;
  /** When the switch was last turned on, so "off at the next 7:30" can be worked out. */
  autoOffHoursSetAt:        number | null;
  /** TVCM-63: spell pattern names out on the chart instead of abbreviating them. */
  patternFullNames:         boolean;
  /** Paper mode: read the paper account instead of AMP Live. Never mixed with live. */
  paperMode:                boolean;
  /**
   * The previous trading day's closing balance, for solving a missing fill's price.
   * Legacy and hand-typed: TVCM now records each session's opening balance itself, and
   * this is only read for sessions it never saw the start of.
   */
  prevDayBalance:           number | null;
  /**
   * Jim's correction to one session's opening balance, stamped with the session it
   * belongs to so it can never silently apply to a different day.
   */
  openingBalanceOverride:   { sessionDate: string; balance: number } | null;
  /** The rules lever. Applied AFTER analysis; blocked calls are saved and graded anyway. */
  rules:               TradingRules;
}

/** Rules that decide whether the app would have acted on a call. */
export interface TradingRules {
  enabled:          boolean;
  /** Normalised setup_key values the app must not act on. */
  blockedSetupKeys: string[];
  /** Calls below this confidence are blocked. 0 disables the check. */
  minConfidence:    number;
  /** America/Chicago, inclusive, "HH:MM". */
  windowStart:      string;
  /** America/Chicago, exclusive, "HH:MM". */
  windowEnd:        string;
}

// ---------------------------------------------------------------------------
// Annotation types — used by annotator.ts and renderer
// ---------------------------------------------------------------------------

export interface LevelAnnotation {
  slotIndex: number; // 1–8, maps to Pine Script slot
  price:     number;
  kind:      string; // 'support' | 'resistance' | 'neutral'
  label:     string;
  visible:   number; // 1 = draw, 0 = hide
  priority:  string; // 'primary' | 'secondary'
}

export interface AlertCreatePayload {
  price: number;
  label: string;
}

export type AlertCreateResult =
  | { ok: true;  alertId: string }
  | { ok: false; error: string };

// ---------------------------------------------------------------------------
// Wrapper returned from bridge.runAnalysis()
// ---------------------------------------------------------------------------

export interface AnalysisResult {
  symbol:         string;
  timeframe:      string;
  closedBarPrice: number;
  /** Epoch ms when the current open bar closes (lastBarOpenSecs + resolution*60)*1000). Zero when unavailable (daily/weekly). */
  barCloseMs:     number;
  /** True when the TradingView chart is in Replay mode. Bar timestamps are then
   *  historical, so barCloseMs cannot be used for scheduling — see Scheduler. */
  replayMode:     boolean;
  /** Open time (epoch SECONDS) of the bar this analysis describes. The scheduler
   *  uses it to detect replay progress; zero when unavailable. */
  closedBarTime:  number;
  commentary:     CommentaryResult;
  /** True when the rules lever would have stopped the app acting on this call. */
  blocked?:       boolean;
  /** Which rule fired, in plain English. */
  blockedReason?: string | null;
  /** Rules in force when this call was made. */
  rulesVersion?:  string;
  /** Milliseconds the analysis took, used for the replay pacing warning. */
  analysisMs?:    number;
  /** Set when manual replay stepping outran the analysis and skipped bars. */
  pacingWarning?: string | null;
  /**
   * The recent CLOSED bars, oldest first — the forming bar is excluded, so `bar_offset 0`
   * is simply the last element. Carried so the panel can draw a pattern's real candles
   * without a second read and without any AI call (TVCM-55).
   */
  closedBars?: OhlcBar[];
  /**
   * How many times TVCM's own rules saw each pattern tag in `closedBars`, for the
   * "Candle patterns" view. The detector's tally, never the model's (TVCM-55).
   */
  patternCounts?: Record<string, number>;
}

// ---------------------------------------------------------------------------
// Auto-trade
// ---------------------------------------------------------------------------

export type AutoTradeOutcome = 'submitted' | 'skipped' | 'error';

/**
 * The result of one auto-trade decision, including WHY it went that way.
 *
 * Every guard used to fail silently to the console, which made "why isn't it
 * trading?" unanswerable without a code trace. This is pushed to the renderer
 * on every decision so the reason is visible in the panel.
 */
export interface AutoTradeAttempt {
  outcome: AutoTradeOutcome;
  /** Short human-readable reason, shown verbatim in the UI. */
  reason:  string;
}

export interface AutoTradeStatus extends AutoTradeAttempt {
  /** Epoch ms when the decision was made. */
  at:         number;
  direction?: 'long' | 'short';
}

export interface GDriveStatus {
  authenticated: boolean;
  email?: string;
}

// ---------------------------------------------------------------------------
// window.api surface (preload / renderer contract)
// ---------------------------------------------------------------------------

export interface ElectronAPI {
  requestAnalysis(): Promise<AnalysisResult>;
  getSnapshot(): Promise<unknown>;
  onStatus(cb: (status: AnalysisStatus) => void): () => void;
  onAnalysis(cb: (result: AnalysisResult) => void): () => void;
  /** nextMs: epoch ms of the next scheduled refresh */
  onNextTick(cb: (nextMs: number) => void): () => void;
  /** Write a single slot to the TA Levels Pine indicator */
  toggleLevel(slotIndex: number, price: number, kind: string, label: string, visible: number, priority: string): Promise<void>;
  /** Write all levels at once (all 32 inputs) */
  drawAllLevels(levels: LevelAnnotation[]): Promise<void>;
  /** Zero out all 8 slots */
  clearAllLevels(): Promise<void>;
  getSettings(): Promise<AppSettings>;
  updateSettings(partial: Partial<AppSettings>): Promise<AppSettings>;
  pauseScheduler(): Promise<void>;
  resumeScheduler(): Promise<void>;
  reconnectBridge(): Promise<void>;
  getKeyStatus(): Promise<KeyStatus>;
  getAppVersion(): Promise<string>;
  /** Draw entry/stop/target bracket on chart (writes in_43–in_45) */
  writeTradePlan(entry: number, stop: number, target: number): Promise<void>;
  /** Clear bracket — zeros out in_43–in_45 */
  clearTradePlan(): Promise<void>;
  getPnl(): Promise<PnlSnapshot>;
  onPnlUpdate(cb: (snapshot: PnlSnapshot) => void): () => void;
  exportToDrive(): Promise<{ filePath?: string; cancelled?: boolean }>;
  /** Write up to 4 candle pattern markers to the TA Levels Pine indicator (in_46–in_57) */
  writePatternMarkers(markers: PatternMarker[]): Promise<void>;
  createAlert(payload: AlertCreatePayload): Promise<AlertCreateResult>;
  removeAlert(price: number): Promise<void>;
  testAutoTrade(direction: 'long' | 'short', stop: number, target: number, entry: number): Promise<AutoTradeAttempt>;
  /** Fires on every auto-trade decision, including the ones that decline to trade. */
  onAutoTradeStatus(cb: (status: AutoTradeStatus) => void): () => void;
}

// ---------------------------------------------------------------------------
// Trade Journal — trade record persisted to userData/trades.db
// ---------------------------------------------------------------------------

/** Data captured at the moment a market order is submitted */
export interface TradeEntry {
  symbol:        string;         // "MES", "ES", etc.
  timeframe:     string;         // "1", "5", "15", "60", "1D"
  direction:     'long' | 'short' | 'unknown';  // 'unknown' when all signals dark
  entry_price:   number | null;  // intended entry price (live price from order executor)
  stop_price:    number | null;  // computed stop in dollars
  target_price:  number | null;  // computed target in dollars
  trailing_stop: boolean;
  rr_planned:    number | null;  // risk:reward ratio from TradePlan.rr

  // From CommentaryResult
  verdict:       'valid_long' | 'valid_short' | 'manual';
  headline:      string | null;  // ~90-char Claude summary
  objective:     string | null;  // 2-4 sentence context
  steps_json:    string | null;  // JSON-encoded string[] (steps_what_happened)
  structure:     string | null;  // structure_read
  rationale:     string | null;  // TradePlan.rationale
  patterns_json: string | null;  // JSON-encoded string[] (candlestick pattern names)
  confidence:    number | null;  // 0–1

  // Provenance — optional so existing callers (auto-trade path) can omit
  account_type?:     'amp_live' | 'paper' | null;
  qty?:              number | null;
  direction_source?: 'positions_panel' | 'order_history' | 'cached' | 'unknown' | null;
  entry_source?:     'observed' | 'rescued' | null;
  needs_review?:     boolean;
}

/** Data captured when a position closes.
 *  r_multiple is NOT included — it is computed internally by TradeStore
 *  from the trade's own entry_price, stop_price, and pnl_gross. */
export interface TradeExit {
  exit_at:    number;   // Unix ms
  pnl_gross:  number;   // gross P&L in dollars
  pnl_net:    number;   // net P&L (after fees)
}

/** A critique returned from Claude on demand */
export interface TradeCritique {
  text:       string;
  created_at: number;  // Unix ms
}

/** Full trade record as stored and returned by TradeStore */
export interface TradeRecord extends TradeEntry {
  id:           number;   // SQLite autoincrement
  created_at:   number;   // Unix ms — when order was submitted

  // Provenance — always present in stored records
  account_type:     'amp_live' | 'paper' | null;
  qty:              number | null;
  direction_source: 'positions_panel' | 'order_history' | 'cached' | 'unknown' | null;
  entry_source:     'observed' | 'rescued' | null;
  needs_review:     boolean;

  // Exit fields (null until position closes)
  exit_at:      number | null;
  exit_price:   number | null;
  exit_source:  'derived' | null;  // how exit_price was computed
  pnl_gross:    number | null;
  pnl_net:      number | null;
  r_multiple:   number | null;     // computed from entry/stop; null when either unknown

  // User-added fields
  notes:        string | null;
  tags_json:    string | null;   // JSON-encoded string[]
  critique_json: string | null;  // JSON-encoded TradeCritique
}

/** Aggregate stats over the recorded trades, from TradeStore.getStats(). */
export interface TradeStats {
  totalTrades:      number;
  winCount:         number;   // pnl_net > 0
  lossCount:        number;   // pnl_net < 0
  openCount:        number;   // trades without exit_at
  winRate:          number;   // 0–1, wins/(wins+losses), excludes scratches and open
  avgR:             number;   // average non-null r_multiple for closed trades
  totalNetPnl:      number;   // sum of pnl_net
  needsReviewCount: number;   // trades with needs_review=1 OR direction='unknown'

  byPattern: Array<{
    pattern:   string;
    count:     number;
    wins:      number;
    winRate:   number;
    avgR:      number;
  }>;

  byHour: Array<{
    hour:      number;    // 0–23 (CST)
    count:     number;
    avgNetPnl: number;
  }>;

  equityCurve: Array<{
    date:         string;  // 'YYYY-MM-DD'
    cumulativeNet: number;
  }>;
}
