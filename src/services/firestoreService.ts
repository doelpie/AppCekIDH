import {
  collection,
  doc,
  getDocs,
  setDoc,
  deleteDoc,
  onSnapshot,
  writeBatch
} from 'firebase/firestore';
import { db, auth } from '../firebase';
import {
  MasterPcpEntry,
  MasterDepoEntry,
  MasterPrincipalCatalogEntry,
  ProcessedOrderRow,
  ProcessedReturRow,
  ClosingDataset,
  ClosingUploadBatchMeta,
  AppUserRecord,
  MenuPermissionKey
} from '../types';
import {
  DEFAULT_MASTER_DPS,
  DEFAULT_MASTER_DEPO,
  DEFAULT_MASTER_PRINCIPAL_CATALOG
} from '../data/masterPcpData';
import {
  saveOrdersToIndexedDB,
  clearOrdersInIndexedDB,
  saveReturToIndexedDB,
  clearReturInIndexedDB,
  saveClosingToIndexedDB,
  appendClosingToIndexedDB,
  clearClosingInIndexedDB
} from '../utils/idbStorage';
import { mergeClosingHeaders } from '../utils/closingParser';
import {
  DEFAULT_SUPER_ADMIN_USERNAME,
  ROLE_DEFAULT_MENUS,
  createBootstrapSuperAdminRecord,
  isValidUserRole,
  loadCachedAppUsers,
  normalizeUsername,
  saveCachedAppUsers
} from '../utils/authUtils';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write'
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email
        })) || []
    },
    operationType,
    path
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// Guard flags to prevent onSnapshot from firing dozens of intermediate re-renders during bulk batch writes
let isWritingOrdersBatch = false;
let isWritingReturBatch = false;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface FollowUpRecord {
  id: string;
  noPoIdh: string;
  tglPoIdh: string;
  prodOk: string;
  principal: string;
  idPelanggan: string;
  namaPelanggan: string;
  hpPelanggan: string;
  alamatPelanggan: string;
  titikKirim: string;
  admint: string;
  hpAdmin?: string;
  statusProduk: string;
  followUpStatus: 'pending' | 'wa_sent' | 'confirmed' | 'canceled';
  catatan: string;
  updatedAt?: string;
  createdAt?: string;
}

// 1. Fetch Master PCP from Firestore
export async function fetchMasterDpsFromFirestore(): Promise<MasterPcpEntry[]> {
  try {
    const colRef = collection(db, 'master_pcp');
    const snapshot = await getDocs(colRef);
    if (snapshot.empty) return [];
    return snapshot.docs.map((docSnap) => {
      const data = docSnap.data() as Omit<MasterPcpEntry, 'id'>;
      return {
        id: docSnap.id,
        titikKirim: data.titikKirim || 'DENPASAR',
        principal: data.principal || '',
        prdOk: data.prdOk || '',
        divisi: data.divisi || '',
        admin: data.admin || '-',
        nd: data.nd || '',
        noHp: data.noHp || ''
      };
    });
  } catch (err) {
    console.warn('Firestore fetch master_pcp error:', err);
    return [];
  }
}

// 2. Fetch Master Depo (Titik Kirim) from Firestore
export async function fetchMasterDepoFromFirestore(): Promise<MasterDepoEntry[]> {
  try {
    const colRef = collection(db, 'master_depo');
    const snapshot = await getDocs(colRef);
    if (snapshot.empty) return [];
    return snapshot.docs.map((docSnap) => {
      const d = docSnap.data() as MasterDepoEntry;
      return {
        id: d.id || docSnap.id,
        titikKirim: d.titikKirim || docSnap.id,
        area: d.area || '',
        admint: d.admint || '',
        noHp: d.noHp || '',
        alamat: d.alamat || '',
        latLong: d.latLong || ''
      };
    });
  } catch (err) {
    console.warn('Firestore fetch master_depo error:', err);
    return [];
  }
}

// 2b. Fetch Master Principal Catalog from Firestore
export async function fetchPrincipalCatalogFromFirestore(): Promise<MasterPrincipalCatalogEntry[]> {
  try {
    const colRef = collection(db, 'master_principal_catalog');
    const snapshot = await getDocs(colRef);
    if (snapshot.empty) return [];
    return snapshot.docs.map((docSnap) => {
      const d = docSnap.data() as Omit<MasterPrincipalCatalogEntry, 'id'>;
      return {
        id: docSnap.id,
        principal: d.principal || '',
        prdOk: d.prdOk || '',
        divisi: d.divisi || '',
        nd: d.nd || ''
      };
    });
  } catch (err) {
    console.warn('Firestore fetch master_principal_catalog error:', err);
    return [];
  }
}

