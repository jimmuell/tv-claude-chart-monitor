/**
 * What each candlestick pattern IS, in words a beginner can act on — plus a checklist
 * TVCM can tick against real candles, and an idealised shape to draw beside them.
 *
 * Jim wants to learn these, so every entry answers four questions: how do I spot it, do
 * THESE candles actually qualify, what does it usually mean, and what would cancel it.
 *
 * The checklist is the teaching half and is deliberately NOT the adjudicator. Whether a
 * pattern is really there is decided by `patterns.js` through `pattern-map.js`, in the
 * main process, and arrives on the card as `confirmed`. These lines explain what to LOOK
 * at — "each closes higher", "little overlap" — and tick each one independently, so Jim
 * can see which part a near-miss failed. A checklist that merely restated the detector's
 * verdict would teach nothing.
 *
 * ESM, because the renderer imports it and the renderer may not load CommonJS (TVCM-46).
 * `pattern-map.js` is the CommonJS half; a test asserts the two agree about every
 * pattern's candle count, so the split cannot drift.
 *
 * `ideal` is a tiny textbook diagram: candles as {o,h,l,c} on an arbitrary 0-100 scale,
 * drawn at whatever size the card has.
 */

/** A candle for the idealised diagram, on an arbitrary 0-100 scale. */
const k = (o, h, l, c) => ({ open: o, high: h, low: l, close: c });

/** A candle's body, range and direction — the three things every checklist asks about. */
export function candleShape(b) {
  const open = Number(b.open), high = Number(b.high), low = Number(b.low), close = Number(b.close);
  const range = high - low;
  const body = Math.abs(close - open);
  return {
    open, high, low, close, range, body,
    bodyRatio: range > 0 ? body / range : 0,
    upperWick: high - Math.max(open, close),
    lowerWick: Math.min(open, close) - low,
    green: close > open,
    red: close < open,
  };
}

/** True when every candle in the list is green (close above open). */
const allGreen = (bs) => bs.length > 0 && bs.every(b => candleShape(b).green);
/** True when every candle in the list is red. */
const allRed = (bs) => bs.length > 0 && bs.every(b => candleShape(b).red);
/** True when each close is above the one before it. */
const risingCloses = (bs) => bs.length > 1 && bs.every((b, i) => i === 0 || Number(b.close) > Number(bs[i - 1].close));
/** True when each close is below the one before it. */
const fallingCloses = (bs) => bs.length > 1 && bs.every((b, i) => i === 0 || Number(b.close) < Number(bs[i - 1].close));
/** Each candle opens inside the previous body — the "little overlap" soldiers want. */
const opensInsidePrevBody = (bs) => bs.length > 1 && bs.every((b, i) => {
  if (i === 0) return true;
  const p = candleShape(bs[i - 1]), o = Number(b.open);
  return o >= Math.min(p.open, p.close) && o <= Math.max(p.open, p.close);
});
/** No candle is mostly wick — a soldier should be a real body, not a shadow. */
const bodiesAreSolid = (bs, min = 0.5) => bs.length > 0 && bs.every(b => candleShape(b).bodyRatio >= min);

/**
 * One entry per pattern, keyed by the same canonical tag `pattern-map.js` uses.
 *
 * `checklist[].test(bars)` receives exactly the pattern's candles, oldest first.
 */
