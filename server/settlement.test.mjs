import test from 'node:test';
import assert from 'node:assert/strict';
import { settlementFor } from './settlement.js';

test('a started, interrupted or postponed match never settles on the provisional score', () => {
  for (const status of [2, 3, 5, 6, 7, '', null]) {
    assert.equal(settlementFor('x', { status, homeResult:0, awayResult:0 }),null);
  }
  assert.equal(settlementFor('x', { status:14, statusName:'Postponed', homeResult:0, awayResult:0 }),null);
  assert.equal(settlementFor('x', { status:8, statusName:'Suspended', homeResult:0, awayResult:0 }),null);
});
test('a complete 0:0 counts, but null, false and empty scores do not', () => {
  for (const invalid of [null,undefined,'',' ',false,'abc',-1,2.1]) {
    assert.equal(settlementFor('x',{status:8,homeResult:invalid,awayResult:0}),null);
  }
  assert.deepEqual(settlementFor('x',{status:8,homeResult:'0',awayResult:0}),{status:'won',score:'0:0'});
  assert.deepEqual(settlementFor('tb20',{status:8,homeResult:2,awayResult:0}),{status:'void',score:'2:0'});
});
test('regular-time markets use the regulation score after extra time or penalties', () => {
  for (const status of [9,10]) {
    assert.equal(settlementFor('1',{status,homeResult:4,awayResult:3}),null);
    const game={ status, homeResult:4, awayResult:3, homeFTResult:1, awayFTResult:1 };
    assert.deepEqual(settlementFor('1',game),{status:'lost',score:'1:1'});
    assert.deepEqual(settlementFor('x',game),{status:'won',score:'1:1'});
    assert.deepEqual(settlementFor('btts_yes',game),{status:'won',score:'1:1'});
  }
  assert.deepEqual(settlementFor('1',{status:15,statusName:'Cancelled'}),{status:'void',score:'—'});
});
