# TradingGYM — Proof of Concept

Dec 11, 2026 · @Jim Mueller

## Problem and goal

The proof of concept must show, within 4 weeks of paper trading, that the app tells Jim *why* each trade won or lost and whether he is improving. Today TVCM shows how much he made; it cannot say which setup made it, whether the setup itself has an edge, or whether he traded it well.

The idea it tests: join **does this setup work?** (an honest 15-year test) with **do I trade it well?** (a journal of real paper trades). The gap between the two is execution, and closing that gap is the path to live trading.

## Who it's for and scope

One user: Jim, paper trading MES on TradingView with TVCM on his Mac. It is built so it *could* become a product later, but nothing in phase 1 is built for other users.

| In phase 1 | Not in phase 1 |
| --- | --- |
| Paper trades on MES, 1–3 of Jim's own setups | Live-trade automation or order placing |
| Saving trades with the candles and context at entry and exit | Other users, logins, cloud hosting |
| Day / time-window / week / month reports, printable | Selling, pricing, data licensing |
| An honest 15-year test of each setup, run once | Pine Script, other brokers, other instruments |
| A short AI review once per day | AI coaching in real time during a trade |

## What it does

1. **Tag the setup** — one click at entry names the setup being traded (from Jim's short list).
2. **Capture every trade** — entry, exit, side, size, fees, result; how it ended (stop, target, closed by hand, order cancelled); the candles from \~30 before entry to \~10 after exit; the AI's read, patterns, nearby levels, time of day and opening-range width at entry; how far price went against and for the trade.
3. **Explain it with facts** — plain tags per trade, e.g. "stopped out, then price went your way", "against the AI's bias", "third trade within 10 minutes of a loss".
4. **Save sessions** — a Save button, plus automatic saves, including before a paper-account reset.
5. **Report** — any day, part of a session, week or month: running total, win rate, average win and loss, average per trade after fees, worst drawdown, broken down by setup, time of day, long vs short. Printable as a PDF.
6. **P&L for the period** — for whatever day, week, month or custom range is being reviewed: starting balance, gross P&L, fees, net P&L, ending balance, contracts traded (and round trips), largest win and loss, biggest drop from a peak, and every account blow-out or reset with the date and balance it hit. Paper resets are counted, never hidden.
7. **Compare with the tested setup** — per setup: "tested: X per trade over 15 years; you: Y per trade". The difference is execution.
8. **Ready-for-live scorecard** — a starting template the user can change (for example 100 trades, profitable after fees, a drawdown limit), showing progress toward it. The user alone decides when they are ready.
9. **Trading psychology** — phase 1 only measures: flags trades closed or cancelled early that would have reached the target, stops moved, revenge trades soon after a loss, and oversizing, and shows what each habit cost in dollars. Practice exercises (for example, replaying a past losing trade and deciding at each point whether to hold or exit) come in a later phase.

## What we reuse

Most of the parts exist; the proof of concept adds the snapshot, the saved sessions and the reports.

| Project | What it gives us | How it is used |
| --- | --- | --- |
| TVCM | Live reading of TradingView, paper-trade journal, fees matched to AMP, pattern rules, AI analysis, chart marks | The home of the new journal and reports |
| mes-orb-strategy | Honest test program: 18 years of ES data, real costs ($0.59/side + 1 tick), sealed final-exam years, research ledger | Run separately to test each setup; results imported as a file |
| WillItTrade / TSSE | Turning a setup written in plain words into exact rules | Reviewed for the rules format only; the web app is not revived |
| TradingGYM | The name and domain (tradinggym.io) | Old app code stays retired |

Decided 11 Dec 2026: the 14 Jul no-copy rule is lifted. Code from the old TradingGYM app or mes-orb-strategy may be copied whenever it speeds up the work, with its source noted. The backtest program still runs separately (it is written in a different language) and hands TVCM a results file.

## Success criteria

The proof of concept works if, after 4 weeks of paper trading:

- Every paper trade is saved with its candles and context, and none is missing.
- Each day's gross matches TradingView's paper balance history to the cent.
- Jim's setup (trend pullbacks on the 1-minute chart) is written as exact rules from his first \~50 captured trades, then given an honest 15-year test next to his own result.
- Jim can print a week or month report in under a minute.
- Jim names at least one habit he changed because of what the reports showed.

If the last point fails, the idea is not worth turning into a product.

## Open questions and next step

- [x] Which setups does Jim trade? Name 1–3, each in a sentence (entry, stop, target, time of day).
- [ ] I use trend trading based upon the feedback the app gives me.  I look for pull backs and jump into strong trends on the 1 minute chart

   
- [ ] When would you trust yourself to go live? Name the proof you'd want from paper trading — for example: at least 6 weeks, at least 100 trades, profitable after fees, and the account never down more than $500 from its high.
- [ ] Let user decide

   
- [ ] Report format: PDF only, or a spreadsheet export too?
- [ ] Yes both

   
- [x] Name: TradingGYM, with tradinggym.io as the home address (Jim owns it, plus .net, .info, .store and .online; all renew 6/28/2027; no .com). Before any public use, run a trademark search — an iOS app called "TradingGym – Paper Trade & Drill Your Edge", a crypto simulator at tradinggym.app and ThinkMarkets' "Traders' Gym" already use similar names.
- [x] Cleaner panel: redesign TVCM's panel as part of TradingGYM. The main view shows only today's P&L, open position, last trade's feedback and the go-live score; everything else opens on a click. Mockups first, for Jim's approval, before any build.
- [x] Candle patterns in feedback: reuse TVCM's pattern detection to show which patterns appeared before entry, during the trade, and near the exit. Show them as facts on each trade. Claim a pattern helps or hurts only after enough trades (about 20 or more), shown as a win rate with and without it.
- [x] Plans (Pro is the last module we build, if we build it at all): **Base** = coach, journal and reports, plus a one-click Pine Script export of the user's setup so they can test it free in TradingView. **Pro** = our own backtest engine: years of data, real fees and slippage, an untouched test period, and a side-by-side of paper results vs tested results. Getting a commercial data license is the first task of the Pro module, because the current FirstRate data is licensed to Jim alone.
- [x] Keep the July rule? On 14 Jul 2026 Jim decided TVCM borrows no code from the old TradingGYM app or the backtest project. The plan keeps that: the backtest program runs on its own and just hands TVCM a results file. Is that still fine now that we use the TradingGYM name?
- [x] you need to decide if we can copy code and if it makes our development faster, I dont care

   

Next step: work is split into 5–10 minute tasks, listed in docs/TRACKER.md in the TVCM repo. The first build tasks cover tag, capture and save. They run only after the open TVCM fixes (panel not opening, the $22.50 paper difference) are closed.