// 3. Save single Master PCP to Firestore
export async function saveMasterPcpToFirestore(entry: MasterPcpEntry): Promise<void> {
  try {
    const docRef = doc(db, 'master_pcp', entry.id);
    await setDoc(docRef, {
      titikKirim: entry.titikKirim || 'DENPASAR',
      principal: entry.principal,
      prdOk: entry.prdOk,
      divisi: entry.divisi || '',
      admin: entry.admin || '',
      nd: entry.nd || '',
      noHp: entry.noHp || '',
      updatedAt: new Date().toISOString()
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'master_pcp');
  }
}

// 4. Sync current Master Data (PCP, Titik Kirim, Principal Catalog) to Firestore in safe chunks
export async function syncCustomMasterToFirestore(
  dpsList: MasterPcpEntry[] = DEFAULT_MASTER_DPS,
  depoList: MasterDepoEntry[] = DEFAULT_MASTER_DEPO,
  principalCatalog: MasterPrincipalCatalogEntry[] = DEFAULT_MASTER_PRINCIPAL_CATALOG
): Promise<{ dpsCount: number; depoCount: number; catalogCount: number }> {
  try {
    const now = new Date().toISOString();

    // Commit Master PCP in chunks of 350 (since 425 rows + depo + catalog > 500 ops limit of a single batch)
    for (let i = 0; i < dpsList.length; i += 350) {
      const batch = writeBatch(db);
      const slice = dpsList.slice(i, i + 350);
      for (const item of slice) {
        const docRef = doc(db, 'master_pcp', item.id);
        batch.set(docRef, {
          titikKirim: item.titikKirim || 'DENPASAR',
          principal: item.principal,
          prdOk: item.prdOk,
          divisi: item.divisi || '',
          admin: item.admin || '',
          nd: item.nd || '',
          noHp: item.noHp || '',
          updatedAt: now
        });
      }
      await batch.commit();
    }

    // Commit Master Depo & Master Principal Catalog
    const batch2 = writeBatch(db);
    for (const depo of depoList) {
      const docId = (depo.id || depo.titikKirim).replace(/[^a-zA-Z0-9_-]/g, '_');
      const docRef = doc(db, 'master_depo', docId);
      batch2.set(docRef, {
        id: depo.id || docId,
        titikKirim: depo.titikKirim,
        area: depo.area || '',
        admint: depo.admint || '',
        noHp: depo.noHp || '',
        alamat: depo.alamat || '',
        latLong: depo.latLong || '',
        updatedAt: now
      });
    }

    for (const cat of principalCatalog.slice(0, 400)) {
      const docId = (cat.id || cat.principal).replace(/[^a-zA-Z0-9_-]/g, '_');
      const docRef = doc(db, 'master_principal_catalog', docId);
      batch2.set(docRef, {
        principal: cat.principal,
        prdOk: cat.prdOk,
        divisi: cat.divisi || '',
        nd: cat.nd || '',
        updatedAt: now
      });
    }
    await batch2.commit();

    return {
      dpsCount: dpsList.length,
      depoCount: depoList.length,
      catalogCount: principalCatalog.length
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'master_pcp');
    return { dpsCount: 0, depoCount: 0, catalogCount: 0 };
  }
}

export async function seedDefaultMasterToFirestore(): Promise<{
  dpsCount: number;
  depoCount: number;
}> {
  const res = await syncCustomMasterToFirestore(
    DEFAULT_MASTER_DPS,
    DEFAULT_MASTER_DEPO,
    DEFAULT_MASTER_PRINCIPAL_CATALOG
  );
  return { dpsCount: res.dpsCount, depoCount: res.depoCount };
}

// Helper: Encode ProcessedOrderRow to ultra-compact tab-separated string (85% smaller in Firestore)
function encodeOrderRowCompact(r: ProcessedOrderRow): string {
  const clean = (s: string | undefined) => (s || '-').replace(/[\t\n\r]/g, ' ');
  const st = r.isStatusBlank ? 'OPEN' : clean(r.statusProduk);
  const blankFlag = r.isStatusBlank ? '1' : '0';
  return `${clean(r.rowId)}\t${clean(r.tglPoIdh)}\t${clean(r.noPoIdh)}\t${clean(r.namaPelanggan)}\t${clean(r.prodOk)}\t${clean(r.principal)}\t${clean(r.titikKirim)}\t${clean(r.admint)}\t${st}\t${blankFlag}\t${clean(r.hpAdmin || '')}`;
}

function decodeOrderRowCompact(line: string): ProcessedOrderRow {
  const parts = line.split('\t');
  const isBlank = parts[9] === '1' || parts[8] === 'OPEN';
  const rawHpAdmin = parts[10] && parts[10] !== '-' ? parts[10] : '';
  return {
    rowId: parts[0] || '',
    tglPoIdh: parts[1] || '-',
    noPoIdh: parts[2] || '-',
    namaPelanggan: parts[3] || '-',
    prodOk: parts[4] || '-',
    principal: parts[5] || '-',
    titikKirim: parts[6] || 'DENPASAR',
    admint: parts[7] || '-',
    statusProduk: parts[8] || 'OPEN',
    isStatusBlank: isBlank,
    hpAdmin: rawHpAdmin
  };
}

// 5. Clear all old uploaded CSV Orders from Firestore & IndexedDB
export async function clearAllUploadedOrdersInFirestore(): Promise<void> {
  isWritingOrdersBatch = true;
  try {
    await clearOrdersInIndexedDB();

    const colRef = collection(db, 'uploaded_orders_batches');
    const existingSnap = await getDocs(colRef);
    if (!existingSnap.empty) {
      const docs = existingSnap.docs;
      for (let i = 0; i < docs.length; i += 250) {
        const batch = writeBatch(db);
        docs.slice(i, i + 250).forEach((d) => batch.delete(d.ref));
        await batch.commit();
        if (i + 250 < docs.length) await sleep(50);
      }
    }

    const followCol = collection(db, 'follow_up_orders');
    const followSnap = await getDocs(followCol);
    if (!followSnap.empty) {
      const fDocs = followSnap.docs.filter((d) => !d.id.startsWith('retur_'));
      for (let i = 0; i < fDocs.length; i += 250) {
        const batch = writeBatch(db);
        fDocs.slice(i, i + 250).forEach((d) => batch.delete(d.ref));
        await batch.commit();
      }
    }
  } catch (err) {
    console.warn('Error clearing old orders from Firestore:', err);
  } finally {
    isWritingOrdersBatch = false;
  }
}

// 6. Replace & Sync CSV Order rows to IndexedDB (100% capacity) & Firestore (Compact + Throttled)
export async function syncAllOrdersToFirestore(
  rows: ProcessedOrderRow[],
  fileName: string,
  onProgress?: (syncedRows: number, totalRows: number) => void
): Promise<void> {
  isWritingOrdersBatch = true;
  try {
    // Step 1: Delete old data from Firebase & IndexedDB first
    await clearAllUploadedOrdersInFirestore();
    isWritingOrdersBatch = true;

    if (rows.length === 0) return;

    // Step 2: Save 100% of rows into browser IndexedDB (handles 100MB-800MB without network bottleneck)
    await saveOrdersToIndexedDB(rows, fileName);

    // Step 3: Sync to Firebase Firestore using compact tabular encoding
    const MAX_CLOUD_ROWS = 120000;
    let rowsForCloud = rows;
    if (rows.length > MAX_CLOUD_ROWS) {
      const openRows = rows.filter((r) => r.isStatusBlank);
      const otherRows = rows.filter((r) => !r.isStatusBlank);
      const remainingQuota = Math.max(0, MAX_CLOUD_ROWS - openRows.length);
      rowsForCloud = [...openRows, ...otherRows.slice(0, remainingQuota)];
    }

    const CHUNK_SIZE = 3000; // 3,000 compact tab-delimited lines per doc (~250 KB, well under 1 MiB)
    const totalChunks = Math.ceil(rowsForCloud.length / CHUNK_SIZE);
    const now = new Date().toISOString();

    let syncedCount = 0;
    for (let startChunk = 0; startChunk < totalChunks; startChunk += 5) {
      const batch = writeBatch(db);
      const endChunk = Math.min(startChunk + 5, totalChunks);

      for (let c = startChunk; c < endChunk; c++) {
        const slice = rowsForCloud.slice(c * CHUNK_SIZE, (c + 1) * CHUNK_SIZE);
        const compactLines = slice.map(encodeOrderRowCompact);

        const docId = `batch_${String(c).padStart(5, '0')}`;
        const docRef = doc(db, 'uploaded_orders_batches', docId);
        batch.set(docRef, {
          batchIndex: c,
          fileName,
          totalRows: rows.length,
          updatedAt: now,
          compactLines
        });
        syncedCount += slice.length;
      }

      let retries = 2;
      while (retries >= 0) {
        try {
          await batch.commit();
          break;
        } catch (commitErr) {
          if (retries === 0) throw commitErr;
          retries--;
          await sleep(400);
        }
      }

      if (onProgress) {
        const displaySynced =
          rowsForCloud.length === rows.length
            ? syncedCount
            : Math.min(rows.length, Math.round((syncedCount / rowsForCloud.length) * rows.length));
        onProgress(displaySynced, rows.length);
      }

      if (endChunk < totalChunks) {
        await sleep(60);
      }
    }
  } catch (err) {
    console.warn('Error syncing orders to Firestore (local IndexedDB copy is intact):', err);
  } finally {
    isWritingOrdersBatch = false;
  }
}

// 7. Subscribe to Uploaded Orders from Firestore (supports both compactLines and legacy rows)
export function subscribeUploadedOrdersFromFirestore(
  callback: (rows: ProcessedOrderRow[], fileName: string) => void
): () => void {
  const colRef = collection(db, 'uploaded_orders_batches');
  return onSnapshot(
    colRef,
    (snapshot) => {
      if (isWritingOrdersBatch) return;

      if (snapshot.empty) {
        callback([], '');
        return;
      }
      const chunks = snapshot.docs
        .map(
          (d) =>
            d.data() as {
              batchIndex: number;
              fileName: string;
              rows?: ProcessedOrderRow[];
              compactLines?: string[];
            }
        )
        .sort((a, b) => a.batchIndex - b.batchIndex);

      const allRows: ProcessedOrderRow[] = [];
      let fileName = 'Data Tersinkron Firebase';
      for (const ch of chunks) {
        if (ch.fileName) fileName = ch.fileName;
        if (Array.isArray(ch.compactLines)) {
          for (let i = 0; i < ch.compactLines.length; i++) {
            allRows.push(decodeOrderRowCompact(ch.compactLines[i]));
          }
        } else if (Array.isArray(ch.rows)) {
          allRows.push(...ch.rows);
        }
      }
      callback(allRows, fileName);
    },
    (err) => {
      console.warn('Error subscribing to uploaded_orders_batches:', err);
    }
  );
}

// 8. Clear and Sync Retur & Tukar IDH to Firestore & IndexedDB
export async function clearAllReturInFirestore(): Promise<void> {
  isWritingReturBatch = true;
  try {
    await clearReturInIndexedDB();

    const colRef = collection(db, 'uploaded_retur_batches');
    const existingSnap = await getDocs(colRef);
    if (!existingSnap.empty) {
      const docs = existingSnap.docs;
      for (let i = 0; i < docs.length; i += 250) {
        const batch = writeBatch(db);
        docs.slice(i, i + 250).forEach((d) => batch.delete(d.ref));
        await batch.commit();
      }
    }

    const followCol = collection(db, 'follow_up_orders');
    const followSnap = await getDocs(followCol);
    if (!followSnap.empty) {
      const returFollowDocs = followSnap.docs.filter((d) => d.id.startsWith('retur_'));
      for (let i = 0; i < returFollowDocs.length; i += 250) {
        const batch = writeBatch(db);
        returFollowDocs.slice(i, i + 250).forEach((d) => batch.delete(d.ref));
        await batch.commit();
      }
    }
  } catch (err) {
    console.warn('Error clearing retur batches:', err);
  } finally {
    isWritingReturBatch = false;
  }
}

export async function syncAllReturToFirestore(
  rows: ProcessedReturRow[],
  fileName: string
): Promise<void> {
  isWritingReturBatch = true;
  try {
    await clearAllReturInFirestore();
    isWritingReturBatch = true;
    await saveReturToIndexedDB(rows, fileName);

    if (rows.length === 0) return;

    // Cap items per pengajuan in Firestore payload so no batch doc exceeds 1 MiB
    const sanitizedRows = rows.slice(0, 15000).map((r) => ({
      ...r,
      statusRetur: r.statusKonfirmasi || r.statusRetur || 'Belum dikonfirmasi',
      items: Array.isArray(r.items) ? r.items.slice(0, 30) : []
    }));

    const CHUNK_SIZE = 200;
    const totalChunks = Math.ceil(sanitizedRows.length / CHUNK_SIZE);
    const now = new Date().toISOString();

    for (let startChunk = 0; startChunk < totalChunks; startChunk += 5) {
      const batch = writeBatch(db);
      const endChunk = Math.min(startChunk + 5, totalChunks);

      for (let c = startChunk; c < endChunk; c++) {
        const slice = sanitizedRows.slice(c * CHUNK_SIZE, (c + 1) * CHUNK_SIZE);
        const docId = `retur_batch_${String(c).padStart(4, '0')}`;
        batch.set(doc(db, 'uploaded_retur_batches', docId), {
          batchIndex: c,
          fileName,
          updatedAt: now,
          rows: slice
        });
      }
      await batch.commit();
      if (endChunk < totalChunks) await sleep(60);
    }
  } catch (err) {
    console.warn('Error syncing retur to Firestore:', err);
  } finally {
    isWritingReturBatch = false;
  }
}

export function subscribeReturFromFirestore(
  callback: (rows: ProcessedReturRow[], fileName: string) => void
): () => void {
  const colRef = collection(db, 'uploaded_retur_batches');
  return onSnapshot(
    colRef,
    (snapshot) => {
      if (isWritingReturBatch) return;

      if (snapshot.empty) {
        callback([], '');
        return;
      }
      const chunks = snapshot.docs
        .map((d) => d.data() as { batchIndex: number; fileName: string; rows: ProcessedReturRow[] })
        .sort((a, b) => a.batchIndex - b.batchIndex);

      const allRows: ProcessedReturRow[] = [];
      let fileName = 'Retur & Tukar IDH';
      for (const ch of chunks) {
        if (ch.fileName) fileName = ch.fileName;
        if (Array.isArray(ch.rows)) {
          allRows.push(...ch.rows);
        }
      }
      callback(allRows, fileName);
    },
    (err) => {
      console.warn('Error subscribing to uploaded_retur_batches:', err);
    }
  );
}

// 9. Follow Up Records CRUD (No namaBarang saved!)
export function subscribeFollowUpOrders(
  callback: (records: FollowUpRecord[]) => void
): () => void {
  const colRef = collection(db, 'follow_up_orders');
  return onSnapshot(
    colRef,
    (snapshot) => {
      const records = snapshot.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<FollowUpRecord, 'id'>)
      }));
      callback(records);
    },
    (err) => {
      console.warn('Error subscribing to follow_up_orders:', err);
    }
  );
}