export const PATTERN_LIBRARY = {
  'three-white-soldiers': {
    title: 'Three White Soldiers', candles: 3, signal: 'bullish',
    meaning: 'Three strong up candles in a row — buyers kept control for three bars running.',
    usually: 'Often follows a decline and marks buyers taking over. It is a continuation signal once it is going.',
    cancels: 'A long upper wick on the third candle, or a fourth candle that closes back inside the third — that is buyers running out.',
    ideal: [k(20, 42, 16, 38), k(36, 62, 32, 58), k(56, 82, 52, 78)],
    checklist: [
      { label: 'three green candles in a row', test: allGreen },
      { label: 'each one closes higher than the last', test: risingCloses },
      { label: 'each opens inside the previous body (little overlap)', test: opensInsidePrevBody },
      { label: 'real bodies, not mostly wick', test: (bs) => bodiesAreSolid(bs, 0.5) },
    ],
  },
  'three-black-crows': {
    title: 'Three Black Crows', candles: 3, signal: 'bearish',
    meaning: 'Three strong down candles in a row — sellers kept control for three bars running.',
    usually: 'Often follows a rally and marks sellers taking over.',
    cancels: 'A long lower wick on the third candle, or a fourth that closes back inside it.',
    ideal: [k(80, 84, 58, 62), k(64, 68, 38, 42), k(44, 48, 18, 22)],
    checklist: [
      { label: 'three red candles in a row', test: allRed },
      { label: 'each one closes lower than the last', test: fallingCloses },
      { label: 'each opens inside the previous body (little overlap)', test: opensInsidePrevBody },
      { label: 'real bodies, not mostly wick', test: (bs) => bodiesAreSolid(bs, 0.5) },
    ],
  },
  'morning-star': {
    title: 'Morning Star', candles: 3, signal: 'bullish',
    meaning: 'A big down candle, a small indecisive one, then a big up candle — the selling stalled and reversed.',
    usually: 'A bottom signal. The middle candle is the pause; the third is the answer.',
    cancels: 'A third candle that fails to climb back above the middle of the first.',
    ideal: [k(78, 82, 46, 50), k(44, 50, 38, 46), k(50, 80, 46, 76)],
    checklist: [
      { label: 'first candle is red and large', test: (bs) => bs.length === 3 && candleShape(bs[0]).red },
      { label: 'middle candle is small (the pause)', test: (bs) => bs.length === 3 && candleShape(bs[1]).body < candleShape(bs[0]).body * 0.5 },
      { label: 'third candle is green', test: (bs) => bs.length === 3 && candleShape(bs[2]).green },
      { label: 'third closes above the midpoint of the first', test: (bs) => bs.length === 3 && Number(bs[2].close) > (Number(bs[0].open) + Number(bs[0].close)) / 2 },
    ],
  },
  'evening-star': {
    title: 'Evening Star', candles: 3, signal: 'bearish',
    meaning: 'A big up candle, a small indecisive one, then a big down candle — the buying stalled and reversed.',
    usually: 'A top signal, the mirror of a morning star.',
    cancels: 'A third candle that fails to drop back below the middle of the first.',
    ideal: [k(22, 54, 18, 50), k(54, 62, 50, 56), k(50, 54, 20, 24)],
    checklist: [
      { label: 'first candle is green and large', test: (bs) => bs.length === 3 && candleShape(bs[0]).green },
      { label: 'middle candle is small (the pause)', test: (bs) => bs.length === 3 && candleShape(bs[1]).body < candleShape(bs[0]).body * 0.5 },
      { label: 'third candle is red', test: (bs) => bs.length === 3 && candleShape(bs[2]).red },
      { label: 'third closes below the midpoint of the first', test: (bs) => bs.length === 3 && Number(bs[2].close) < (Number(bs[0].open) + Number(bs[0].close)) / 2 },
    ],
  },
  'bullish-engulfing': {
    title: 'Bullish Engulfing', candles: 2, signal: 'bullish',
    meaning: 'A green candle whose body completely swallows the red one before it — buyers overwhelmed sellers in one bar.',
    usually: 'A reversal signal, strongest after a run down and at a level that already matters.',
    cancels: 'The next candle closing back below the engulfing candle’s open.',
    ideal: [k(58, 62, 46, 50), k(46, 72, 44, 68)],
    checklist: [
      { label: 'first candle is red', test: (bs) => bs.length === 2 && candleShape(bs[0]).red },
      { label: 'second candle is green', test: (bs) => bs.length === 2 && candleShape(bs[1]).green },
      { label: 'the green body covers the red body completely', test: (bs) => bs.length === 2 && Number(bs[1].open) <= Math.min(Number(bs[0].open), Number(bs[0].close)) && Number(bs[1].close) >= Math.max(Number(bs[0].open), Number(bs[0].close)) },
      { label: 'the second body is the bigger of the two', test: (bs) => bs.length === 2 && candleShape(bs[1]).body > candleShape(bs[0]).body },
    ],
  },
  'bearish-engulfing': {
    title: 'Bearish Engulfing', candles: 2, signal: 'bearish',
    meaning: 'A red candle whose body completely swallows the green one before it — sellers overwhelmed buyers in one bar.',
    usually: 'A reversal signal, strongest after a run up.',
    cancels: 'The next candle closing back above the engulfing candle’s open.',
    ideal: [k(42, 54, 38, 50), k(54, 56, 28, 32)],
    checklist: [
      { label: 'first candle is green', test: (bs) => bs.length === 2 && candleShape(bs[0]).green },
      { label: 'second candle is red', test: (bs) => bs.length === 2 && candleShape(bs[1]).red },
      { label: 'the red body covers the green body completely', test: (bs) => bs.length === 2 && Number(bs[1].open) >= Math.max(Number(bs[0].open), Number(bs[0].close)) && Number(bs[1].close) <= Math.min(Number(bs[0].open), Number(bs[0].close)) },
      { label: 'the second body is the bigger of the two', test: (bs) => bs.length === 2 && candleShape(bs[1]).body > candleShape(bs[0]).body },
    ],
  },
  'bullish-harami': {
    title: 'Bullish Harami', candles: 2, signal: 'bullish',
    meaning: 'A small green candle sitting entirely inside the previous large red one — the selling suddenly stopped.',
    usually: 'A pause rather than a reversal. It wants confirmation from the next candle.',
    cancels: 'A new low below the red candle.',
    ideal: [k(72, 76, 32, 36), k(46, 56, 44, 54)],
    checklist: [
      { label: 'first candle is red and large', test: (bs) => bs.length === 2 && candleShape(bs[0]).red },
      { label: 'second candle is green', test: (bs) => bs.length === 2 && candleShape(bs[1]).green },
      { label: 'the second sits inside the first’s range', test: (bs) => bs.length === 2 && Number(bs[1].high) <= Number(bs[0].high) && Number(bs[1].low) >= Number(bs[0].low) },
      { label: 'the second body is smaller', test: (bs) => bs.length === 2 && candleShape(bs[1]).body < candleShape(bs[0]).body },
    ],
  },
  'bearish-harami': {
    title: 'Bearish Harami', candles: 2, signal: 'bearish',
    meaning: 'A small red candle sitting entirely inside the previous large green one — the buying suddenly stopped.',
    usually: 'A pause rather than a reversal; wait for the next candle.',
    cancels: 'A new high above the green candle.',
    ideal: [k(28, 68, 24, 64), k(46, 56, 44, 48)],
    checklist: [
      { label: 'first candle is green and large', test: (bs) => bs.length === 2 && candleShape(bs[0]).green },
      { label: 'second candle is red', test: (bs) => bs.length === 2 && candleShape(bs[1]).red },
      { label: 'the second sits inside the first’s range', test: (bs) => bs.length === 2 && Number(bs[1].high) <= Number(bs[0].high) && Number(bs[1].low) >= Number(bs[0].low) },
      { label: 'the second body is smaller', test: (bs) => bs.length === 2 && candleShape(bs[1]).body < candleShape(bs[0]).body },
    ],
  },
  'inside-bar': {
    title: 'Inside Bar', candles: 2, signal: 'neutral',
    meaning: 'A candle whose whole range fits inside the one before it — the market paused and coiled.',
    usually: 'Compression. Traders watch for a break of the bigger candle’s high or low.',
    cancels: 'Nothing cancels it; it simply resolves when one side breaks.',
    ideal: [k(30, 74, 26, 66), k(48, 60, 40, 52)],
    checklist: [
      { label: 'the second high is at or below the first high', test: (bs) => bs.length === 2 && Number(bs[1].high) <= Number(bs[0].high) },
      { label: 'the second low is at or above the first low', test: (bs) => bs.length === 2 && Number(bs[1].low) >= Number(bs[0].low) },
      { label: 'the second range is genuinely smaller', test: (bs) => bs.length === 2 && candleShape(bs[1]).range < candleShape(bs[0]).range },
    ],
  },
  'outside-bar': {
    title: 'Outside Bar', candles: 2, signal: 'neutral',
    meaning: 'A candle that covers the whole of the one before it — both sides got hit in a single bar.',
    usually: 'Expansion and often a turn; the close tells you who won.',
    cancels: 'A next candle that stays inside it, which makes it noise.',
    ideal: [k(46, 58, 42, 54), k(40, 72, 28, 66)],
    checklist: [
      { label: 'the second high is at or above the first high', test: (bs) => bs.length === 2 && Number(bs[1].high) >= Number(bs[0].high) },
      { label: 'the second low is at or below the first low', test: (bs) => bs.length === 2 && Number(bs[1].low) <= Number(bs[0].low) },
      { label: 'the second range is genuinely larger', test: (bs) => bs.length === 2 && candleShape(bs[1]).range > candleShape(bs[0]).range },
    ],
  },
  'tweezer-top': {
    title: 'Tweezer Top', candles: 2, signal: 'bearish',
    meaning: 'Two candles that reach almost exactly the same high — price tried twice and failed twice.',
    usually: 'A short-term top. The matching highs are the level.',
    cancels: 'A close above those twin highs.',
    ideal: [k(38, 72, 34, 68), k(68, 72, 40, 44)],
    checklist: [
      { label: 'both candles reach the same high', test: (bs) => bs.length === 2 && Math.abs(Number(bs[0].high) - Number(bs[1].high)) <= candleShape(bs[0]).range * 0.001 },
      { label: 'the first is green (the push up)', test: (bs) => bs.length === 2 && candleShape(bs[0]).green },
      { label: 'the second is red (the rejection)', test: (bs) => bs.length === 2 && candleShape(bs[1]).red },
    ],
  },
  'tweezer-bottom': {
    title: 'Tweezer Bottom', candles: 2, signal: 'bullish',
    meaning: 'Two candles that reach almost exactly the same low — price tried twice to fall and failed twice.',
    usually: 'A short-term bottom. The matching lows are the level.',
    cancels: 'A close below those twin lows.',
    ideal: [k(62, 66, 28, 32), k(32, 60, 28, 56)],
    checklist: [
      { label: 'both candles reach the same low', test: (bs) => bs.length === 2 && Math.abs(Number(bs[0].low) - Number(bs[1].low)) <= candleShape(bs[0]).range * 0.001 },
      { label: 'the first is red (the push down)', test: (bs) => bs.length === 2 && candleShape(bs[0]).red },
      { label: 'the second is green (the rejection)', test: (bs) => bs.length === 2 && candleShape(bs[1]).green },
    ],
  },
  'hammer': {
    title: 'Hammer', candles: 1, signal: 'bullish',
    meaning: 'A small body at the top with a long tail below — price fell hard and was bought all the way back.',
    usually: 'A bottom signal after a decline. The long tail is the rejection.',
    cancels: 'A close below the hammer’s low.',
    ideal: [k(64, 72, 24, 70)],
    checklist: [
      { label: 'small body near the top of the range', test: (bs) => bs.length === 1 && candleShape(bs[0]).bodyRatio <= 0.35 },
      { label: 'long lower wick — at least twice the body', test: (bs) => bs.length === 1 && candleShape(bs[0]).lowerWick >= 2 * candleShape(bs[0]).body && candleShape(bs[0]).body > 0 },
      { label: 'little or no upper wick', test: (bs) => bs.length === 1 && candleShape(bs[0]).upperWick <= 0.15 * candleShape(bs[0]).range },
      { label: 'it closed green', test: (bs) => bs.length === 1 && candleShape(bs[0]).green },
    ],
  },
  'hanging-man': {
    title: 'Hanging Man', candles: 1, signal: 'bearish',
    meaning: 'The same shape as a hammer — long tail below, small body on top — but after a rally, which makes it a warning.',
    usually: 'A top warning. The shape says sellers got in once already.',
    cancels: 'A close above its high.',
    ideal: [k(70, 74, 26, 66)],
    checklist: [
      { label: 'small body near the top of the range', test: (bs) => bs.length === 1 && candleShape(bs[0]).bodyRatio <= 0.35 },
      { label: 'long lower wick — at least twice the body', test: (bs) => bs.length === 1 && candleShape(bs[0]).lowerWick >= 2 * candleShape(bs[0]).body && candleShape(bs[0]).body > 0 },
      { label: 'little or no upper wick', test: (bs) => bs.length === 1 && candleShape(bs[0]).upperWick <= 0.15 * candleShape(bs[0]).range },
      { label: 'it closed red', test: (bs) => bs.length === 1 && candleShape(bs[0]).red },
    ],
  },
  'inverted-hammer': {
    title: 'Inverted Hammer', candles: 1, signal: 'bullish',
    meaning: 'A small body at the bottom with a long wick above — buyers pushed up and were sold back, but the low held.',
    usually: 'A bottom signal that needs the next candle to confirm it.',
    cancels: 'A close below its low.',
    ideal: [k(30, 76, 26, 36)],
    checklist: [
      { label: 'small body near the bottom of the range', test: (bs) => bs.length === 1 && candleShape(bs[0]).bodyRatio <= 0.35 },
      { label: 'long upper wick — at least twice the body', test: (bs) => bs.length === 1 && candleShape(bs[0]).upperWick >= 2 * candleShape(bs[0]).body && candleShape(bs[0]).body > 0 },
      { label: 'little or no lower wick', test: (bs) => bs.length === 1 && candleShape(bs[0]).lowerWick <= 0.15 * candleShape(bs[0]).range },
      { label: 'it closed green', test: (bs) => bs.length === 1 && candleShape(bs[0]).green },
    ],
  },
  'shooting-star': {
    title: 'Shooting Star', candles: 1, signal: 'bearish',
    meaning: 'A small body at the bottom with a long wick above, after a rally — buyers pushed up and were sold hard.',
    usually: 'A top signal. The long upper wick is the rejection.',
    cancels: 'A close above its high.',
    ideal: [k(36, 78, 26, 30)],
    checklist: [
      { label: 'small body near the bottom of the range', test: (bs) => bs.length === 1 && candleShape(bs[0]).bodyRatio <= 0.35 },
      { label: 'long upper wick — at least twice the body', test: (bs) => bs.length === 1 && candleShape(bs[0]).upperWick >= 2 * candleShape(bs[0]).body && candleShape(bs[0]).body > 0 },
      { label: 'little or no lower wick', test: (bs) => bs.length === 1 && candleShape(bs[0]).lowerWick <= 0.15 * candleShape(bs[0]).range },
      { label: 'it closed red', test: (bs) => bs.length === 1 && candleShape(bs[0]).red },
    ],
  },
  'doji': {
    title: 'Doji', candles: 1, signal: 'neutral',
    meaning: 'Open and close in almost the same place — the bar went nowhere and nobody won it.',
    usually: 'Indecision. It matters where it appears, not on its own.',
    cancels: 'The next candle picking a direction.',
    ideal: [k(50, 78, 22, 51)],
    checklist: [
      { label: 'body is tiny next to the range', test: (bs) => bs.length === 1 && candleShape(bs[0]).bodyRatio <= 0.1 },
      { label: 'the bar actually had a range', test: (bs) => bs.length === 1 && candleShape(bs[0]).range > 0 },
    ],
  },
  'long-legged-doji': {
    title: 'Long-Legged Doji', candles: 1, signal: 'neutral',
    meaning: 'A doji with long wicks both ways — a wide, violent bar that ended exactly where it began.',
    usually: 'Maximum indecision, often near a turn.',
    cancels: 'A decisive close either side of its range.',
    ideal: [k(50, 88, 12, 51)],
    checklist: [
      { label: 'body is tiny next to the range', test: (bs) => bs.length === 1 && candleShape(bs[0]).bodyRatio <= 0.1 },
      { label: 'a long wick above', test: (bs) => bs.length === 1 && candleShape(bs[0]).upperWick > 0.4 * candleShape(bs[0]).range },
      { label: 'a long wick below', test: (bs) => bs.length === 1 && candleShape(bs[0]).lowerWick > 0.4 * candleShape(bs[0]).range },
    ],
  },
  'dragonfly-doji': {
    title: 'Dragonfly Doji', candles: 1, signal: 'bullish',
    meaning: 'Open, high and close all together at the top, with a long tail below — sellers tried and were completely rejected.',
    usually: 'A bottom signal, stronger than a plain doji.',
    cancels: 'A close below its low.',
    ideal: [k(74, 76, 20, 75)],
    checklist: [
      { label: 'body is tiny next to the range', test: (bs) => bs.length === 1 && candleShape(bs[0]).bodyRatio <= 0.1 },
      { label: 'almost no upper wick', test: (bs) => bs.length === 1 && candleShape(bs[0]).upperWick < 0.05 * candleShape(bs[0]).range },
      { label: 'a long tail below', test: (bs) => bs.length === 1 && candleShape(bs[0]).lowerWick > 0.6 * candleShape(bs[0]).range },
    ],
  },
  'gravestone-doji': {
    title: 'Gravestone Doji', candles: 1, signal: 'bearish',
    meaning: 'Open, low and close all together at the bottom, with a long wick above — buyers tried and were completely rejected.',
    usually: 'A top signal, stronger than a plain doji.',
    cancels: 'A close above its high.',
    ideal: [k(26, 80, 24, 25)],
    checklist: [
      { label: 'body is tiny next to the range', test: (bs) => bs.length === 1 && candleShape(bs[0]).bodyRatio <= 0.1 },
      { label: 'almost no lower wick', test: (bs) => bs.length === 1 && candleShape(bs[0]).lowerWick < 0.05 * candleShape(bs[0]).range },
      { label: 'a long wick above', test: (bs) => bs.length === 1 && candleShape(bs[0]).upperWick > 0.6 * candleShape(bs[0]).range },
    ],
  },
  'bullish-pin-bar': {
    title: 'Bullish Pin Bar', candles: 1, signal: 'bullish',
    meaning: 'A bar that is mostly tail below — price was pushed down and snapped back before the close.',
    usually: 'Rejection of a level below. Traders watch the tail’s low.',
    cancels: 'A close below the tail.',
    ideal: [k(66, 74, 18, 70)],
    checklist: [
      { label: 'the lower wick is most of the bar', test: (bs) => bs.length === 1 && candleShape(bs[0]).lowerWick >= 0.6 * candleShape(bs[0]).range },
      { label: 'the body sits in the upper part of the range', test: (bs) => bs.length === 1 && Math.min(candleShape(bs[0]).open, candleShape(bs[0]).close) > candleShape(bs[0]).low + 0.5 * candleShape(bs[0]).range },
    ],
  },
  'bearish-pin-bar': {
    title: 'Bearish Pin Bar', candles: 1, signal: 'bearish',
    meaning: 'A bar that is mostly wick above — price was pushed up and slapped back before the close.',
    usually: 'Rejection of a level above. Traders watch the wick’s high.',
    cancels: 'A close above the wick.',
    ideal: [k(34, 82, 26, 30)],
    checklist: [
      { label: 'the upper wick is most of the bar', test: (bs) => bs.length === 1 && candleShape(bs[0]).upperWick >= 0.6 * candleShape(bs[0]).range },
      { label: 'the body sits in the lower part of the range', test: (bs) => bs.length === 1 && Math.max(candleShape(bs[0]).open, candleShape(bs[0]).close) < candleShape(bs[0]).low + 0.5 * candleShape(bs[0]).range },
    ],
  },
  'bullish-marubozu': {
    title: 'Bullish Marubozu', candles: 1, signal: 'bullish',
    meaning: 'A green candle that is almost all body — it opened at its low and closed at its high.',
    usually: 'Pure one-way buying for the whole bar.',
    cancels: 'The next candle closing back inside it.',
    ideal: [k(22, 80, 20, 78)],
    checklist: [
      { label: 'body is almost the whole range', test: (bs) => bs.length === 1 && candleShape(bs[0]).bodyRatio >= 0.95 },
      { label: 'it closed green', test: (bs) => bs.length === 1 && candleShape(bs[0]).green },
    ],
  },
  'bearish-marubozu': {
    title: 'Bearish Marubozu', candles: 1, signal: 'bearish',
    meaning: 'A red candle that is almost all body — it opened at its high and closed at its low.',
    usually: 'Pure one-way selling for the whole bar.',
    cancels: 'The next candle closing back inside it.',
    ideal: [k(78, 80, 20, 22)],
    checklist: [
      { label: 'body is almost the whole range', test: (bs) => bs.length === 1 && candleShape(bs[0]).bodyRatio >= 0.95 },
      { label: 'it closed red', test: (bs) => bs.length === 1 && candleShape(bs[0]).red },
    ],
  },
};

