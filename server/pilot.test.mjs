import test from 'node:test';
import assert from 'node:assert/strict';
import { pilotDays, pilotMatches } from '../public/js/pilot.js';
import { pilotUpdate } from '../experiments/two-rounds/pilot.mjs';

const participant = { group:'B', team:'Ливерпуль', optIn:true };
const match = { id:'fixture', teams:['Халл', 'Ливерпуль'], round:1 };
const update = { verified:true, changed:true, fact:'Подтверждённое изменение', why:'Влияет на позицию', source:'https://example.test/lineup' };

test('only an opted-in fan receives an evidenced change on a followed fixture', () => {
  assert.deepEqual(pilotUpdate({ participant, match, update }), {
    matchId:'fixture', fact:update.fact, why:update.why, source:update.source,
  });
  assert.equal(pilotUpdate({ participant:{ ...participant, group:'A' }, match, update }), null);
  assert.equal(pilotUpdate({ participant:{ ...participant, optOut:true }, match, update }), null);
  assert.equal(pilotUpdate({ participant:{ ...participant, team:'Арсенал' }, match, update }), null);
});

test('the pilot holds back unconfirmed changes, repeats and messages outside the two rounds', () => {
  assert.equal(pilotUpdate({ participant, match, update:{ ...update, verified:false } }), null);
  assert.equal(pilotUpdate({ participant, match, update:{ ...update, changed:false } }), null);
  assert.equal(pilotUpdate({ participant, match, update:{ ...update, source:'' } }), null);
  assert.equal(pilotUpdate({ participant, match, update, alreadySent:true }), null);
  assert.equal(pilotUpdate({ participant, match:{ ...match, round:3 }, update }), null);
});

test('the site pilot lists valid match cards for the two teams and their chosen rounds', () => {
  const fixtures = [
    { id:123, home:'Arsenal', away:'Palace' },
    { id:124, home:'Халл', away:' Ливерпуль ' },
    { id:125, home:'Chelsea', away:'Coventry' },
    { id:'unknown', home:'Liverpool', away:'Халл' },
  ];
  assert.deepEqual(pilotMatches(fixtures).map(x => x.id), [123,124]);
  assert.deepEqual(pilotMatches(fixtures, 'liverpool').map(x => x.id), [124]);
  assert.deepEqual(pilotMatches(null), []);
  assert.deepEqual(pilotDays, ['2026-12-26','2026-12-27','2026-12-29','2026-12-30']);
});
