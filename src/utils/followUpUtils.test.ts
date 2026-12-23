import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isCompletedFollowUpStatus,
  matchesFollowUpFilter,
  countCompletedFollowUps,
  getOrderFollowUpDocId,
} from './followUpUtils';
import type { FollowUpRecord } from '../services/firestoreService';
import type { ProcessedOrderRow } from '../types';

function makeFollowUp(docId: string, status: FollowUpRecord['status']): FollowUpRecord {
  const now = new Date().toISOString();
  return {
    docId,
    targetType: 'order',
    businessId: docId.replace(/^fu_/, ''),
    noPoIdh: 'PO-1',
    principal: 'P1',
    prodOk: 'PR1',
    namaPelanggan: 'TOKO',
    titikKirim: 'DENPASAR',
    admint: 'ADM',
    status,
    notes: '',
    followedUpAt: now,
    updatedAt: now,
  };
}

function makeOrder(rowId: string): ProcessedOrderRow {
  return {
    rowId,
    tglPoIdh: '01-05-2026',
    noPoIdh: rowId,
    prodOk: 'PR1',
    principal: 'P1',
    namaPelanggan: 'TOKO',
    titikKirim: 'DENPASAR',
    admint: 'ADM',
    statusProduk: 'OPEN',
    isStatusBlank: true,
    statusKind: 'open',
  };
}

test('isCompletedFollowUpStatus counts only wa_sent and confirmed (never pending or canceled)', () => {
  assert.equal(isCompletedFollowUpStatus('wa_sent'), true);
  assert.equal(isCompletedFollowUpStatus('confirmed'), true);
  assert.equal(isCompletedFollowUpStatus('pending'), false);
  assert.equal(isCompletedFollowUpStatus('canceled'), false);
  assert.equal(isCompletedFollowUpStatus(undefined), false);
});

test('matchesFollowUpFilter filters all, followed, and unfollowed accurately', () => {
  const followUpMap = new Map<string, FollowUpRecord>([
    ['fu_ord_1', makeFollowUp('fu_ord_1', 'wa_sent')],
    ['fu_ord_2', makeFollowUp('fu_ord_2', 'pending')],
    ['fu_ord_3', makeFollowUp('fu_ord_3', 'confirmed')],
    ['fu_ord_4', makeFollowUp('fu_ord_4', 'canceled')],
  ]);

  assert.equal(matchesFollowUpFilter('fu_ord_1', 'all', followUpMap), true);
  assert.equal(matchesFollowUpFilter('fu_ord_2', 'all', followUpMap), true);

  assert.equal(matchesFollowUpFilter('fu_ord_1', 'followed', followUpMap), true);
  assert.equal(matchesFollowUpFilter('fu_ord_3', 'followed', followUpMap), true);
  assert.equal(matchesFollowUpFilter('fu_ord_2', 'followed', followUpMap), false);
  assert.equal(matchesFollowUpFilter('fu_ord_4', 'followed', followUpMap), false);
  assert.equal(matchesFollowUpFilter('fu_ord_missing', 'followed', followUpMap), false);

  assert.equal(matchesFollowUpFilter('fu_ord_1', 'unfollowed', followUpMap), false);
  assert.equal(matchesFollowUpFilter('fu_ord_2', 'unfollowed', followUpMap), true);
  assert.equal(matchesFollowUpFilter('fu_ord_4', 'unfollowed', followUpMap), true);
  assert.equal(matchesFollowUpFilter('fu_ord_missing', 'unfollowed', followUpMap), true);
});

test('countCompletedFollowUps calculates accurate scoped counts excluding pending and canceled', () => {
  const rows = [
    makeOrder('ord_1'),
    makeOrder('ord_2'),
    makeOrder('ord_3'),
    makeOrder('ord_4'),
  ];
  const followUpMap = new Map<string, FollowUpRecord>([
    [getOrderFollowUpDocId(rows[0]), makeFollowUp(getOrderFollowUpDocId(rows[0]), 'wa_sent')],
    [getOrderFollowUpDocId(rows[1]), makeFollowUp(getOrderFollowUpDocId(rows[1]), 'pending')],
    [getOrderFollowUpDocId(rows[2]), makeFollowUp(getOrderFollowUpDocId(rows[2]), 'confirmed')],
    [getOrderFollowUpDocId(rows[3]), makeFollowUp(getOrderFollowUpDocId(rows[3]), 'canceled')],
    ['fu_ord_outside', makeFollowUp('fu_ord_outside', 'wa_sent')],
  ]);

  const stats = countCompletedFollowUps(rows, followUpMap);
  assert.deepEqual(stats, {
    followedCount: 2,
    unfollowedCount: 2,
  });
});