export async function saveFollowUpOrder(
  row: ProcessedOrderRow,
  followUpStatus: 'pending' | 'wa_sent' | 'confirmed' | 'canceled' = 'wa_sent',
  catatan: string = ''
): Promise<void> {
  try {
    const docRef = doc(db, 'follow_up_orders', row.rowId);
    const now = new Date().toISOString();
    await setDoc(
      docRef,
      {
        noPoIdh: row.noPoIdh,
        tglPoIdh: row.tglPoIdh,
        prodOk: row.prodOk,
        principal: row.principal,
        idPelanggan: row.idPelanggan || '-',
        namaPelanggan: row.namaPelanggan,
        hpPelanggan: row.hpPelanggan || '-',
        alamatPelanggan: row.alamatPelanggan || '-',
        titikKirim: row.titikKirim,
        admint: row.admint,
        hpAdmin: row.hpAdmin || '',
        statusProduk: row.isStatusBlank ? 'OPEN' : row.statusProduk,
        followUpStatus,
        catatan,
        updatedAt: now
      },
      { merge: true }
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'follow_up_orders');
  }
}

export async function saveBatchFollowUpOrders(
  rows: ProcessedOrderRow[],
  followUpStatus: 'pending' | 'wa_sent' | 'confirmed' | 'canceled' = 'wa_sent',
  catatan: string = ''
): Promise<void> {
  if (!rows || rows.length === 0) return;
  try {
    const now = new Date().toISOString();
    // Cap cloud batch write at 1,500 docs (6 batches of 250) so huge 50,000-row shares stay fast
    const rowsToSync = rows.slice(0, 1500);
    for (let i = 0; i < rowsToSync.length; i += 250) {
      const batch = writeBatch(db);
      const slice = rowsToSync.slice(i, i + 250);
      for (const row of slice) {
        if (!row.rowId) continue;
        const docRef = doc(db, 'follow_up_orders', row.rowId);
        batch.set(
          docRef,
          {
            noPoIdh: row.noPoIdh,
            tglPoIdh: row.tglPoIdh,
            prodOk: row.prodOk,
            principal: row.principal,
            idPelanggan: row.idPelanggan || '-',
            namaPelanggan: row.namaPelanggan,
            hpPelanggan: row.hpPelanggan || '-',
            alamatPelanggan: row.alamatPelanggan || '-',
            titikKirim: row.titikKirim,
            admint: row.admint,
            hpAdmin: row.hpAdmin || '',
            statusProduk: row.isStatusBlank ? 'OPEN' : row.statusProduk,
            followUpStatus,
            catatan,
            updatedAt: now
          },
          { merge: true }
        );
      }
      await batch.commit();
      if (i + 250 < rowsToSync.length) await sleep(40);
    }
  } catch (err) {
    console.warn('Batch follow-up orders sync warning:', err);
  }
}

