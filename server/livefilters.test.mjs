import assert from 'node:assert/strict';
import { defaults, inTime, passes, selection } from '../public/js/livefilters.js';

const game = {
  match: { score: '1:0', minute: 56, home: 'A', away: 'B' },
  model: { p1: 65, px: 20, p2: 15, tb25: 53, tm25: 47, over25Probability: .526,
    bttsYes: 31, bttsNo: 69 },
  pick: { market: '1', odds: 1.4 },
  odds: { h: 1.4, x: 4.1, a: 6, over25: 1.72, under25: 2.1, bttsYes: 3 },
};
const f = { ...defaults, low: 1.72, high: 2.1, from: 55, to: 56 };
const matches = (key, filters = f, d = game) => passes(selection(d, key), filters);
assert.equal(matches('pick'), false);
assert.equal(matches('tb25'), true);
assert.equal(matches('tm25'), true);
assert.equal(matches('tb25', { ...f, chance: 53 }), false, 'Use unrounded probability');
assert.equal(matches('tm25', { ...f, chance: 47 }), true);
assert.equal(matches('bttsNo'), false);
assert.equal(matches('bttsNo', defaults), true);
assert.equal(matches('bttsNo', { ...defaults, quoted: true }), false);
assert.equal(matches('bttsNo', { ...defaults, order: 'priceAsc' }), false);
assert.equal(inTime(game.match, f), true);
assert.equal(inTime({minute:57}, f), false);
assert.equal(inTime({minute:54}, f), false);
for (const [market, odd] of Object.entries({pick:1.4, p1:1.4, px:4.1, p2:6, tb25:1.72, tm25:2.1, bttsYes:3, bttsNo:null})) {
  assert.equal(selection(game, market).price, odd);
}
for (const market of ['tb25','tm25','bttsYes','bttsNo']) {
  const d = { ...game, match: { ...game.match, score: '2:1' } };
  assert.equal(matches(market, defaults, d), false);
  assert.equal(selection(d,market).price, null);
}
console.log('Live filters OK');
