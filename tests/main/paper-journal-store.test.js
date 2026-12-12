'use strict';

// The paper journal on disk, and the one rule that matters most about it:
// LIVE MODE NEVER READS OR WRITES paper-fills.json.
//
// Paper money and live money rendering identically is the fault paper mode exists to
// prevent (TVCM-26 §4), and a journal is a far better way to mix them than a menu-bar
// label — it persists, so a leak would survive a restart. "It happens not to be called"
// is a weaker claim than "it refuses", so the store refuses, and these prove it by
// watching the filesystem rather than by reading the code.

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');
const fs     = require('fs');
const os     = require('os');

const { PaperJournalStore } = require(path.join(__dirname, '../../dist/main/main/paper-journal-store'));
const pj = require(path.join(__dirname, '../../src/shared/paper-journal.js'));

/** A scratch userData folder of its own, so nothing here can see Jim's real one. */
function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tvcm-paper-'));
}

const exec = (id, side, qty, price, iso) => ({
  id: String(id), orderId: `o${id}`, symbol: 'CME_MINI:MESZ2026',
  side, qty, price, time: Date.parse(iso), commission: null, pointValue: 5,
});
const TRADE_A = [exec(1,  1, 2, 7000, '2026-11-20T15:00:00Z'),
                 exec(2, -1, 2, 7005, '2026-11-20T15:30:00Z')];

const reading = (executions, over) => ({
  at: Date.parse('2026-11-20T20:00:00Z'), brokerId: 'paper', paperMode: true,
  account: '7151291', executionsAvailable: true, executions, openQty: 0, balance: null, ...over,
});
const RATE = { perContractSideFee: 0.59, liquidationPerContract: 2.50 };

// ── Live mode must not touch the file ────────────────────────────────────

test('live mode never WRITES paper-fills.json', () => {
  const dir = tmpDir();
  const store = new PaperJournalStore(dir, () => {});
  // The same reading a paper poll would hand over, offered in live mode.
  store.observe('live', reading(TRADE_A));
  store.startFresh('live');
  assert.strictEqual(fs.existsSync(path.join(dir, 'paper-fills.json')), false,
    'live mode created the paper journal');
  assert.deepStrictEqual(fs.readdirSync(dir), [], 'live mode wrote something into userData');
});

test('live mode never READS paper-fills.json, even when one is sitting there', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'paper-fills.json');
  // A real journal with real paper money in it.
  let journal = pj.emptyJournal('7151291');
  journal = pj.observe(journal, reading(TRADE_A)).journal;
  fs.writeFileSync(file, JSON.stringify(journal));
  assert.strictEqual(pj.priceAll(journal, RATE).sessions[0].grossPnl, 50, 'the fixture has money in it');

  const store = new PaperJournalStore(dir, () => {});
  assert.deepStrictEqual(store.priceAll('live', RATE).sessions, [], 'paper P&L reached a live view');
  assert.deepStrictEqual(store.sessions('live'), []);
  assert.deepStrictEqual(store.resetLines('live', '2026-11-20'), []);
  assert.strictEqual(store.priceSession('live', '2026-11-20', RATE).total.grossPnl, 0);
  assert.strictEqual(store.observe('live', reading([])), null, 'live mode must not even detect a reset');
  // And the file is exactly as it was: not rewritten, not truncated, not deleted.
  assert.strictEqual(fs.readFileSync(file, 'utf8'), JSON.stringify(journal));
});

test('startFresh refuses in live mode and leaves the paper journal alone', () => {
  const dir = tmpDir();
  const store = new PaperJournalStore(dir, () => {});
  store.observe('paper', reading(TRADE_A));
  const before = fs.readFileSync(path.join(dir, 'paper-fills.json'), 'utf8');
  assert.strictEqual(store.startFresh('live'), false);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'paper-fills.json'), 'utf8'), before);
});

// ── Paper mode: it really does persist ───────────────────────────────────

test('paper fills survive a restart, which is the whole point', () => {
  const dir = tmpDir();
  const first = new PaperJournalStore(dir, () => {});
  first.observe('paper', reading(TRADE_A));

  // A new process, reading only what is on disk.
  const second = new PaperJournalStore(dir, () => {});
  assert.strictEqual(second.priceAll('paper', RATE).sessions[0].grossPnl, 50);
  assert.deepStrictEqual(second.sessions('paper'), ['2026-11-20']);
});

