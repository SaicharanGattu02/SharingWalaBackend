import { test } from 'node:test';
import assert from 'node:assert/strict';
import { festivalUpdate } from '../../src/modules/festival/festival.validation.js';

const theme = {enabled:true, motif:'christmas', greeting:'Merry Christmas!', accent:'#FFD278',
  brand:'#095641', secondary:'#A71D37', startsAt:null, endsAt:null};
const accepts = config => festivalUpdate.body.safeParse({...theme,...config}).success;
test('festival palettes require readable highlights and backgrounds', () => {
  assert.ok(accepts({}));
  assert.ok(accepts({enabled:false}));
  assert.ok(!accepts({brand:'#FFFFFF'}));
  assert.ok(!accepts({accent:'#111111'}));
  assert.ok(!accepts({motif:'unknown'}));
});
test('rejects reversed festival dates', () => {
  assert.ok(!accepts({startsAt:'2026-12-26T00:00:00Z',endsAt:'2026-12-25T00:00:00Z'}));
});
