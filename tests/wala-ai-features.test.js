import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeMessage } from '../src/modules/wala_ai/wala_ai.nlu.js';
import { featureAnswer } from '../src/modules/wala_ai/wala_ai.features.js';

const intent = (message, context) => analyzeMessage(message, context).intents[0];
for (const [query, expected] of [
  ['HomelyStay', 'STAY_FIND'], ['find a room in Goa', 'STAY_FIND'],
  ['Show my stays', 'STAY_TRIPS'], ['my homestay booking status', 'STAY_TRIPS'],
  ['Host my home', 'STAY_HOST'], ['Manage guest requests', 'STAY_REQUESTS'],
  ['How do I pay for a stay?', 'STAY_PAY'], ['Cancel a stay', 'STAY_CANCEL'],
  ['Review a past stay', 'STAY_REVIEW'], ['homely stay not showing', 'STAY_TRIPS'],
  ['expeses', 'EXPENSE_HELP'], ['Add an expense', 'EXPENSE_ADD'],
  ['Split a bill', 'EXPENSE_SPLIT'], ['Split 1200 among 4 friends', 'EXPENSE_SPLIT'],
  ['Show my expense balances', 'EXPENSE_BALANCE'], ['Settle up', 'EXPENSE_SETTLE'],
  ['Create an expense book', 'EXPENSE_BOOK'], ['Join book with code', 'EXPENSE_JOIN'],
  ['Set an expense budget', 'EXPENSE_BUDGET'], ['Edit an expense', 'EXPENSE_EDIT'],
  ['Undo an expense payment', 'EXPENSE_UNDO'], ['Split a hotel bill', 'EXPENSE_SPLIT'],
  ['SOS unsafe stay', 'SAFETY_SOS'], ['Find nearby parking', 'SEARCH_PARKING'],
  ['show my bookings', 'MY_BOOKINGS'], ['cancel my ride booking', 'CANCEL_BOOKING'],
]) test(query, () => assert.equal(intent(query), expected));

test('feature context and pending ride actions stay separate', () => {
  const pendingAction = { type: 'CANCEL_RIDE_BOOKING' };
  assert.equal(intent('cancel my stay', { pendingAction }), 'STAY_CANCEL');
  assert.equal(intent('yes', { pendingAction }), 'CONFIRM_PENDING');
  assert.equal(intent('what about payment?', { lastIntent: 'STAY_FIND' }), 'STAY_PAY');
  assert.equal(intent('by percentage', { lastIntent: 'EXPENSE_ADD' }), 'EXPENSE_SPLIT');
  assert.equal(intent('my ride bookings', { lastIntent: 'STAY_FIND' }), 'MY_BOOKINGS');
});

test('totals include only open shared books for the requester', async () => {
  const result = await featureAnswer('EXPENSE_BALANCE', 'my balances', 'me', {
    listGroups: async id => {
      assert.equal(id, 'me');
      return [{ myBalance: 12.23 }, { myBalance: -5.7 }, { myBalance: 50, type: 'SOLO' }, { myBalance: 60, isArchived: true }];
    },
  });
  assert.match(result.reply, /5[.]70.*12[.]23/);
  assert.equal(result.actions[0].route, '/expenses');
});

test('guest summary and past tab', async () => {
  const result = await featureAnswer('STAY_TRIPS', 'my stays', 'me', {
    getProfileSummary: async id => {
      assert.equal(id, 'me');
      return { guest: { upcomingTrips: 2, reviewsDue: 3 } };
    },
  });
  assert.match(result.reply, /2.*3/);
  const past = await featureAnswer('STAY_REVIEW', 'review a stay');
  assert.equal(past.actions[0].routeExtra, 1);
});

test('rounding and service failures', async () => {
  const result = await featureAnswer('EXPENSE_SPLIT', 'split 100 among 3');
  assert.match(result.reply, /33[.]34.*33[.]33/);
  const fallback = await featureAnswer('STAY_REQUESTS', 'guest requests', 'me', {});
  assert.match(fallback.reply, /could not refresh/);
  assert.equal(fallback.actions[0].route, '/homestay/hosting');
});

test('short follow-ups keep the right topic', () => {
  const expense = { lastIntent: 'EXPENSE_HELP' };
  assert.equal(intent('How do I join?', expense), 'EXPENSE_JOIN');
  assert.equal(intent('not showing', expense), 'EXPENSE_MISSING');
  assert.equal(intent('how to host?', { lastIntent: 'STAY_FIND' }), 'STAY_HOST');
  assert.equal(intent('not showing', { lastIntent: 'STAY_REQUESTS' }), 'STAY_REQUESTS');
  assert.equal(intent('my spending'), 'EXPENSE_SPENDING');
  assert.equal(intent('Find nearby parking', expense), 'SEARCH_PARKING');
  assert.equal(intent('Show my bookings', { lastIntent: 'SEARCH_RIDES' }), 'MY_BOOKINGS');
});

test('every feature prompt has a supported action and follow-ups', async () => {
  for (const query of ['find a stay', 'show my stays', 'host my home', 'manage guest requests',
    'review a past stay', 'cancel a stay', 'my expenses', 'split a bill', 'settle up',
    'expense budget', 'edit an expense', 'add an expense', 'show my spending']) {
    const name = intent(query);
    const result = await featureAnswer(name, query, 'fixture', {});
    assert.ok(result?.actions[0].route.startsWith(name.startsWith('STAY_') ? '/homestay' : '/expenses'), query);
    for (const suggestion of result.suggestions) {
      assert.match(intent(suggestion, {lastIntent: name}), /^(EXPENSE|STAY)_/, suggestion);
    }
  }
});