test('a wipe on TradingView’s side is survived, and the day totals across it', () => {
  const dir = tmpDir();
  const store = new PaperJournalStore(dir, () => {});
  store.observe('paper', reading(TRADE_A));
  const reset = store.observe('paper', reading([], { at: Date.parse('2026-11-20T19:42:00Z') }));
  assert.ok(reset, 'the reset must be reported to the caller');
  assert.strictEqual(reset.lostFillCount, 2);
  store.observe('paper', reading([exec(9, 1, 1, 7100, '2026-11-20T19:50:00Z'),
                                  exec(10, -1, 1, 7103, '2026-11-20T19:55:00Z')]));
  assert.strictEqual(store.priceAll('paper', RATE).sessions[0].grossPnl, 65);
  assert.strictEqual(store.resetLines('paper', '2026-11-20').length, 1);
});

test('the file is not rewritten when a poll changed nothing', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'paper-fills.json');
  const store = new PaperJournalStore(dir, () => {});
  store.observe('paper', reading(TRADE_A));
  const stamp = fs.statSync(file).mtimeMs;
  for (let i = 0; i < 5; i++) store.observe('paper', reading(TRADE_A));
  assert.strictEqual(fs.statSync(file).mtimeMs, stamp, 'a 5-second poll rewrote the file');
});

test('startFresh empties it in paper mode, and only when asked', () => {
  const dir = tmpDir();
  const store = new PaperJournalStore(dir, () => {});
  store.observe('paper', reading(TRADE_A));
  assert.strictEqual(store.startFresh('paper'), true);
  assert.deepStrictEqual(store.priceAll('paper', RATE).sessions, []);
  // The account id is kept: starting over is not switching accounts.
  assert.strictEqual(store.get('paper').account, '7151291');
});

test('an unreadable journal file is a fresh journal, not an exception', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'paper-fills.json'), '{ this is not json');
  const store = new PaperJournalStore(dir, () => {});
  assert.deepStrictEqual(store.priceAll('paper', RATE).sessions, []);
  // And it recovers: the next reading is journaled normally.
  store.observe('paper', reading(TRADE_A));
  assert.strictEqual(store.priceAll('paper', RATE).sessions[0].grossPnl, 50);
});

// ── GYM-BACKUP: a copy is taken BEFORE a reset is written ──────────────

test('the pre-reset hook runs before the reset is written to disk', () => {
  // A paper reset is the one moment with no undo. The backup has to see the journal as it
  // was, so the hook is asserted against what is ON DISK when it runs, not against a flag.
  const dir = tmpDir();
  const seen = [];
  const store = new PaperJournalStore(dir, () => {},
    () => {
      // The reset itself is what the file gains: a second segment and a resets entry.
      // Counting fills would NOT distinguish the two orderings, because TVCM keeps the
      // lost fills either way — a copy taken afterwards would look identical.
      let onDisk = null;
      try { onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'paper-fills.json'), 'utf8')); }
      catch { /* no file yet */ }
      const j = pj.normalise(onDisk, null);
      seen.push({ fills: j.fills.length, segments: j.segments.length, resets: j.resets.length });
    });

  store.observe('paper', reading(TRADE_A));
  assert.strictEqual(seen.length, 0, 'an ordinary reading is not a reset');

  const reset = store.observe('paper', reading([], { at: Date.parse('2026-11-20T19:42:00Z') }));
  assert.ok(reset, 'the reset still happens');
  assert.deepStrictEqual(seen, [{ fills: 2, segments: 1, resets: 0 }],
    'the copy was taken while the file still knew nothing of the reset');

  const after = pj.normalise(
    JSON.parse(fs.readFileSync(path.join(dir, 'paper-fills.json'), 'utf8')), null);
  assert.strictEqual(after.resets.length, 1, 'and the reset was recorded straight afterwards');
  assert.strictEqual(after.fills.length, 2, 'with the lost fills kept, as they always were');
});

test('a hook that throws cannot stop the journal recording the reset', () => {
  const dir = tmpDir();
  const store = new PaperJournalStore(dir, () => {}, () => { throw new Error('disk full'); });
  store.observe('paper', reading(TRADE_A));
  const reset = store.observe('paper', reading([], { at: Date.parse('2026-11-20T19:42:00Z') }));
  assert.ok(reset, 'a failed backup must never cost Jim the record it was protecting');
});
