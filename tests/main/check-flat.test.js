'use strict';

// The restart gate: scripts/check-flat.js must exit NON-ZERO unless TradingView is on
// AMP Live and the account is flat.
//
// On 2026-11-17 TVCM was relaunched with 5 open contracts, because "flat" was checked by
// reading a number and deciding it looked fine. A quit that depends on a process exiting
// zero cannot be talked out of — but only if the process really does refuse everything
// it cannot establish, which is what these assert.
//
// The behavioural half is exercised by running it for real: with no TradingView on the
// port it must exit 1, which is the case Jim is most likely to hit by accident.

const test   = require('node:test');
const assert = require('node:assert');
const path   = require('path');
const fs     = require('fs');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '../..');
const GATE = path.join(root, 'scripts/check-flat.js');
const src  = fs.readFileSync(GATE, 'utf8');
// TVCM-56 moved the DECISION into a pure module so every case could be tested without a
// CDP connection (tests/shared/restart-gate.test.js). The structural assertions below
// follow it there; the exit-code ones stay on the script, which is what gets chained to
// a quit.
const DECIDE = path.join(root, 'src/shared/restart-gate.js');
const decideSrc = fs.readFileSync(DECIDE, 'utf8');

test('the gate exists and is registered as an npm script', () => {
  assert.ok(fs.existsSync(GATE), 'scripts/check-flat.js must be in the repo (TVCM-47 §6.5)');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.strictEqual(pkg.scripts['check:flat'], 'node scripts/check-flat.js');
});

test('with nothing on the CDP port it exits non-zero and says do not restart', () => {
  // Port 9 is the discard port: guaranteed to refuse a connection.
  let code = 0, out = '';
  try {
    execFileSync('node', [GATE], { env: { ...process.env, CDP_PORT: '9' }, encoding: 'utf8',
                                   stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    code = err.status;
    out = String(err.stderr || '');
  }
  assert.strictEqual(code, 1, 'an unreadable TradingView must never pass the gate');
  assert.match(out, /REFUSED/);
  assert.match(out, /Do NOT restart/);
});

test('the --json form reports the refusal as data, still non-zero', () => {
  let code = 0, out = '';
  try {
    out = execFileSync('node', [GATE, '--json'],
      { env: { ...process.env, CDP_PORT: '9' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    code = err.status;
    out = String(err.stdout || '');
  }
  assert.strictEqual(code, 1);
  assert.strictEqual(JSON.parse(out).ok, false);
});

// ── The refusals it must not be able to lose ─────────────────────────────
//
// These read the source. The alternative is a fake CDP target per case, and the thing
// worth protecting is not one branch but the claim that EVERY path out is a refusal:
// a new early return added tomorrow has to fail something today.

test('there is exactly one exit(0), and it comes after every check', () => {
  const zeros = src.match(/process\.exit\(0\)/g) || [];
  assert.strictEqual(zeros.length, 1, 'more than one way to pass is one too many');
  const ones = src.match(/process\.exit\(1\)/g) || [];
  assert.strictEqual(ones.length, 1, 'every refusal must go through refuse()');
  // Both checks the gate exists for must be behind the pass.
  assert.ok(src.indexOf('brokerId !== WANT_BROKER') < src.indexOf('process.exit(0)'),
    'the broker check must come before the pass');
  assert.ok(src.indexOf('Number(qty) !== 0') < src.indexOf('process.exit(0)'),
    'the flat check must come before the pass');
  // And there must be a refusal for every way the reading can fall short. Since TVCM-56
  // most of those live in the decision module; the script keeps the transport one.
  const named = (decideSrc.match(/return no\(/g) || []).length
              + (src.match(/^\s*(?:if \(.*\) )?refuse\(/gm) || []).length;
  assert.ok(named >= 6, `each distinct failure needs its own named refusal (found ${named})`);
});

test('the broker is matched exactly, never loosely', () => {
  // TVCM-56: two brokers are now restartable, matched by exact membership. A substring
  // or truthiness check would let "" or "replaybroker" through.
  assert.match(decideSrc, /RESTARTABLE_BROKERS = \['amp', 'paper'\]/);
  assert.match(decideSrc, /RESTARTABLE_BROKERS\.includes\(brokerId\)/);
  assert.match(decideSrc, /brokerId === ''/, 'an empty broker id must be refused by name');
});

test('an unanswered position is a refusal, not a zero', () => {
  // Number(null) is 0, which would read as flat. This is the trap TVCM-36 found and the
  // single most dangerous way this gate could fail. The checks moved with the decision.
  assert.match(decideSrc, /positionsAvailable === false/);
  assert.match(decideSrc, /qty === null/);
  assert.ok(decideSrc.indexOf('gave no answer') > 0, 'the no-answer case must refuse by name');
  assert.ok(decideSrc.indexOf("Number(qty) !== 0") > 0, 'flat must be an exact zero');
  // And an OPEN row with no readable side is refused rather than read as a long.
  assert.match(decideSrc, /Number\(p\.qty\) !== 0 && !Number\.isFinite\(Number\(p\.side\)\)/);
});

test('the gate reads and never writes — no order route is reachable from it', () => {
  // Call-shaped patterns, not bare words: the file's own prose says it never CLICKS
  // anything, and a substring check would fail on the promise rather than a breach.
  for (const forbidden of [/placeOrder\s*\(/, /modifyOrder\s*\(/, /cancelOrder\s*\(/,
                           /Input\.dispatch/, /\.click\s*\(/, /order-executor/,
                           /writeFileSync/, /mkdirSync/, /Runtime\.evaluate[\s\S]{0,200}setStudyInputs/]) {
    assert.ok(!forbidden.test(src), `check-flat.js must not contain ${forbidden}`);
  }
  // It must use the app's own expression rather than inventing a page call of its own.
  assert.match(src, /liveFeed\.liveFeedExpression\(\)/);
});
