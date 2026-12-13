// gym-report-pdf.ts — the period report on paper (GYM-REPORT-PDF).
//
// **No new dependency.** Electron can already print a page: an offscreen window loads the
// HTML that `gym-report-html.js` builds, and `printToPDF` does the rest. Everything worth
// testing — the numbers, the wording, the "—" for unknown — is in that pure module and is
// tested as text; this file only puts it on paper.
//
// It only ever creates files, in Jim's own Documents, and never overwrites one: a printed
// report may already have been handed to someone.

import fs   from 'fs';
import path from 'path';
import { BrowserWindow } from 'electron';
import type { GymTradeStore } from './gym-trade-store';
import { sharedModule } from './shared-require';
import { reportFolder } from './gym-report-xlsx';

const gymPnl = sharedModule('gym-pnl.js') as {
  periodPnl: (input: unknown) => Record<string, unknown>;
};
const reportHtml = sharedModule('gym-report-html.js') as {
  periodReportHtml: (period: unknown, trades: unknown[], opts: unknown) => string;
  freePdfNameFor: (from: string, to: string, taken: (n: string) => boolean) => string;
};
const stamps = sharedModule('gym-candles.js') as {
  epochToChicagoStamp: (ms: unknown) => string | null;
};
// GYM-FLAGS-VIEW: the same worded rows the screen and the spreadsheet use.
const gymHabits = sharedModule('gym-habits.js') as {
  habitRows: (totals: unknown[]) => Array<Record<string, unknown>>;
  totalCost: (rows: unknown[]) => number;
  NOT_MEASURED_NOTE: string;
};
const gymPsych = sharedModule('gym-psych.js') as { RULE_VERSION: number };

export interface PdfResult {
  ok: boolean;
  filePath: string | null;
  folder: string;
  pages: number;
  tradeRows: number;
  tookMs: number;
  error: string | null;
}

export interface PdfDeps {
  store: () => GymTradeStore | null;
  resets: () => unknown[];
  now?: () => number;
}

/** Every trade in the range with its setup name, which is what the trades table shows. */
function tradesInRange(store: GymTradeStore, from: string, to: string): Array<Record<string, unknown>> {
  return store.database.prepare(`
    SELECT t.*, s.name AS setup_name
    FROM gym_trades t LEFT JOIN gym_setups s ON s.id = t.setup_id
    WHERE t.session_date >= ? AND t.session_date <= ?
    ORDER BY t.exit_time
  `).all(from, to) as Array<Record<string, unknown>>;
}

/** How many pages a PDF has, counted from its own page objects — not estimated. */
function pageCount(bytes: Buffer): number {
  const matches = bytes.toString('latin1').match(/\/Type\s*\/Page[^s]/g);
  return matches ? matches.length : 0;
}

/**
 * Prints one page of HTML to a PDF in a window nobody sees, and always closes it.
 *
 * `show: false` with no node integration: this window renders a string TVCM built and has
 * no reason to reach anything else.
 */
async function printHtml(html: string, footerRight: string): Promise<Buffer> {
  const win = new BrowserWindow({
    show: false,
    webPreferences: { offscreen: true, javascript: false, nodeIntegration: false,
                      contextIsolation: true },
  });
  try {
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    return await win.webContents.printToPDF({
      landscape: true,
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate:
        '<div style="width:100%;font-size:8px;color:#666;padding:0 12mm;'
        + 'display:flex;justify-content:space-between;">'
        + `<span>${footerRight}</span>`
        + '<span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>'
        + '</div>',
    });
  } finally {
    // Always, even when printing throws — an orphan offscreen window would leak a renderer.
    if (!win.isDestroyed()) win.destroy();
  }
}

/**
 * Builds the period PDF and says where it went, how many pages it has and how long it took.
 */
export async function buildPeriodPdf(deps: PdfDeps, from: unknown, to: unknown):
    Promise<PdfResult> {
  const started = Date.now();
  const folder = reportFolder();
  const blank: PdfResult = { ok: false, filePath: null, folder, pages: 0, tradeRows: 0,
    tookMs: 0, error: null };
  const store = deps.store();
  if (!store) return { ...blank, error: 'the trade record is not open yet' };

  try {
    const period = gymPnl.periodPnl({
      from, to, trades: store.all(), resets: deps.resets(),
      openingBalances: store.openingBalanceMap(),
    }) as Record<string, unknown>;
    if (period.ok !== true) return { ...blank, error: String(period.error ?? 'bad range') };

    const trades = tradesInRange(store, String(period.from), String(period.to));
    const generatedAt = stamps.epochToChicagoStamp((deps.now ?? Date.now)()) ?? '';
    const totals = store.flagTotals(String(period.from), String(period.to), gymPsych.RULE_VERSION);
    const habitRows = gymHabits.habitRows(totals);
    const habits = { rows: habitRows, totalCost: gymHabits.totalCost(habitRows),
                     note: gymHabits.NOT_MEASURED_NOTE };
    const html = reportHtml.periodReportHtml(period, trades, { generatedAt, habits });
    const bytes = await printHtml(html,
      `TradingGYM · ${period.from} to ${period.to} · generated ${generatedAt} CT`);

    fs.mkdirSync(folder, { recursive: true });
    const name = reportHtml.freePdfNameFor(String(period.from), String(period.to),
      (n) => fs.existsSync(path.join(folder, n)));
    const filePath = path.join(folder, name);
    fs.writeFileSync(filePath, bytes);
    return { ok: true, filePath, folder, pages: pageCount(bytes),
      tradeRows: trades.length, tookMs: Date.now() - started, error: null };
  } catch (err) {
    return { ...blank, tookMs: Date.now() - started, error: (err as Error).message };
  }
}
