import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  InMemoryAppServerStore,
  StoreError,
} from '../server/store';
import {
  MAX_CHUNK_UTF8_BYTES,
  computeChunkManifestChecksum,
  computeContentHash,
  decodeChunkItemsPayload,
  extractLegacyDatasetBatches,
  mergeClosingBatchDatasets,
  packItemsIntoByteBoundedChunks,
  packItemsIntoByteBoundedChunksAsync,
  trimUtf8,
  utf8ByteLength,
} from '../src/utils/datasetVersioning';
import {
  VersionedScopedStorage,
  type StorageScopeContext,
  type VersionedKvDriver,
} from '../src/utils/idbStorage';
import {
  parseCsvFileWithSummary,
  parseReturCsvFileWithSummary,
} from '../src/utils/csvParser';
import {
  DEFAULT_MASTER_DEPO,
  DEFAULT_MASTER_DPS,
} from '../src/data/masterPcpData';
import type { ProcessedOrderRow, ProcessedReturRow, ReturItemDetail } from '../src/types';

function createMemoryKvDriver(opts?: { failOnPutCallNumber?: number }): VersionedKvDriver {
  const stores = new Map<string, Map<string, unknown>>();
  let putCalls = 0;

  const getStore = (name: string) => {
    let s = stores.get(name);
    if (!s) {
      s = new Map();
      stores.set(name, s);
    }
    return s;
  };

  return {
    async get<T>(storeName: string, key: string): Promise<T | undefined> {
      return getStore(storeName).get(key) as T | undefined;
    },
    async put(storeName: string, key: string, value: unknown): Promise<void> {
      putCalls++;
      if (opts?.failOnPutCallNumber && putCalls === opts.failOnPutCallNumber) {
        const err = new Error('QuotaExceededError: storage full');
        err.name = 'QuotaExceededError';
        throw err;
      }
      getStore(storeName).set(key, structuredClone(value));
    },
    async delete(storeName: string, key: string): Promise<void> {
      getStore(storeName).delete(key);
    },
    async keys(storeName: string): Promise<string[]> {
      return Array.from(getStore(storeName).keys());
    },
  };
}

async function publishHelper<T>(
  store: InMemoryAppServerStore,
  dataset: 'orders' | 'retur' | 'closing',
  items: T[],
  params: {
    uploadId: string;
    fileName: string;
    baseRevision: number;
    clientClearEpoch?: number;
    contentHash?: string;
    headers?: string[];
  }
) {
  const nowIso = new Date().toISOString();
  const chunks = packItemsIntoByteBoundedChunks(items);
  const checksum = computeChunkManifestChecksum(
    chunks.map((c) => ({ chunkIndex: c.chunkIndex, checksum: c.checksum }))
  );
  const contentHash =
    params.contentHash || computeContentHash([dataset, String(items.length), checksum]);

  const init = await store.initStageUpload({
    dataset,
    uploadId: params.uploadId,
    baseRevision: params.baseRevision,
    clientClearEpoch: params.clientClearEpoch,
    rowCount: items.length,
    expectedChunkCount: chunks.length,
    checksum,
    fileName: params.fileName,
    contentHash,
    createdByUid: 'uid_admin',
    nowIso,
    meta: params.headers ? { headers: params.headers, columnCount: params.headers.length } : undefined,
  });

  if (init.duplicateSkipped) {
    return { duplicateSkipped: true, pointer: await store.getDatasetPointer(dataset) };
  }

  for (const chunk of chunks) {
    await store.writeStageChunk({
      dataset,
      uploadId: params.uploadId,
      chunkIndex: chunk.chunkIndex,
      checksum: chunk.checksum,
      items: chunk.items,
      actorUid: 'uid_admin',
      nowIso,
    });
  }

  const committed = await store.commitStageUpload({
    dataset,
    uploadId: params.uploadId,
    actorUid: 'uid_admin',
    nowIso,
  });
  return { duplicateSkipped: false, pointer: committed.pointer };
}

