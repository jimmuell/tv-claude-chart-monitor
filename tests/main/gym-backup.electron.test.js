'use strict';

// GYM-BACKUP — copies of the two files that hold Jim's trading record.
//
// gym.db is the permanent record of every closed trade and paper-fills.json is TVCM's only
// copy of the fills TradingView throws away at a paper reset. Neither has ever had a second
// copy. Named *.electron.test.js because it drives a real SQLite database.

const test   = require('node:test');
const assert = require('node:assert');
const fs     = require('fs');
const os     = require('os');
const path   = require('path');

const Database = require(path.join(__dirname, '../../node_modules/better-sqlite3'));
const { GymTradeStore } = require(path.join(__dirname, '../../dist/main/main/gym-trade-store.js'));
const { GymBackup, DAILY, PRE_RESET, MANUAL, KEEP_DAILY } =
  require(path.join(__dirname, '../../dist/main/main/gym-backup.js'));

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'gym-backup-'));
}

const trade = (over) => ({
  id: 1, status: 'CLOSED', direction: 'long', sessionDate: '2026-12-09',
  crossesBoundary: false,
  openTime: '2026-12-09 07:15:03', closeTime: '2026-12-09 07:46:02',
  entryQty: 5, exitQty: 5, avgEntry: 7246.5, avgExit: 7252.25,
  contractSides: 10, gross: 143.75, fees: 5.9, net: 137.85,
  orderIds: ['a', 'b'], fillCount: 2, paperSegment: 0, endedByReset: false, ...over,
});

/** A userData folder with a real gym.db, a paper-fills.json, and a clock under test control. */
function wired(trades = 2) {
  const dir = tmpDir();
  const store = new GymTradeStore(dir);
  for (let i = 0; i < trades; i++) {
    store.save({ trades: [trade({ orderIds: [`e${i}`, `x${i}`] })] }, 'acct');
  }
  fs.writeFileSync(path.join(dir, 'paper-fills.json'),
    JSON.stringify({ account: '7151291', fills: [{ id: '1' }, { id: '2' }] }));
  const clock = { ms: Date.parse('2026-12-12T18:30:00Z') };   // 12:30 CT, Sat 12 Dec
  const backup = new GymBackup({
    userDataPath: dir,
    database: () => store.database,
    now: () => clock.ms,
  });
  return { dir, store, backup, clock };
}

const DAY_MS = 24 * 60 * 60 * 1000;

test('a backup copies both files, and the copy opens with the same rows', () => {
  const { dir, store, backup } = wired(3);
  const r = backup.backupNow(MANUAL);
  assert.strictEqual(r.ok, true, r.error ?? '');
  assert.match(path.basename(r.folder), /^\d{4}-\d{2}-\d{2}_\d{4}-manual$/);
  assert.ok(r.folder.startsWith(path.join(dir, 'backups')), 'under userData/backups');

  const names = fs.readdirSync(r.folder).sort();
  assert.deepStrictEqual(names, ['gym.db', 'meta.json', 'paper-fills.json']);
  for (const f of r.files) assert.ok(f.bytes > 0, `${f.name} must not be empty`);

  // The whole point: the copy is a database, not a smear of a file being written to.
  const copy = new Database(path.join(r.folder, 'gym.db'), { readonly: true });
  assert.strictEqual(copy.prepare('SELECT COUNT(*) n FROM gym_trades').get().n, 3);
  assert.strictEqual(copy.prepare('SELECT COUNT(*) n FROM gym_setups').get().n,
    store.activeSetups().length);
  copy.close();
  store.close();
});

test('the copy is taken while the live database keeps being written to', () => {
  const { store, backup } = wired(1);
  const r = backup.backupNow(MANUAL);
  store.save({ trades: [trade({ orderIds: ['later1', 'later2'] })] }, 'acct');

  const copy = new Database(path.join(r.folder, 'gym.db'), { readonly: true });
  assert.strictEqual(copy.prepare('SELECT COUNT(*) n FROM gym_trades').get().n, 1,
    'the snapshot is of the moment it was taken, not of now');
  assert.strictEqual(store.count(), 2, 'and the live file carried on');
  copy.close();
  store.close();
});

