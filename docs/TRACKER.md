# TradingGYM — Project Tracker

Source of truth for what is built, in progress and next. Product spec: `docs/PRD-tradinggym-poc.md`
(live copy: https://claude.ai/artifact/LNtxbm4cjgVjKmj4Sd8NLv).

## Rules
- Every task is small: Claude Code should finish it in **5–10 minutes**. If a task grows bigger, stop, report, and split it.
- Each task has an ID made of a short name, e.g. `GYM-TRADE-STORE`. The prompt file is `reports/prompts/PROMPT-N.md`;
  its header and terminal line read `PROMPT N · GYM-<NAME>`.
- Every prompt's last task: update this file — set status, date, prompt number, one-line result.
- Tests: anything touching SQLite must pass `npm run test:all` (plain `npm test` skips the SQLite tests).
- Split rule: building and verifying/shipping are separate tasks when together they would pass 10 minutes.
- Status: `todo` · `doing` · `done` · `blocked` · `split`.

## Before TradingGYM work (open TVCM fixes)
| ID | What it does | Prompt | Status | Result |
|---|---|---|---|---|
| TVCM-67 PANEL-OPEN | Panel window opens when "Show Panel" is clicked | 64 | done | 2026-12-10 v0.3.8-pnl — panel was opening on another desktop; fixed |
| TVCM-68 PAPER-RECON | Explain the $22.50 / 1-contract gap on 12-10 paper | 65 | done | 2026-12-10 — no gap; matches TradingView to the cent (gap was trades after the export) |

## Phase 1 — Tag, capture, save
| ID | What it does | Prompt | Status | Result |
|---|---|---|---|---|
| GYM-DOCS-IN-REPO | PRD + this tracker committed; CLAUDE.md points to them | — | done | Done by Claude Chat 2026-12-11 |
| GYM-TRADE-STORE | Each closed paper trade saved as one record (entry, exit, side, size, fees, result) | 66 | done | 2026-12-11 — `gym_trades` table in its own `userData/gym.db`; 82 trades backfilled, matches priceAll to the cent on all 3 sessions |
| GYM-EXIT-PROBE | Read-only: find what TradingView data shows how a paper trade ended (stop, target, by hand) | 67 | done | 2026-12-11 — 12/12 exits classifiable from order type; must be captured at fill time (history keeps only 100 orders) |
| GYM-EXIT-CAPTURE | Save each fill's order type, status and bracket link at the moment it fills | 68 | done | 2026-12-11 — captured in the page expression and stored on every new paper fill; live check 80/158 executions resolved (12 limit, 58 market, 10 stop), 0 invariant violations |
| GYM-EXIT-TYPE | Label each saved trade: stop / target / by hand; older trades outside the 100-order window stay unknown | 69 | done | 2026-12-11 — exit_type live and verified against the probe (12-11: 5 by_hand, 7 target, 0 stop); 46 of 88 labelled, 42 honestly unknown. **exit_bracket is wrong (always 0) — open defect, see report §7.2.** Restart refused (not flat): the code fix takes effect at next restart |
| GYM-BRACKET-FIX | Fix: bracket exits are always marked 0 (order link lost on the way to the store) | 70 | done | 2026-12-11 — the order index let ordersHistory() win, and history has parentType stripped (0 of 100 rows carry one). Live copy now wins; 6 bracket targets marked, including the four the probe found |
| GYM-FEED-SWEEP | Read-only: find any more 'same rule written twice' bugs in the live feed before adding candles | 71 | done | 2026-12-11 — one real issue (side rule at paper reset), not losing data; nothing blocks candles |
| GYM-SIDE-RULE | One buy/sell rule everywhere (protects paper resets) + missing exit-column test | 72 | done | 2026-12-11 — signedQtyOf now uses decodeSide and skips what it refuses (side 0/null no longer counts as a buy); reset rows carry refusedSideCount; EXIT_COLUMNS ↔ classifyExit test added |
| GYM-CANDLE-SNAP | Attach candles ~30 before entry to ~10 after exit | 73 | done | 2026-12-11 — gym_trade_candles in gym.db; snapshots ride the feed tick once a trade is 10 bars old. Live: 12 saved, 0 partial, 525 bars, OHLC spot-check 3/3 exact. Backfill of the 80 older trades left to run on its own |
| GYM-CANDLE-EMPTY | Stop saving empty candle snapshots for old trades | 74 | done | 2026-12-11 — a 0-bar window writes nothing and the trade keeps its slot; unreachable trades remembered for the session. Cleanup also runs at startup, because the running build keeps writing them until TVCM is restarted (Jim was short 5, so no restart) |
| GYM-CONTEXT-SNAP | Attach AI read, patterns, nearby levels, time of day at entry | 75 | split | 2026-12-11 — time of day and the AI read done (projected 95 of 96 trades find a read before entry); patterns and levels/ORB left as GYM-CONTEXT-MORE. Jim was short 10, so takes effect at next restart |
| GYM-CONTEXT-MORE | Add patterns and levels to each trade's entry context | 76 | split | 2026-12-11 — patterns done, from the saved bars through TVCM's own detector with the entry candle onward removed; live 32 of 41 context rows carry patterns. Levels/ORB left as GYM-LEVELS |
| GYM-MAX-MOVE | Record how far price went against and for the trade | 77 | done | 2026-12-11 — max adverse / max favourable / after-exit run-on in points and dollars, measured from the saved bars only; live 38 of 38 trades with candles measured, one hand-checked against its raw bars exactly. Every row carries the partial-bar flag, because an entry almost never lands on the minute |
| GYM-SETUP-LIST | Setup list in settings (starts with "Trend pullback, 1-min") | 78 | done | 2026-12-12 — gym_setups in gym.db seeded once with "Trend pullback (1-min)"; add/rename/retire/delete through IPC, delete refused while a trade uses it, retired setups still resolvable by id. gym_trades gained a nullable setup_id by ALTER TABLE: live 113 rows intact, all 113 untagged. Nothing tags a trade yet — that is GYM-TAG-BUTTON |
| GYM-TAG-BUTTON | One click at entry tags the trade with a setup | 79 | done | 2026-12-12 — a tag clicked at entry is held in gym_pending_tag (survives a restart) and applied to the round trip when it closes; when flat the strip offers the last closed trade. Setup strip live in the panel's main view. gym-setup-api.ts gives the IPC a test harness, so prompt 78's untested handlers are covered too. Live: 113 trades, all untagged, nothing clicked on a real trade |
| GYM-TAG-GUARD | A setup tag only lands on its own trade; unused tags clear at flat / 17:00 | 80 | done | 2026-12-12 — all three rules in: a pending tag can only be set while a position is open; it applies only to the round trip whose entry is at or before the click and exit after it (string comparison on Chicago stamps, no zone maths), and is spent either way once a trade closes; an unapplied one is cleared at flat and at the 17:00 roll, with a guard against the feed's one-tick-old reading. Live: 113 trades, 0 tagged, no pending row |
| GYM-BACKUP | Automatic daily + pre-reset backups of the trade record, and a 'Save now' menu item (replaces SESSION-SAVE and AUTO-SAVE) | 81 | done | 2026-12-12 — userData/backups/<date_time>-<reason>/ holds gym.db (copied with VACUUM INTO, safe on an open file) and paper-fills.json, plus a meta.json of row counts. Daily at the 17:00 roll or first start after, immediately before a paper reset, and from the tray's 'Save trading record now'. Keeps 30 daily; pre-reset and manual copies are never pruned. Live: daily + manual copies both match the live record exactly |
| GYM-CAPTURE-CHECK | One day of saved trades matches TradingView balance history to the cent | 82 | done | 2026-12-12 — 2026-12-11 reconciled EXACTLY: 45 of 45 closes matched on time, direction, contracts and P&L; gross $1,768.75 both sides, difference $0.00; fees $312.70 = 530 contract-sides x $0.59 from the journal. exit_type 45/45 (0 unknown), context 45/45, candles and max-move 38/45 — the 7 are the overnight trades the chart no longer reached, by design. No trade closed after a feature went live without it. Setup tags 0/45: the list only exists from 12 Dec |

## Phase 2 — Show it: P&L, reports, coaching
| ID | What it does | Prompt | Status | Result |
|---|---|---|---|---|
| GYM-SETUP-DETECT | The app names the setup on every trade, no clicking | 89 | done | 2026-12-12 — pure detectSetup() in src/shared/gym-setup-detect.js, five rules first-match-wins with every threshold in one config, reusing context.js detectTrend and patterns.js; only bars before the entry candle. gym_trade_setup stores the reading separately from Jim's own tag. Live backfill 38/38 trades with candles: TREND_PULLBACK 10, BREAKOUT 9, REVERSAL 6, RANGE_FADE 1, UNCLASSIFIED 12, MOMENTUM_SPIKE 0 |
| GYM-TRADE-CRITIQUE | Per-trade feedback from facts: winners = which setup/patterns were present and whether you held; losers = what was against you (AI read, patterns, revenge, late entry, early cut). One-line verdict per trade; daily AI review sums up | 90 | todo | Prompt written |
| GYM-STRIP-SHOW | Setup strip shows the last trade's detected setup + critique; no buttons, no clicking | 91 | todo | Prompt written |
| GYM-PNL-CALC | P&L numbers for any day/week/month/range: balances, gross, fees, net, contracts, largest win/loss, drawdown, resets | 83 | done | 2026-12-12 — pure periodPnl() in src/shared/gym-pnl.js, 18 tests. Real data: 12-09 gross $1,653.75, 12-11 gross $1,768.75 / fees $312.70, 3-day range net $3,547.35 and a starting balance of exactly $1,000.00. Balances chain on GROSS (TradingView paper charges no commission) and refuse across a reset; a null balance is no balance, never $0.00 |
| GYM-PNL-VIEW | See the P&L for any period in the P&L window | 84 | done | 2026-12-12 — new 'Paper period' tab in the existing P&L window: Today / This week / This month / Custom, every periodPnl field in plain words and a by-day table. Balances come from a new gym_segment_balance table (segment 0 seeded $1,000, Jim can enter one for a segment after a reset; never guessed). Verified live for 12-09..12-11: start $1,000.00, end $5,261.25, gross $4,261.25, fees $713.90, net $3,547.35. The live AMP tabs are untouched |
| GYM-REPORT-XLSX | Export a period report as a spreadsheet | 85 | done | 2026-12-12 — 'Export spreadsheet' in the Paper period tab writes three sheets (Summary, By day, Trades) to ~/Documents/TradingGYM Reports, real number cells, frozen header, unknown blank not 0, never overwriting. Verified live via the button for 12-09..12-11: 113 trade rows, gross $4,261.25, fees $713.90, net $3,547.35. Writer is exceljs — the first library tried (write-excel-file) pulls an ESM-only dep and stopped TVCM starting |
| GYM-REPORT-PDF | Print a period report as a PDF | 86 | done | 2026-12-12 — 'Print PDF' in the Paper period tab, printed by Electron's own printToPDF (no new dependency) from a pure HTML builder, light theme for paper, page numbers and generated time in the footer, unknown shows '—' not 0. Verified live via the button for 12-09..12-11: 6 pages in 0.4s, all five figures correct on page 1 |
| GYM-PSYCH-CALC | Flag early exits, cut-then-reversed, revenge trades, oversizing — with the dollar cost (calculation + storage) | 87 | done | 2026-12-12 — pure rules in src/shared/gym-psych.js with every threshold in one config object; gym_trade_flags stores them idempotently. Over 12-09..12-11: EARLY_EXIT 14 / $3,800.00, REVENGE 46 / $2,570.08, CUT_THEN_REVERSED 5 / $373.25, OVERSIZE 0. MOVED_STOP is NOT measurable — TVCM captures no order modifications. Nothing written to the live db yet, by choice |
| GYM-PSYCH-VIEW | Show the habit flags on screen and in the reports, and fill them in the live record | | todo | Split from prompt 87. The rules and the table exist; this needs the backfill pass and the UI. REVENGE fires on 41% of trades at 5 minutes — worth reviewing the threshold first |
| GYM-LOAD-TEST | One test that loads every main-process module at startup, so a broken library can't stop TVCM again (XLSX report §7.2) | 88 | done | 2026-12-12 — tests/main/module-load.electron.test.js requires all 42 compiled main modules and all 46 shared CommonJS modules under Electron with `electron` stubbed, calling nothing and writing nothing. Proven by reproducing prompt 85's outage: ERR_REQUIRE_ESM, module named, test red. test:electron now compiles the main process first, so test:all can never run against a stale build |
| GYM-TRADE-CARD | One trade's page: chart window, exit type, context, max move, flags | | todo | |
| GYM-PANEL-MOCKUPS | Cleaner panel — mockups by Chat for Jim's approval before any build | | todo | |

## Later phases (split into tasks when we get there)
- Candle patterns in feedback
- Ready-for-live scorecard (editable template)
- Setup rules from ~50 trades, then 15-year test and comparison
- Pro module (commercial data license first) — last, if at all
- GYM-LEVELS — nearest levels and opening-range width at entry. Split from prompt 76. swing-pivots.js and strategies/orb.js both exist, but the opening range needs the 08:30-08:45 bars and the saved ~30-bars-before window does not reach them; it needs a bar-source decision first (store the range once per session as it forms, or give the snapshotter a second wider read)
- GYM-BACKFILL-ORDER — tidy: run startup backfill after the feed's first read (sweep §3, low risk)
- AMP live-path sweep — same bug hunt on the live-money path (sweep §5.3)
