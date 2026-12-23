import type { FollowUpFilterMode, ProcessedOrderRow, ProcessedReturRow } from '../types';
import type { FollowUpRecord, FollowUpStatus } from '../services/firestoreService';
import { buildOrderBusinessId, buildReturBusinessId, stableHashHex } from './parsingUtils';

/**
 * Deterministic, path-safe Firestore document ID for an Order follow-up record.
 * Uses stable business identity (invariant across row reorders) rather than fragile row indices.
 */
export function getOrderFollowUpDocId(row: ProcessedOrderRow): string {
  if (row.rowId && row.rowId.startsWith('ord_') && !/[/\\]/.test(row.rowId)) {
    return `fu_${row.rowId}`;
  }
  const businessId = buildOrderBusinessId({
    noPo: row.noPoIdh,
    principal: row.principal,
    idPelanggan: row.idPelanggan,
    namaToko: row.namaPelanggan,
    titikKirim: row.titikKirim,
    tanggal: row.tglPoIdh,
    produk: row.namaProduk || row.prodOk,
    nominal: row.nominal,
  });
  return `fu_${businessId}`;
}

/**
 * Deterministic, path-safe Firestore document ID for a Retur follow-up record.
 */
export function getReturFollowUpDocId(row: ProcessedReturRow): string {
  if (row.rowId && row.rowId.startsWith('ret_') && !/[/\\]/.test(row.rowId)) {
    return `fu_${row.rowId}`;
  }
  const cleanId = String(row.idPengajuan || '').trim();
  if (cleanId) {
    return `fu_ret_${stableHashHex(
      `${cleanId.toLowerCase()}|${String(row.principal || '').toLowerCase().trim()}|${String(row.titikKirim || '').toLowerCase().trim()}`
    )}`;
  }
  const businessId = buildReturBusinessId({
    noRetur: row.idPengajuan,
    principal: row.principal,
    idPelanggan: row.idPelanggan,
    namaToko: row.namaPelanggan,
    titikKirim: row.titikKirim,
    tanggal: row.tglPengajuan,
  });
  return `fu_${businessId}`;
}

/**
 * ONLY `wa_sent` and `confirmed` count as completed follow-ups.
 * `pending`, `canceled`, and deleted records NEVER inflate completed counts!
 */
export function isCompletedFollowUpStatus(status?: FollowUpStatus | string | null): boolean {
  return status === 'wa_sent' || status === 'confirmed';
}

export function isRecordFollowedUp(
  docId: string,
  followUpMap: Map<string, FollowUpRecord>
): boolean {
  const rec = followUpMap.get(docId);
  if (!rec) return false;
  return isCompletedFollowUpStatus(rec.status);
}

export function matchesFollowUpFilter(
  docId: string,
  filterMode: FollowUpFilterMode | undefined,
  followUpMap: Map<string, FollowUpRecord>
): boolean {
  if (!filterMode || filterMode === 'all') return true;
  const completed = isRecordFollowedUp(docId, followUpMap);
  return filterMode === 'followed' ? completed : !completed;
}

export function countCompletedFollowUps(
  rows: ProcessedOrderRow[],
  followUpMap: Map<string, FollowUpRecord>
): { followedCount: number; unfollowedCount: number } {
  let followedCount = 0;
  let unfollowedCount = 0;
  for (const row of rows) {
    const docId = getOrderFollowUpDocId(row);
    if (isRecordFollowedUp(docId, followUpMap)) {
      followedCount++;
    } else {
      unfollowedCount++;
    }
  }
  return { followedCount, unfollowedCount };
}

export function countCompletedReturFollowUps(
  rows: ProcessedReturRow[],
  followUpMap: Map<string, FollowUpRecord>
): { followedCount: number; unfollowedCount: number } {
  let followedCount = 0;
  let unfollowedCount = 0;
  for (const row of rows) {
    const docId = getReturFollowUpDocId(row);
    if (isRecordFollowedUp(docId, followUpMap)) {
      followedCount++;
    } else {
      unfollowedCount++;
    }
  }
  return { followedCount, unfollowedCount };
}
