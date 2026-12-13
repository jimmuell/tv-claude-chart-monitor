import { app } from 'electron';
import fs from 'fs';
import path from 'path';
import type { AppSettings } from '../shared/types';

const DEFAULTS: AppSettings = {
  autoDraw:              false,
  classicPanel:          false,   // GYM-PANEL-SHELL: the new layout unless Jim says otherwise
  autoRefresh:           true,
  persistLevels:         false,
  notifications:         true,
  autoTrade:             false,
  // On by default since TVCM-46: the spending is bounded by the window below rather
  // than by this switch, which is now only a kill switch.
  aiAnalysisEnabled:     true,
  // America/Chicago. Inside it the scheduler analyses on bar close; outside it only
  // Jim pressing Refresh makes a call.
  aiAutoWindowStart:     '07:30',
  aiAutoWindowEnd:       '16:30',
  autoTradeTestMode:     false,
  autoTradeStopDollars:   15.00,
  autoTradeTargetDollars: 30.00,
  autoTradeTrailingStop:  false,
  tradeSession:          'number',
  cdpPort:               9222,
  lineThickness:         2,
  labelSize:             'large',
  apiKeyOverride:        '',
  // Renamed from feePerContract (which meant $/round-trip) so a stale settings.json
  // cannot silently keep charging the old 1.24 against the new per-side model.
  // 0.59 since TVCM-49: statement-proven on 23-NOV-26 component by component, and the
  // rate three independent days reconcile to the cent at. It was 0.60 until 11-18.
  feePerContractSide:    0.59,
  // $ per contract AMP closes itself at the 15:55 CT cutoff — one $2.50 charge per
  // contract liquidated, not per day and not per order (TVCM-49).
  feeLiquidationPerContract: 2.50,
  feeLiquidationDaily:   0,
  feeDataMonthly:        0,
  feeTradingDays:        21,
  subtractCommissions:   false,
  pnlVisible:            true,
  orderImportEnabled:      true,
  orderImportFolder:       '',   // '' resolves to ~/Downloads
  orderImportStaleMinutes: 30,
  liveFeedEnabled:         true,
  liveFeedPollSeconds:     5,
  patternOutcomeBars:      5,
  autoOffHours:            false,
  autoOffHoursSetAt:       null,
  patternFullNames:        false,
  paperMode:               false,
  prevDayBalance:          null,
  openingBalanceOverride:  null,
  // Default lever: the 08:30-11:00 Chicago window only, nothing blocked.
  rules: {
    enabled:          true,
    blockedSetupKeys: [],
    minConfidence:    0,
    windowStart:      '08:30',
    windowEnd:        '11:00',
  },
};
const SETTINGS_PATH = path.join(app.getPath('userData'), 'settings.json');

let current: AppSettings = { ...DEFAULTS };

export function loadSettings(): AppSettings {
  try {
    current = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf-8')) };
  } catch {
    current = { ...DEFAULTS };
  }
  return current;
}

export function saveSettings(settings: AppSettings): void {
  try {
    current = { ...DEFAULTS, ...settings };
    fs.writeFileSync(SETTINGS_PATH, JSON.stringify(current), { mode: 0o600 });
  } catch { /* ignore */ }
}

export function getSettings(): AppSettings {
  return current;
}