/**
 * Where to find the pattern on the chart: its candle times in Chicago, the timeframe and
 * the price range it spans — "10:30–10:40 CT · 5m · 7396.75–7414.75".
 *
 * This is what Jim asked for ("I want to see the pattern defined for the setup so I can
 * find it on the chart"). It goes on the card's collapsed face, so it is readable without
 * opening anything.
 */
export function patternWhere(bars, timeframe) {
  const rows = Array.isArray(bars) ? bars.filter(Boolean) : [];
  if (rows.length === 0) return null;
  const clock = (t) => new Date(Number(t) * 1000).toLocaleTimeString('en-US',
    { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit' });
  const times = rows.map(b => Number(b.time)).sort((a, b) => a - b);
  const low  = Math.min(...rows.map(b => Number(b.low)));
  const high = Math.max(...rows.map(b => Number(b.high)));
  // "10:30–10:40 AM CT" rather than "10:30 AM–10:40 AM CT": when both ends share a
  // meridiem it is said once, which is how a person writes a time range.
  const first = clock(times[0]);
  const last  = clock(times[times.length - 1]);
  let span;
  if (times.length <= 1 || times[0] === times[times.length - 1]) {
    span = first;
  } else {
    const m = /\s([AP]M)$/.exec(first);
    span = m && last.endsWith(m[1])
      ? `${first.slice(0, -m[0].length)}–${last}`
      : `${first}–${last}`;
  }
  const tf = timeframe === null || timeframe === undefined || timeframe === ''
    ? null : `${timeframe}m`;
  const price = low === high ? String(low) : `${low}–${high}`;
  return [`${span} CT`, tf, price].filter(Boolean).join(' · ');
}

/** One library entry by canonical tag, or null when nothing is written about it yet. */
export function libraryEntry(tag) {
  return (tag && PATTERN_LIBRARY[tag]) || null;
}

/** Every entry, alphabetical by title, for the "Candle patterns" view. */
export function allPatterns() {
  return Object.entries(PATTERN_LIBRARY)
    .map(([tag, e]) => ({ tag, ...e }))
    .sort((a, b) => (a.title < b.title ? -1 : 1));
}

/**
 * Each checklist line ticked against real candles. Never throws: a line that cannot be
 * evaluated reads as unmet rather than taking the card down with it.
 */
export function runChecklist(tag, bars) {
  const entry = libraryEntry(tag);
  if (!entry) return [];
  const list = Array.isArray(bars) ? bars.filter(Boolean) : [];
  return entry.checklist.map((line) => {
    let met = false;
    try { met = !!line.test(list); } catch { met = false; }
    return { label: line.label, met };
  });
}