test('the daily backup is taken once per trading day, not once per tick', () => {
  const { backup, clock, store } = wired();
  const first = backup.backupDailyIfDue();
  assert.ok(first, 'the first start of the day takes one');
  assert.strictEqual(first.reason, DAILY);

  clock.ms += 60_000;
  assert.strictEqual(backup.backupDailyIfDue(), null, 'a minute later, nothing');
  clock.ms += 3 * 60 * 60 * 1000;
  assert.strictEqual(backup.backupDailyIfDue(), null, 'three hours later, still nothing');
  assert.strictEqual(backup.list().filter(b => b.reason === DAILY).length, 1);
  store.close();
});

test('the 17:00 roll is what starts a new day, not midnight', () => {
  const { backup, clock, store } = wired();
  const first = backup.backupDailyIfDue();                     // Sat 12:30 CT
  clock.ms = Date.parse('2026-12-12T22:59:00Z');               // 16:59 CT, same session
  assert.strictEqual(backup.backupDailyIfDue(), null, 'before the roll it is the same day');
  clock.ms = Date.parse('2026-12-12T23:01:00Z');               // 17:01 CT, next session
  const next = backup.backupDailyIfDue();
  assert.ok(next, 'after the roll it is a new trading day');
  assert.strictEqual(first.sessionDate, '2026-12-12');
  assert.strictEqual(next.sessionDate, '2026-12-13', 'named for the day the session ends');
  assert.strictEqual(backup.list().filter(b => b.reason === DAILY).length, 2);
  store.close();
});

test('retention keeps the last 30 daily backups and every pre-reset one', () => {
  const { backup, clock, store } = wired();
  // Forty trading days, with a pre-reset backup dropped in on the first and the tenth.
  for (let d = 0; d < 40; d++) {
    clock.ms += DAY_MS;
    backup.backupDailyIfDue();
    if (d === 0 || d === 9) { clock.ms += 1000; backup.backupNow(PRE_RESET); }
  }
  clock.ms += 1000;
  backup.backupNow(MANUAL);
  backup.prune();

  const kept = backup.list();
  assert.strictEqual(kept.filter(b => b.reason === DAILY).length, KEEP_DAILY);
  assert.strictEqual(kept.filter(b => b.reason === PRE_RESET).length, 2,
    'a pre-reset copy is the one nobody can take again');
  assert.strictEqual(kept.filter(b => b.reason === MANUAL).length, 1,
    'and a copy Jim asked for himself is not ours to delete');
  store.close();
});

test('pruning keeps the NEWEST daily backups, not the first thirty it finds', () => {
  const { backup, clock, store } = wired();
  const taken = [];
  for (let d = 0; d < 35; d++) {
    clock.ms += DAY_MS;
    taken.push(backup.backupDailyIfDue().sessionDate);
  }
  backup.prune();
  const kept = backup.list().filter(b => b.reason === DAILY).map(b => b.sessionDate).sort();
  assert.deepStrictEqual(kept, taken.slice(-KEEP_DAILY).sort());
  store.close();
});

test('a missing paper-fills.json is recorded, not treated as a failure', () => {
  // Before Jim's first paper fill the file does not exist. A backup that refused then
  // would be a backup that never runs.
  const { dir, backup, store } = wired();
  fs.unlinkSync(path.join(dir, 'paper-fills.json'));
  const r = backup.backupNow(MANUAL);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.files.map(f => f.name), ['gym.db']);
  assert.match(r.note, /paper-fills\.json/i);
  store.close();
});

test('with no database open the backup refuses instead of writing an empty folder', () => {
  const dir = tmpDir();
  const backup = new GymBackup({ userDataPath: dir, database: () => null,
    now: () => Date.parse('2026-12-12T18:30:00Z') });
  const r = backup.backupNow(MANUAL);
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /record/i);
  assert.strictEqual(fs.existsSync(path.join(dir, 'backups')), false,
    'and it leaves nothing behind to be mistaken for a backup');
});

test('each backup says what it holds, so a restore can be checked before it is trusted', () => {
  const { backup, store } = wired(4);
  const r = backup.backupNow(PRE_RESET);
  const meta = JSON.parse(fs.readFileSync(path.join(r.folder, 'meta.json'), 'utf8'));
  assert.strictEqual(meta.reason, PRE_RESET);
  assert.strictEqual(meta.counts.gym_trades, 4);
  assert.strictEqual(meta.counts.gym_setups, 1);
  assert.ok(meta.takenAt > 0);
  assert.match(meta.sessionDate, /^\d{4}-\d{2}-\d{2}$/);
  store.close();
});