export async function saveBatchFollowUpRetur(
  rows: ProcessedReturRow[],
  followUpStatus: 'pending' | 'wa_sent' | 'confirmed' | 'canceled' = 'wa_sent',
  catatan: string = 'Retur & Tukar WA Terkirim'
): Promise<void> {
  if (!rows || rows.length === 0) return;
  try {
    const now = new Date().toISOString();
    const rowsToSync = rows.slice(0, 1500);
    for (let i = 0; i < rowsToSync.length; i += 250) {
      const batch = writeBatch(db);
      const slice = rowsToSync.slice(i, i + 250);
      for (const row of slice) {
        if (!row.idPengajuan) continue;
        const docRef = doc(db, 'follow_up_orders', `retur_${row.idPengajuan}`);
        batch.set(
          docRef,
          {
            noPoIdh: `RETUR-${row.idPengajuan}`,
            tglPoIdh: row.tglPengajuan || '-',
            prodOk: row.prodOk || '-',
            principal: row.principal || '-',
            idPelanggan: row.idPelanggan || '-',
            namaPelanggan: row.namaPelanggan || '-',
            hpPelanggan: row.hpPelanggan || '-',
            alamatPelanggan: row.alamatPelanggan || '-',
            titikKirim: row.titikKirim || 'DENPASAR',
            admint: row.admint || '-',
            hpAdmin: row.hpAdmin || '',
            statusProduk: row.statusKonfirmasi || row.statusRetur || 'Belum dikonfirmasi',
            followUpStatus,
            catatan,
            updatedAt: now
          },
          { merge: true }
        );
      }
      await batch.commit();
      if (i + 250 < rowsToSync.length) await sleep(40);
    }
  } catch (err) {
    console.warn('Batch follow-up retur sync warning:', err);
  }
}

