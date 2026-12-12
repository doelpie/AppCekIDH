import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mergeFollowedUpIds,
  matchesFollowUpFilter,
  countFollowUpStats
} from './followUpUtils';

test('mergeFollowedUpIds adds single and batch IDs without mutating original set', () => {
  const initial = new Set<string>(['po-1']);
  const updated = mergeFollowedUpIds(initial, ['po-2', 'po-3', '', 'po-1']);

  assert.equal(initial.size, 1);
  assert.equal(updated.size, 3);
  assert.equal(updated.has('po-1'), true);
  assert.equal(updated.has('po-2'), true);
  assert.equal(updated.has('po-3'), true);
});

test('matchesFollowUpFilter filters all, followed, and unfollowed correctly', () => {
  const followedMap = new Map<string, string>([
    ['po-1', 'wa_sent'],
    ['po-3', 'wa_sent']
  ]);

  assert.equal(matchesFollowUpFilter('po-1', followedMap, 'all'), true);
  assert.equal(matchesFollowUpFilter('po-2', followedMap, 'all'), true);

  assert.equal(matchesFollowUpFilter('po-1', followedMap, 'followed'), true);
  assert.equal(matchesFollowUpFilter('po-2', followedMap, 'followed'), false);

  assert.equal(matchesFollowUpFilter('po-1', followedMap, 'unfollowed'), false);
  assert.equal(matchesFollowUpFilter('po-2', followedMap, 'unfollowed'), true);
});

test('countFollowUpStats calculates accurate scoped counts', () => {
  const rows = [
    { rowId: 'po-1' },
    { rowId: 'po-2' },
    { rowId: 'po-3' },
    { rowId: 'po-4' }
  ];
  const followed = new Set<string>(['po-1', 'po-3', 'po-outside-scope']);

  const stats = countFollowUpStats(rows, (r) => r.rowId, followed);
  assert.deepEqual(stats, {
    total: 4,
    followed: 2,
    unfollowed: 2
  });
});