describe('Versioned Storage, Atomic Publish, Conflict Safety & Zero Silent Scale Caps', () => {
  it('rolls back staged IndexedDB chunks on QuotaExceededError and preserves active version', async () => {
    const driver = createMemoryKvDriver({ failOnPutCallNumber: 4 });
    const storage = new VersionedScopedStorage(driver);
    const ctx: StorageScopeContext = {
      projectId: 'dev-proj',
      databaseId: 'cekorderidhlookup',
      uid: 'uid_user_a',
    };

    // Commit version 1 cleanly (1 chunk + 1 pointer = 2 puts)
    const v1 = await storage.saveVersionedChunks({
      ctx,
      scope: 'orders',
      items: [{ id: 1 }, { id: 2 }],
      fileName: 'v1.csv',
      revision: 1,
      clearEpoch: 0,
    });
    assert.equal(v1.revision, 1);

    // Attempt version 2 that requires 2 chunks; 2nd chunk write (4th total put) throws QuotaExceededError
    await assert.rejects(
      () =>
        storage.saveVersionedChunks({
          ctx,
          scope: 'orders',
          items: [{ id: 10, pad: 'x'.repeat(200) }, { id: 20, pad: 'y'.repeat(200) }],
          fileName: 'v2.csv',
          revision: 2,
          clearEpoch: 0,
          maxChunkBytes: 250,
        }),
      /QuotaExceededError/
    );

    // Version 1 must remain 100% intact and readable!
    const loaded = await storage.loadVersionedChunks<{ id: number }>({ ctx, scope: 'orders' });
    assert.ok(loaded);
    assert.equal(loaded.pointer.revision, 1);
    assert.equal(loaded.items.length, 2);
    assert.equal(loaded.items[0].id, 1);
  });

  it('refuses partial reads on missing chunks and enforces cross-user namespace isolation', async () => {
    const driver = createMemoryKvDriver();
    const storage = new VersionedScopedStorage(driver);
    const ctxA: StorageScopeContext = { projectId: 'p', databaseId: 'cekorderidhlookup', uid: 'uid_a' };
    const ctxB: StorageScopeContext = { projectId: 'p', databaseId: 'cekorderidhlookup', uid: 'uid_b' };

    await storage.saveVersionedChunks({
      ctx: ctxA,
      scope: 'orders',
      items: [{ n: 1 }, { n: 2 }],
      fileName: 'a.csv',
      revision: 1,
      clearEpoch: 0,
      maxChunkBytes: 40,
    });
    await storage.saveVersionedChunks({
      ctx: ctxB,
      scope: 'orders',
      items: [{ n: 99 }],
      fileName: 'b.csv',
      revision: 1,
      clearEpoch: 0,
    });

    // Cross-user isolation
    const loadedB = await storage.loadVersionedChunks<{ n: number }>({ ctx: ctxB, scope: 'orders' });
    assert.equal(loadedB?.items.length, 1);
    assert.equal(loadedB?.items[0].n, 99);

    // Corrupt user A by deleting one chunk -> reader MUST refuse partial data
    const chunkKeys = await driver.keys('closing_chunks');
    const aChunk = chunkKeys.find((k) => k.includes('uid_a:orders:v:'));
    assert.ok(aChunk);
    await driver.delete('closing_chunks', aChunk);

    await assert.rejects(
      () => storage.loadVersionedChunks({ ctx: ctxA, scope: 'orders' }),
      /rusak atau tidak lengkap/i
    );

    // Clearing user A does NOT affect user B
    await storage.clearAllUserCaches(ctxA);
    const stillB = await storage.loadVersionedChunks<{ n: number }>({ ctx: ctxB, scope: 'orders' });
    assert.equal(stillB?.items.length, 1);
  });

  it('never leaks unpublished staging chunks, enforces CAS 409 conflicts, deduplicates Closing, and blocks stale post-Clear resurrection', async () => {
    const store = new InMemoryAppServerStore();
    const nowIso = new Date().toISOString();

    // Publish initial revision 1
    const r1 = await publishHelper(store, 'orders', [{ rowId: 'r1' }, { rowId: 'r2' }], {
      uploadId: 'ord_v1',
      fileName: 'v1.csv',
      baseRevision: 0,
    });
    assert.equal(r1.pointer.revision, 1);

    // Interrupted upload: stage 1 of 3 chunks and NEVER commit
    await store.initStageUpload({
      dataset: 'orders',
      uploadId: 'ord_interrupted',
      baseRevision: 1,
      rowCount: 3,
      expectedChunkCount: 3,
      checksum: 'deadbeef',
      fileName: 'broken.csv',
      contentHash: 'h_broken',
      createdByUid: 'uid_admin',
      nowIso,
    });
    await store.writeStageChunk({
      dataset: 'orders',
      uploadId: 'ord_interrupted',
      chunkIndex: 0,
      checksum: computeChunkManifestChecksum([]),
      items: [{ rowId: 'partial_never_visible' }],
      actorUid: 'uid_admin',
      nowIso,
    });

    // Published read MUST still return v1 (2 rows), NEVER the partial staged chunk
    const pubAfterInterrupt = await store.getPublishedDataset('orders');
    assert.equal(pubAfterInterrupt.pointer.revision, 1);
    assert.equal(pubAfterInterrupt.items.length, 2);

    // Stale baseRevision (0 instead of 1) -> 409 Conflict
    await assert.rejects(
      () =>
        publishHelper(store, 'orders', [{ rowId: 'stale' }], {
          uploadId: 'ord_stale',
          fileName: 'stale.csv',
          baseRevision: 0,
        }),
      (err: unknown) => err instanceof StoreError && err.statusCode === 409
    );

    // Smaller replacement (1 row replacing 2 rows) & empty clear refresh cleanly by revision
    const rSmaller = await publishHelper(store, 'orders', [{ rowId: 'only_one' }], {
      uploadId: 'ord_v2',
      fileName: 'smaller.csv',
      baseRevision: 1,
    });
    assert.equal(rSmaller.pointer.revision, 2);
    const pubSmaller = await store.getPublishedDataset('orders');
    assert.equal(pubSmaller.items.length, 1);

    // Clear bumps clearEpoch
    const clearedPtr = await store.clearDatasetAtomic({
      dataset: 'orders',
      baseRevision: 2,
      actorUid: 'uid_admin',
      reason: 'test clear',
      nowIso,
    });
    assert.equal(clearedPtr.clearEpoch, 1);
    const pubEmpty = await store.getPublishedDataset('orders');
    assert.equal(pubEmpty.items.length, 0);

    // Stale queued upload carrying pre-clear clientClearEpoch=0 MUST be rejected (cannot resurrect cleared data!)
    await assert.rejects(
      () =>
        publishHelper(store, 'orders', [{ rowId: 'zombie' }], {
          uploadId: 'ord_zombie',
          fileName: 'zombie.csv',
          baseRevision: clearedPtr.revision,
          clientClearEpoch: 0,
        }),
      (err: unknown) => err instanceof StoreError && err.statusCode === 409
    );

    // Closing append-only + duplicate contentHash skip + unpublished 1-of-3 fragment never visible
    const c1 = await publishHelper(store, 'closing', ['a\tb', 'c\td'], {
      uploadId: 'cls_b1',
      fileName: 'mei.csv',
      baseRevision: 0,
      contentHash: 'hash_mei_unique',
      headers: ['Principal', 'Status'],
    });
    assert.equal(c1.duplicateSkipped, false);

    await assert.rejects(
      () =>
        publishHelper(store, 'closing', ['a\tb', 'c\td'], {
          uploadId: 'cls_b1_dup',
          fileName: 'mei_copy.csv',
          baseRevision: c1.pointer.revision,
          contentHash: 'hash_mei_unique',
          headers: ['Principal', 'Status'],
        }),
      (err: unknown) =>
        err instanceof StoreError &&
        err.statusCode === 409 &&
        err.code === 'duplicate_closing_file'
    );

    // Stage 1 of 3 chunks for Closing batch 2 without committing
    await store.initStageUpload({
      dataset: 'closing',
      uploadId: 'cls_b2_partial',
      baseRevision: c1.pointer.revision,
      rowCount: 3,
      expectedChunkCount: 3,
      checksum: 'partial_chk',
      fileName: 'juni_partial.csv',
      contentHash: 'hash_juni_partial',
      createdByUid: 'uid_admin',
      nowIso,
      meta: { headers: ['Principal', 'Status'], columnCount: 2 },
    });
    await store.writeStageChunk({
      dataset: 'closing',
      uploadId: 'cls_b2_partial',
      chunkIndex: 0,
      checksum: 'chk0',
      items: ['ghost\trow'],
      actorUid: 'uid_admin',
      nowIso,
    });

    const pubClosing = await store.getPublishedDataset('closing');
    assert.equal(pubClosing.items.length, 2, 'Unpublished Closing fragment must not leak');
  });

  it('handles malformed CSV and empty Retur gracefully without corrupting state', async () => {
    const { rows: emptyOrders } = await parseCsvFileWithSummary(
      '',
      DEFAULT_MASTER_DPS,
      DEFAULT_MASTER_DEPO,
      'auto',
      undefined,
      { mode: 'raw_all', isRawCsvText: true }
    );
    assert.equal(emptyOrders.length, 0);

    const { rows: emptyRetur } = await parseReturCsvFileWithSummary(
      'ID Pengajuan,Status Retur\nR-1,Sudah dikonfirmasi',
      DEFAULT_MASTER_DPS,
      DEFAULT_MASTER_DEPO,
      'auto',
      true
    );
    assert.equal(emptyRetur.length, 0);
  });

  it('enforces ZERO silent truncation caps across 120,001 orders, 15,001 returns, 101 return items, 1,501 follow-ups, 401 principals, and 201 Closing headers', async () => {
    const store = new InMemoryAppServerStore();

    // 1. 120,001 non-OPEN orders packed into UTF-8 byte-bounded chunks (all <= 400 KiB)
    const bigOrders: ProcessedOrderRow[] = new Array(120_001);
    for (let i = 0; i < 120_001; i++) {
      bigOrders[i] = {
        rowId: `ord_${i}`,
        tglPoIdh: '01-05-2026',
        noPoIdh: `PO${i}`,
        namaPelanggan: 'TOKO UJI',
        prodOk: 'PR1',
        divisi: 'DIV1',
        principal: 'P1',
        titikKirim: 'DENPASAR',
        admint: 'ADM',
        statusProduk: 'Confirmed',
        isStatusBlank: false,
        statusKind: 'confirmed',
      };
    }
    const orderChunks = packItemsIntoByteBoundedChunks(bigOrders);
    let totalPackedOrders = 0;
    for (const c of orderChunks) {
      assert.ok(c.byteSize <= MAX_CHUNK_UTF8_BYTES, `Chunk exceeded 400 KiB: ${c.byteSize}`);
      assert.ok(utf8ByteLength(JSON.stringify(c.items)) <= MAX_CHUNK_UTF8_BYTES);
      totalPackedOrders += c.items.length;
    }
    assert.equal(totalPackedOrders, 120_001);

    // 2. 15,001 returns + 101 items inside a single return (never truncated at 30 or 100!)
    const bigReturs: ProcessedReturRow[] = new Array(15_001);
    const items101: ReturItemDetail[] = Array.from({ length: 101 }, (_, idx) => ({
      idProduk: `ID-${idx + 1}`,
      namaProduk: `SKU-${idx + 1}`,
      tipePengajuan: 'Retur',
      kuantitas: 1,
      satuan: 'PCS',
      kondisiProduk: 'Rusak',
      statusPermintaan: 'Pending',
      statusPengambilan: 'Belum',
      catatanPelanggan: '',
      catatanAdmin: '',
    }));
    for (let i = 0; i < 15_001; i++) {
      bigReturs[i] = {
        rowId: `ret_${i}`,
        idPengajuan: `R${i}`,
        waktuPengajuan: '2026-05-01',
        tglPengajuan: '01-05-2026',
        idPelanggan: `C${i}`,
        namaPelanggan: 'TOKO',
        alamatPelanggan: 'Jl. Uji',
        kotaKab: 'Denpasar',
        hpPelanggan: '08000000001',
        principal: 'P1',
        prodOk: 'PR1',
        divisi: 'DIV1',
        titikKirim: 'DENPASAR',
        admint: 'ADM',
        sumRetur: i === 0 ? 101 : 1,
        sumTukar: 0,
        totalQtyRetur: i === 0 ? 101 : 1,
        totalQtyTukar: 0,
        statusRetur: 'Belum dikonfirmasi',
        statusKonfirmasi: 'Belum dikonfirmasi',
        statusDariPelanggan: '',
        catatanPelanggan: '',
        items: i === 0 ? items101 : [],
      };
    }
    const returChunks = packItemsIntoByteBoundedChunks(bigReturs);
    const totalPackedReturs = returChunks.reduce((acc, c) => acc + c.items.length, 0);
    assert.equal(totalPackedReturs, 15_001);
    assert.equal(returChunks[0].items[0].items.length, 101);

    // 3. 1,501 follow-up records stored & listed completely
    const now = new Date().toISOString();
    const followUps1501 = Array.from({ length: 1501 }, (_, i) => ({
      docId: `fu_ord_${i}`,
      targetType: 'order' as const,
      businessId: `ord_${i}`,
      noPoIdh: `PO-${i}`,
      principal: 'P1',
      prodOk: 'PR1',
      namaPelanggan: 'TOKO',
      titikKirim: 'DENPASAR',
      admint: 'ADM',
      status: 'wa_sent' as const,
      notes: '',
      followedUpAt: now,
      updatedAt: now,
    }));
    await store.upsertFollowUpsAtomic({
      records: followUps1501,
      preserveConfirmedAndNotes: true,
      actorUid: 'uid_admin',
      nowIso: now,
    });
    const allFu = await store.listFollowUps();
    assert.equal(allFu.length, 1501);

    // 4. 401 Master Principal catalog entries preserved intact
    const catalog401 = Array.from({ length: 401 }, (_, i) => ({
      id: `cat_${i}`,
      principal: `Principal ${i}`,
      prdOk: `PK${i}`,
      divisi: 'DIV',
      nd: 'ND1',
    }));
    const savedMaster = await store.replaceMasterDataAtomic({
      dpsList: [],
      depoList: [],
      principalCatalog: catalog401,
      actorUid: 'uid_admin',
      nowIso: now,
    });
    assert.equal(savedMaster.principalCatalog.length, 401);

    // 5. 201 Closing headers preserved intact
    const headers201 = Array.from({ length: 201 }, (_, i) => `Kolom_${i + 1}`);
    const row201 = headers201.map((_, i) => `V${i + 1}`).join('\t');
    const cRes = await publishHelper(store, 'closing', [row201], {
      uploadId: 'cls_201h',
      fileName: 'wide.csv',
      baseRevision: 0,
      headers: headers201,
    });
    assert.equal(cRes.pointer.headers?.length, 201);
    const pubWide = await store.getPublishedDataset('closing');
    assert.equal(pubWide.pointer.headers?.length, 201);
  });

  it('decodes compact payloadJson & legacy items chunks, packs asynchronously, trims UTF-8 safely, and recovers legacy pre-v2 batches', async () => {
    // 1. Compact payloadJson vs legacy items decode
    const sampleItems = [{ id: 'po1', principal: 'Mondelez (Cadbury)' }, { id: 'po2', principal: 'P2' }];
    assert.deepEqual(
      decodeChunkItemsPayload({ payloadJson: JSON.stringify(sampleItems) }),
      sampleItems
    );
    assert.deepEqual(decodeChunkItemsPayload({ items: sampleItems }), sampleItems);
    assert.equal(decodeChunkItemsPayload({ payloadJson: '{bad json' }), null);
    assert.equal(decodeChunkItemsPayload({}), null);

    // 2. Async packer matches sync packer and respects byte bounds
    const asyncItems = Array.from({ length: 3000 }, (_, i) => ({
      rowId: `r_${i}`,
      val: `data_${i}`,
    }));
    let progressCalls = 0;
    const asyncChunks = await packItemsIntoByteBoundedChunksAsync(asyncItems, {
      maxChunkBytes: 32 * 1024,
      onPackProgress: () => {
        progressCalls += 1;
      },
    });
    assert.ok(progressCalls >= 2);
    assert.equal(
      asyncChunks.reduce((sum, c) => sum + c.items.length, 0),
      3000
    );
    for (const c of asyncChunks) {
      assert.ok(c.byteSize <= 32 * 1024);
    }

    // 3. UTF-8 byte-safe trim
    const emojiName = 'Laporan_📊_'.repeat(40);
    const trimmed = trimUtf8(emojiName, 60);
    assert.ok(utf8ByteLength(trimmed) <= 60);

    // 4. Legacy pre-v2 batch extraction (orders & closing with header alignment)
    const legacyOrders = extractLegacyDatasetBatches<{ rowId: string }>('orders', [
      { id: 'meta', data: { isMeta: true, fileName: 'Order_Lama.csv', updatedAt: '2026-04-01T00:00:00Z' } },
      { id: 'batch_2', data: { batchIndex: 2, rows: [{ rowId: 'o3' }] } },
      { id: 'batch_1', data: { batchIndex: 1, rows: [{ rowId: 'o1' }, { rowId: 'o2' }] } },
    ]);
    assert.equal(legacyOrders.fileName, 'Order_Lama.csv');
    assert.deepEqual(
      legacyOrders.items.map((x) => x.rowId),
      ['o1', 'o2', 'o3']
    );

    const legacyClosing = extractLegacyDatasetBatches<string>('closing', [
      {
        id: 'c_batch_0',
        data: {
          batchIndex: 0,
          headers: ['Principal', 'Status'],
          compactLines: ['Mondelez\tOPEN'],
          fileName: 'closing_apr.csv',
        },
      },
      {
        id: 'c_batch_1',
        data: {
          batchIndex: 1,
          headers: ['Status', 'Divisi', 'Principal'],
          compactLines: ['Confirmed\tSNACK\tCadbury'],
          fileName: 'closing_mei.csv',
        },
      },
    ]);
    assert.deepEqual(legacyClosing.headers, ['Principal', 'Status', 'Divisi']);
    assert.deepEqual(legacyClosing.items, ['Mondelez\tOPEN\t', 'Cadbury\tConfirmed\tSNACK']);

    // 5. Merge legacy Closing history with newly appended v2 Closing batch
    const mergedClosing = mergeClosingBatchDatasets(
      {
        headers: legacyClosing.headers,
        items: legacyClosing.items,
        batchesMeta: legacyClosing.batchesMeta,
      },
      {
        headers: ['Principal', 'Admin', 'Status'],
        items: ['Mondelez (Cadbury)\tTEGUH\tOPEN'],
        batchesMeta: [
          {
            uploadId: 'closing_v2_1',
            fileName: 'closing_juni.csv',
            uploadedAt: '2026-06-01T00:00:00Z',
            rowCount: 1,
            columnCount: 3,
            contentHash: 'h_juni',
            revision: 1,
          },
        ],
      }
    );
    assert.deepEqual(mergedClosing.headers, ['Principal', 'Status', 'Divisi', 'Admin']);
    assert.deepEqual(mergedClosing.items, [
      'Mondelez\tOPEN\t\t',
      'Cadbury\tConfirmed\tSNACK\t',
      'Mondelez (Cadbury)\tOPEN\t\tTEGUH',
    ]);
    assert.equal(mergedClosing.batchesMeta.length, 3);
  });
});