export async function updateFollowUpStatus(
  id: string,
  followUpStatus: 'pending' | 'wa_sent' | 'confirmed' | 'canceled',
  catatan?: string
): Promise<void> {
  try {
    const docRef = doc(db, 'follow_up_orders', id);
    const updateData: Record<string, string> = {
      followUpStatus,
      updatedAt: new Date().toISOString()
    };
    if (catatan !== undefined) {
      updateData.catatan = catatan;
    }
    await setDoc(docRef, updateData, { merge: true });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, 'follow_up_orders');
  }
}

export async function deleteFollowUpOrder(id: string): Promise<void> {
  try {
    const docRef = doc(db, 'follow_up_orders', id);
    await deleteDoc(docRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, 'follow_up_orders');
  }
}

// 10. Accumulative Data Closing IDH (NEVER clears existing data on upload; appends new batches!)
const CLOSING_COLLECTION = 'closing_idh_batches';
const MAX_CLOSING_CHUNK_BYTES = 700_000; // Safe UTF-8 margin below Firestore 1,048,576-byte doc limit
const MAX_CLOSING_CHUNK_ROWS = 2500; // Within firestore.rules <= 3000 constraint
const utf8Encoder = new TextEncoder();

function isQuotaOrOfflineError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  const code = (err as { code?: string })?.code || '';
  return (
    code === 'resource-exhausted' ||
    msg.includes('Quota exceeded') ||
    msg.includes('resource-exhausted') ||
    msg.includes('offline')
  );
}

