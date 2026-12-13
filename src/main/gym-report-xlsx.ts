// gym-report-xlsx.ts — the period report as a spreadsheet Jim can keep (GYM-REPORT-XLSX).
//
// This file does two things and no arithmetic: it gathers the rows the record already holds,
// and it hands them to the writer. Every figure comes from `periodPnl()` and the gym tables
// through `gym-report-rows.js`, which is pure and tested on its own — a spreadsheet that
// totalled the days itself would be a second calculation that can disagree with the screen.
//
// **It only ever creates files.** The report folder is made if missing, a name already taken
// gets a suffix, and nothing under it is read, moved or deleted. An exported report is
// something Jim may already have sent somewhere.

import fs   from 'fs';
import os   from 'os';
import path from 'path';
import type { GymTradeStore } from './gym-trade-store';
import { sharedModule } from './shared-require';


const gymPnl = sharedModule('gym-pnl.js') as {
  periodPnl: (input: unknown) => Record<string, unknown>;
};
const rows = sharedModule('gym-report-rows.js') as {
  workbookOf: (period: unknown, trades: unknown[], habits: unknown) => {
    sheets: string[]; data: unknown[][][]; stickyRowsCount: number };
  freeNameFor: (from: string, to: string, taken: (n: string) => boolean) => string;
};
// GYM-FLAGS-VIEW: the same worded rows the screen shows, so the file cannot disagree with it.
const gymHabits = sharedModule('gym-habits.js') as {
  habitRows: (totals: unknown[]) => Array<Record<string, unknown>>;
  labelFor: (flag: string) => string;
  totalCost: (rows: unknown[]) => number;
  NOT_MEASURED_NOTE: string;
};
const gymPsych = sharedModule('gym-psych.js') as { RULE_VERSION: number };

/** Where reports land. Jim's own Documents, not inside the app's data. */
export function reportFolder(): string {
  return path.join(os.homedir(), 'Documents', 'TradingGYM Reports');
}

export interface ExportResult {
  ok: boolean;
  filePath: string | null;
  folder: string;
  sheets: string[];
  tradeRows: number;
  error: string | null;
}

export interface ReportDeps {
  store: () => GymTradeStore | null;
  resets: () => unknown[];
}

/**
 * Every trade in the range with its context joined on, which is what the Trades sheet is.
 * One query, so the sheet cannot disagree with the record about which trades there were.
 */
function tradesInRange(store: GymTradeStore, from: string, to: string): Array<Record<string, unknown>> {
  return store.database.prepare(`
    SELECT t.*, s.name AS setup_name,
           c.ai_verdict, c.ai_direction, c.ai_age_minutes, c.minutes_since_open,
           c.patterns_json
    FROM gym_trades t
    LEFT JOIN gym_setups s         ON s.id = t.setup_id
    LEFT JOIN gym_trade_context c  ON c.trade_key = t.trade_key
    WHERE t.session_date >= ? AND t.session_date <= ?
    ORDER BY t.exit_time
  `).all(from, to).map((r) => {
    const row = r as Record<string, unknown>;
    let patterns: string[] | null = null;
    try {
      const parsed = row.patterns_json ? JSON.parse(String(row.patterns_json)) : null;
      if (Array.isArray(parsed)) {
        patterns = parsed.map((p: Record<string, unknown>) =>
          `${p.title ?? p.tag ?? '?'}${p.at ? `@${p.at}` : ''}`);
      }
    } catch { /* a row this build cannot read is left without patterns, not with wrong ones */ }
    return { ...row, patterns };
  });
}

/** One cell as the pure builder describes it, before a library turns it into a cell. */
interface Cell { value?: unknown; type?: unknown; format?: string; fontWeight?: string }

/**
 * Hands the built rows to ExcelJS: real numbers with a money format, a bold header, and
 * that header frozen. Nothing here decides what goes in a cell — only how it is written.
 */
