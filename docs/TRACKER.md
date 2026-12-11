# TradingGYM — Project Tracker

Source of truth for what is built, in progress and next. Product spec: `docs/PRD-tradinggym-poc.md`
(live copy: https://claude.ai/artifact/LNtxbm4cjgVjKmj4Sd8NLv).

## Rules
- Every task is small: Claude Code should finish it in **5–10 minutes**. If a task grows bigger, stop, report, and split it.
- Each task has an ID made of a short name, e.g. `GYM-TRADE-STORE`. The prompt file is `reports/prompts/PROMPT-N.md`;
  its header and terminal line read `PROMPT N · GYM-<NAME>`.
- Every prompt's last task: update this file — set status, date, prompt number, one-line result.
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
| GYM-EXIT-TYPE | Record how the trade ended: stop, target, closed by hand, cancelled | | todo | |
| GYM-CANDLE-SNAP | Attach candles ~30 before entry to ~10 after exit | | todo | |
| GYM-CONTEXT-SNAP | Attach AI read, patterns, nearby levels, time of day at entry | | todo | |
| GYM-MAX-MOVE | Record how far price went against and for the trade | | todo | |
| GYM-SETUP-LIST | Setup list in settings (starts with "Trend pullback, 1-min") | | todo | |
| GYM-TAG-BUTTON | One click at entry tags the trade with a setup | | todo | |
| GYM-SESSION-SAVE | Save button stores the session | | todo | |
| GYM-AUTO-SAVE | Automatic saves, including before a paper reset | | todo | |
| GYM-CAPTURE-CHECK | One day of saved trades matches TradingView balance history to the cent | | todo | |

## Later phases (split into tasks when we get there)
- Reports by day / week / month / range — PDF and spreadsheet
- P&L for the period (balances, fees, contracts, blow-outs and resets)
- Psychology flags (early exits, moved stops, revenge trades, oversizing) with dollar cost
- Candle patterns in feedback
- Panel redesign — mockups first
- Ready-for-live scorecard (editable template)
- Setup rules from ~50 trades, then 15-year test and comparison
- Pro module (commercial data license first) — last, if at all