function fastUtf8ByteLength(str: string): number {
  let bytes = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i++;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export async function syncClosingBatchToFirestoreOnly(
  uploadId: string,
  uploadedAt: string,
  mergedHeaders: string[],
  newCompactLines: string[],
  fileName: string,
  onProgress?: (syncedRows: number, totalRows: number) => void
): Promise<{
  uploadId: string;
  uploadedAt: string;
  chunksWritten: number;
  cloudQuotaReached?: boolean;
}> {
  if (newCompactLines.length === 0) {
    return { uploadId, uploadedAt, chunksWritten: 0 };
  }

  const safeFileName = (fileName || 'closing-idh.csv').slice(0, 300);
  const safeHeaders = mergedHeaders.slice(0, 200);

  // Pack compactLines into exact UTF-8 byte-safe chunks with ZERO Uint8Array allocation
  const chunks: string[][] = [];
  let currentChunk: string[] = [];
  let currentBytes = 0;

  for (let i = 0; i < newCompactLines.length; i++) {
    const line = newCompactLines[i];
    const lineBytes = fastUtf8ByteLength(line) + 8;

    if (
      currentChunk.length > 0 &&
      (currentChunk.length >= MAX_CLOSING_CHUNK_ROWS ||
        currentBytes + lineBytes > MAX_CLOSING_CHUNK_BYTES)
    ) {
      chunks.push(currentChunk);
      currentChunk = [];
      currentBytes = 0;
    }

    currentChunk.push(line);
    currentBytes += lineBytes;
  }

  if (currentChunk.length > 0) {
    chunks.push(currentChunk);
  }

  let chunksWritten = 0;
  let syncedRows = 0;
  const totalChunks = chunks.length;

  try {
    // Commit up to 3 writeBatches (4 chunks each = 12 chunks) concurrently for ~3x faster cloud upload
    const CHUNKS_PER_BATCH = 4;
    const CONCURRENT_BATCHES = 3;

    const batchRanges: Array<{ start: number; end: number }> = [];
    for (let s = 0; s < totalChunks; s += CHUNKS_PER_BATCH) {
      batchRanges.push({ start: s, end: Math.min(s + CHUNKS_PER_BATCH, totalChunks) });
    }

    for (let bIdx = 0; bIdx < batchRanges.length; bIdx += CONCURRENT_BATCHES) {
      const wave = batchRanges.slice(bIdx, bIdx + CONCURRENT_BATCHES);

      await Promise.all(
        wave.map(async ({ start, end }) => {
          const batch = writeBatch(db);
          let batchRows = 0;

          for (let c = start; c < end; c++) {
            const chunkLines = chunks[c];
            const docId = `closing_${uploadId}_${String(c).padStart(5, '0')}`;
            const docRef = doc(db, CLOSING_COLLECTION, docId);
            batch.set(docRef, {
              uploadId,
              chunkIndex: c,
              fileName: safeFileName,
              uploadedAt,
              totalUploadRows: newCompactLines.length,
              headers: safeHeaders,
              compactLines: chunkLines
            });
            batchRows += chunkLines.length;
          }

          let retries = 2;
          while (retries >= 0) {
            try {
              await batch.commit();
              chunksWritten += end - start;
              syncedRows += batchRows;
              if (onProgress) {
                onProgress(syncedRows, newCompactLines.length);
              }
              return;
            } catch (commitErr) {
              if (isQuotaOrOfflineError(commitErr)) {
                throw commitErr;
              }
              if (retries === 0) throw commitErr;
              retries--;
              await sleep(300);
            }
          }
        })
      );
    }

    return { uploadId, uploadedAt, chunksWritten };
  } catch (err) {
    if (isQuotaOrOfflineError(err)) {
      console.warn(
        'Firestore write quota reached during large Closing CSV sync; 100% of data is safely persisted in chunked IndexedDB:',
        err
      );
      return { uploadId, uploadedAt, chunksWritten, cloudQuotaReached: true };
    }
    handleFirestoreError(err, OperationType.WRITE, CLOSING_COLLECTION);
  }
}

export async function appendClosingBatchToFirestore(
  mergedHeaders: string[],
  newCompactLines: string[],
  fileName: string,
  fullAccumulatedDataset: ClosingDataset,
  onProgress?: (syncedRows: number, totalRows: number) => void
): Promise<{
  uploadId: string;
  uploadedAt: string;
  chunksWritten: number;
  cloudQuotaReached?: boolean;
}> {
  const uploadId = `upl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const uploadedAt = new Date().toISOString();

  const finalizedBatches = [...fullAccumulatedDataset.batches];
  if (finalizedBatches.length > 0) {
    finalizedBatches[finalizedBatches.length - 1] = {
      ...finalizedBatches[finalizedBatches.length - 1],
      uploadId,
      uploadedAt
    };
  }
  const finalizedDataset: ClosingDataset = {
    ...fullAccumulatedDataset,
    batches: finalizedBatches
  };

  // Step 1: Persist to chunked IndexedDB first (~0.4s)
  await appendClosingToIndexedDB(
    newCompactLines,
    mergedHeaders,
    finalizedBatches,
    finalizedDataset
  );

  // Step 2: Sync to Firestore concurrently
  return syncClosingBatchToFirestoreOnly(
    uploadId,
    uploadedAt,
    mergedHeaders,
    newCompactLines,
    fileName,
    onProgress
  );
}

export async function fetchClosingFromFirestore(
  minLinesToOverwriteLocal: number = 0
): Promise<ClosingDataset> {
  try {
    const colRef = collection(db, CLOSING_COLLECTION);
    const snapshot = await getDocs(colRef);
    if (snapshot.empty) {
      return { headers: [], compactLines: [], batches: [] };
    }

    interface RawClosingChunkDoc {
      uploadId: string;
      chunkIndex: number;
      fileName: string;
      uploadedAt: string;
      totalUploadRows?: number;
      headers: string[];
      compactLines: string[];
    }

    const byUpload = new Map<string, RawClosingChunkDoc[]>();
    snapshot.docs.forEach((docSnap) => {
      const d = docSnap.data() as RawClosingChunkDoc;
      if (!d || !d.uploadId) return;
      const list = byUpload.get(d.uploadId) || [];
      list.push(d);
      byUpload.set(d.uploadId, list);
    });

    const sortedUploadGroups = Array.from(byUpload.entries())
      .map(([uploadId, docs]) => {
        docs.sort((a, b) => (a.chunkIndex || 0) - (b.chunkIndex || 0));
        return {
          uploadId,
          uploadedAt: docs[0]?.uploadedAt || '',
          fileName: docs[0]?.fileName || 'closing-idh.csv',
          docs
        };
      })
      .sort((a, b) => a.uploadedAt.localeCompare(b.uploadedAt));

    // Pass 1: Compute unified mergedHeaders across all uploaded batches
    let mergedHeaders: string[] = [];
    for (const group of sortedUploadGroups) {
      for (const ch of group.docs) {
        if (Array.isArray(ch.headers) && ch.headers.length > 0) {
          mergedHeaders = mergeClosingHeaders(mergedHeaders, ch.headers);
        }
      }
    }

    // Pass 2: Collect compactLines aligned to mergedHeaders without allocating intermediate row objects
    const allCompactLines: string[] = [];
    const batches: ClosingUploadBatchMeta[] = [];

    for (const group of sortedUploadGroups) {
      let groupRowCount = 0;
      let groupColCount = 0;

      for (const ch of group.docs) {
        const chunkHeaders = Array.isArray(ch.headers) ? ch.headers : [];
        groupColCount = Math.max(groupColCount, chunkHeaders.length);

        const isPrefixAligned =
          chunkHeaders.length > 0 &&
          chunkHeaders.every((h, idx) => mergedHeaders[idx] === h);

        let remapIndices: Int32Array | null = null;
        if (!isPrefixAligned && chunkHeaders.length > 0) {
          const chMap = new Map<string, number>();
          for (let i = 0; i < chunkHeaders.length; i++) {
            chMap.set(chunkHeaders[i], i);
          }
          remapIndices = new Int32Array(mergedHeaders.length);
          for (let m = 0; m < mergedHeaders.length; m++) {
            const found = chMap.get(mergedHeaders[m]);
            remapIndices[m] = found !== undefined ? found : -1;
          }
        }

        if (Array.isArray(ch.compactLines)) {
          for (let i = 0; i < ch.compactLines.length; i++) {
            const rawLine = ch.compactLines[i];
            if (isPrefixAligned || !remapIndices) {
              allCompactLines.push(rawLine);
            } else {
              const parts = rawLine.split('\t');
              const remapped = new Array<string>(mergedHeaders.length);
              for (let m = 0; m < mergedHeaders.length; m++) {
                const srcIdx = remapIndices[m];
                remapped[m] = srcIdx >= 0 ? parts[srcIdx] || '' : '';
              }
              allCompactLines.push(remapped.join('\t'));
            }
            groupRowCount++;
          }
        }
      }

      batches.push({
        uploadId: group.uploadId,
        fileName: group.fileName,
        uploadedAt: group.uploadedAt,
        rowCount: groupRowCount,
        columnCount: groupColCount
      });
    }

    const dataset: ClosingDataset = {
      headers: mergedHeaders,
      compactLines: allCompactLines,
      batches
    };

    if (allCompactLines.length > 0 && allCompactLines.length >= minLinesToOverwriteLocal) {
      await saveClosingToIndexedDB(dataset);
    }

    return dataset;
  } catch (err) {
    if (isQuotaOrOfflineError(err)) {
      console.warn('Firestore read quota/offline warning during Closing fetch:', err);
      return { headers: [], compactLines: [], batches: [] };
    }
    handleFirestoreError(err, OperationType.LIST, CLOSING_COLLECTION);
  }
}

export async function clearAllClosingInFirestore(): Promise<number> {
  try {
    await clearClosingInIndexedDB();

    const colRef = collection(db, CLOSING_COLLECTION);
    const snapshot = await getDocs(colRef);
    if (snapshot.empty) return 0;

    const docs = snapshot.docs;
    for (let i = 0; i < docs.length; i += 250) {
      const batch = writeBatch(db);
      docs.slice(i, i + 250).forEach((d) => batch.delete(d.ref));
      await batch.commit();
      if (i + 250 < docs.length) await sleep(50);
    }

    return docs.length;
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, CLOSING_COLLECTION);
  }
}

// 11. App Users & Role Management (Firestore collection: app_users, with local cache fallback)
const APP_USERS_COLLECTION = 'app_users';

function sanitizeAppUserDoc(id: string, raw: Record<string, unknown>): AppUserRecord | null {
  const username = typeof raw.username === 'string' ? raw.username.trim() : '';
  const fullName = typeof raw.fullName === 'string' ? raw.fullName.trim() : username;
  const roleStr = typeof raw.role === 'string' ? raw.role : 'viewer';
  const passwordHash = typeof raw.passwordHash === 'string' ? raw.passwordHash : '';
  const passwordSalt = typeof raw.passwordSalt === 'string' ? raw.passwordSalt : '';

  if (!username || !passwordHash || !passwordSalt || !isValidUserRole(roleStr)) {
    return null;
  }

  const allowedMenusRaw = Array.isArray(raw.allowedMenus)
    ? (raw.allowedMenus.filter((m) => typeof m === 'string') as MenuPermissionKey[])
    : [...ROLE_DEFAULT_MENUS[roleStr]];

  return {
    id,
    username,
    fullName: fullName || username,
    email: typeof raw.email === 'string' ? raw.email : '',
    role: roleStr,
    passwordHash,
    passwordSalt,
    isActive: typeof raw.isActive === 'boolean' ? raw.isActive : true,
    allowedMenus: allowedMenusRaw,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
    lastLoginAt: typeof raw.lastLoginAt === 'string' ? raw.lastLoginAt : undefined
  };
}

function buildAppUserFirestorePayload(user: AppUserRecord): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    username: user.username.trim(),
    fullName: user.fullName.trim() || user.username.trim(),
    email: (user.email || '').trim(),
    role: user.role,
    passwordHash: user.passwordHash,
    passwordSalt: user.passwordSalt,
    isActive: Boolean(user.isActive),
    allowedMenus: Array.isArray(user.allowedMenus)
      ? user.allowedMenus.slice(0, 10)
      : [...ROLE_DEFAULT_MENUS[user.role]],
    createdAt: user.createdAt || new Date().toISOString(),
    updatedAt: user.updatedAt || new Date().toISOString()
  };
  if (user.lastLoginAt) {
    payload.lastLoginAt = user.lastLoginAt;
  }
  return payload;
}

export async function fetchAppUsersFromFirestore(): Promise<AppUserRecord[]> {
  try {
    const colRef = collection(db, APP_USERS_COLLECTION);
    const snapshot = await getDocs(colRef);
    if (snapshot.empty) {
      return loadCachedAppUsers();
    }
    const users: AppUserRecord[] = [];
    snapshot.docs.forEach((docSnap) => {
      const parsed = sanitizeAppUserDoc(docSnap.id, docSnap.data() as Record<string, unknown>);
      if (parsed) users.push(parsed);
    });
    users.sort((a, b) => a.username.localeCompare(b.username, 'id-ID'));
    if (users.length > 0) {
      saveCachedAppUsers(users);
    }
    return users;
  } catch (err) {
    console.warn('Firestore fetch app_users warning, falling back to cache:', err);
    return loadCachedAppUsers();
  }
}

export function subscribeAppUsersFromFirestore(
  callback: (users: AppUserRecord[]) => void
): () => void {
  const colRef = collection(db, APP_USERS_COLLECTION);
  return onSnapshot(
    colRef,
    (snapshot) => {
      if (snapshot.empty) {
        callback(loadCachedAppUsers());
        return;
      }
      const users: AppUserRecord[] = [];
      snapshot.docs.forEach((docSnap) => {
        const parsed = sanitizeAppUserDoc(docSnap.id, docSnap.data() as Record<string, unknown>);
        if (parsed) users.push(parsed);
      });
      users.sort((a, b) => a.username.localeCompare(b.username, 'id-ID'));
      saveCachedAppUsers(users);
      callback(users);
    },
    (err) => {
      console.warn('Error subscribing to app_users:', err);
    }
  );
}

export async function saveAppUserToFirestore(user: AppUserRecord): Promise<void> {
  // Always keep local cache consistent even if cloud quota/offline temporarily blocks write
  const cached = loadCachedAppUsers();
  const nextCache = [...cached.filter((u) => u.id !== user.id), user].sort((a, b) =>
    a.username.localeCompare(b.username, 'id-ID')
  );
  saveCachedAppUsers(nextCache);

  try {
    const docRef = doc(db, APP_USERS_COLLECTION, user.id);
    await setDoc(docRef, buildAppUserFirestorePayload(user));
  } catch (err) {
    if (isQuotaOrOfflineError(err)) {
      console.warn('Firestore quota/offline during app_user save; saved in local cache.');
      return;
    }
    handleFirestoreError(err, OperationType.WRITE, APP_USERS_COLLECTION);
  }
}

export async function deleteAppUserFromFirestore(userId: string): Promise<void> {
  const cached = loadCachedAppUsers();
  saveCachedAppUsers(cached.filter((u) => u.id !== userId));

  try {
    const docRef = doc(db, APP_USERS_COLLECTION, userId);
    await deleteDoc(docRef);
  } catch (err) {
    if (isQuotaOrOfflineError(err)) {
      console.warn('Firestore quota/offline during app_user delete; removed from local cache.');
      return;
    }
    handleFirestoreError(err, OperationType.DELETE, APP_USERS_COLLECTION);
  }
}

export async function updateAppUserLastLogin(user: AppUserRecord): Promise<AppUserRecord> {
  const updated: AppUserRecord = {
    ...user,
    lastLoginAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  await saveAppUserToFirestore(updated);
  return updated;
}

/**
 * Ensures the requested default Super Admin account (`teguh`) exists in Firestore & local cache.
 * Password is always stored as a salted PBKDF2-SHA256 hash, never plaintext.
 */
export async function ensureDefaultSuperAdminExists(): Promise<AppUserRecord[]> {
  let currentUsers: AppUserRecord[] = [];
  try {
    currentUsers = await fetchAppUsersFromFirestore();
  } catch {
    currentUsers = loadCachedAppUsers();
  }

  const hasTeguh = currentUsers.some(
    (u) => normalizeUsername(u.username) === DEFAULT_SUPER_ADMIN_USERNAME
  );

  if (hasTeguh) {
    return currentUsers;
  }

  const bootstrapAdmin = await createBootstrapSuperAdminRecord();
  try {
    await saveAppUserToFirestore(bootstrapAdmin);
  } catch (err) {
    console.warn('Could not persist bootstrap super admin to Firestore yet; kept in cache:', err);
  }

  const merged = [...currentUsers, bootstrapAdmin].sort((a, b) =>
    a.username.localeCompare(b.username, 'id-ID')
  );
  saveCachedAppUsers(merged);
  return merged;
}