async function writeWorkbook(ExcelJS: { Workbook: new () => Record<string, unknown> },
    wb: { sheets: string[]; data: unknown[][][]; stickyRowsCount: number },
    filePath: string): Promise<void> {
  const book = new ExcelJS.Workbook() as unknown as {
    addWorksheet: (n: string, o?: unknown) => {
      addRow: (v: unknown[]) => { getCell: (i: number) => Record<string, unknown> };
      columns: Array<{ width: number }>;
    };
    xlsx: { writeFile: (p: string) => Promise<void> };
  };
  wb.sheets.forEach((name, i) => {
    const sheet = book.addWorksheet(name, {
      views: [{ state: 'frozen', ySplit: wb.stickyRowsCount }],
    });
    const rowsOut = wb.data[i] as unknown as Cell[][];
    let widest: number[] = [];
    for (const r of rowsOut) {
      const line = sheet.addRow(r.map(c => (c && c.value !== undefined ? c.value : null)));
      r.forEach((c, j) => {
        if (!c) return;
        const cell = line.getCell(j + 1);
        if (c.format && c.value !== null && c.value !== undefined) cell.numFmt = c.format;
        if (c.fontWeight === 'bold') cell.font = { bold: true };
        const len = c.value === null || c.value === undefined ? 0 : String(c.value).length;
        widest[j] = Math.max(widest[j] ?? 10, Math.min(len + 2, 44));
      });
    }
    // Columns sized to what is in them, so nothing opens as ######.
    widest.forEach((w, j) => { if (sheet.columns[j]) sheet.columns[j].width = w; });
    widest = [];
  });
  await book.xlsx.writeFile(filePath);
}

/**
 * Writes one period's spreadsheet and says where it went. Async because the writer is —
 * the button waits for the path so it can tell Jim the answer rather than a promise.
 */
export async function buildPeriodWorkbook(deps: ReportDeps, from: unknown, to: unknown):
    Promise<ExportResult> {
  const folder = reportFolder();
  const blank: ExportResult = { ok: false, filePath: null, folder, sheets: [], tradeRows: 0,
    error: null };
  const store = deps.store();
  if (!store) return { ...blank, error: 'the trade record is not open yet' };

  try {
    const period = gymPnl.periodPnl({
      from, to, trades: store.all(), resets: deps.resets(),
      openingBalances: store.openingBalanceMap(),
    }) as Record<string, unknown>;
    if (period.ok !== true) return { ...blank, error: String(period.error ?? 'bad range') };

    // Loaded here, not at the top: a spreadsheet writer that cannot be required must break
    // the export, never the app. TVCM failed to start once over exactly this — the first
    // library tried pulls in an ESM-only dependency that Electron's CommonJS main cannot
    // require, and the app would not come up at all.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const ExcelJS = require('exceljs');
    const trades = tradesInRange(store, String(period.from), String(period.to));
    // The habits flagged on each trade, for the Trades sheet's column.
    const byTrade = store.flagsByTrade(String(period.from), String(period.to),
      gymPsych.RULE_VERSION);
    for (const t of trades) {
      t.habitLabels = (byTrade[String(t.trade_key)] ?? []).map(f => gymHabits.labelFor(f));
    }
    const totals = store.flagTotals(String(period.from), String(period.to), gymPsych.RULE_VERSION);
    const habitRows = gymHabits.habitRows(totals);
    const habits = { rows: habitRows, totalCost: gymHabits.totalCost(habitRows),
                     note: gymHabits.NOT_MEASURED_NOTE };
    const wb = rows.workbookOf(period, trades, habits);

    fs.mkdirSync(folder, { recursive: true });
    // Never overwrite: a report already written may already have been sent somewhere.
    const name = rows.freeNameFor(String(period.from), String(period.to),
      (n) => fs.existsSync(path.join(folder, n)));
    const filePath = path.join(folder, name);
    await writeWorkbook(ExcelJS, wb, filePath);
    return { ok: true, filePath, folder, sheets: wb.sheets,
      tradeRows: trades.length, error: null };
  } catch (err) {
    return { ...blank, error: (err as Error).message };
  }
}
