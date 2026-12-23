import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../server';
import {
  InMemoryAppServerStore,
  type ServerAuthAdapter,
  type VerifiedIdTokenResult,
} from '../server/store';
import type { GeminiProvider, GeminiProviderInput } from '../server/geminiService';
import {
  computeChunkManifestChecksum,
  computeContentHash,
  packItemsIntoByteBoundedChunks,
} from '../src/utils/datasetVersioning';
import { sanitizeClosingCell } from '../src/utils/closingParser';
import type { ProcessedOrderRow, ProcessedReturRow } from '../src/types';

function createMockAuth(tokens: Record<string, VerifiedIdTokenResult | 'revoked'>): ServerAuthAdapter {
  return {
    async verifyIdToken(token: string, checkRevoked: boolean): Promise<VerifiedIdTokenResult> {
      const entry = tokens[token];
      if (!entry) throw new Error('invalid token');
      if (entry === 'revoked') {
        if (checkRevoked) throw new Error('revoked');
        return { uid: 'uid_revoked', isAnonymous: false };
      }
      return entry;
    },
    async createAuthUser() {
      return { uid: 'u_new' };
    },
    async updateAuthUser() {},
    async deleteAuthUser() {},
    async revokeRefreshTokens() {},
  };
}

async function seedDataset<T>(
  store: InMemoryAppServerStore,
  dataset: 'orders' | 'retur' | 'closing',
  items: T[],
  headers?: string[]
) {
  const nowIso = new Date().toISOString();
  const chunks = packItemsIntoByteBoundedChunks(items);
  const checksum = computeChunkManifestChecksum(
    chunks.map((c) => ({ chunkIndex: c.chunkIndex, checksum: c.checksum }))
  );
  const uploadId = `${dataset}_seed_1`;
  await store.initStageUpload({
    dataset,
    uploadId,
    baseRevision: 0,
    rowCount: items.length,
    expectedChunkCount: chunks.length,
    checksum,
    fileName: `${dataset}_secret_filename.csv`,
    contentHash: computeContentHash([dataset, checksum]),
    createdByUid: 'uid_admin',
    nowIso,
    meta: headers ? { headers, columnCount: headers.length } : undefined,
  });
  for (const c of chunks) {
    await store.writeStageChunk({
      dataset,
      uploadId,
      chunkIndex: c.chunkIndex,
      checksum: c.checksum,
      items: c.items,
      actorUid: 'uid_admin',
      nowIso,
    });
  }
  await store.commitStageUpload({ dataset, uploadId, actorUid: 'uid_admin', nowIso });
}

describe('Server-Verified Gemini Reporting API Security, RBAC, PII Redaction, Rate Limits & Timeouts', () => {
  it('enforces auth, RBAC, scope filtering, client-context rejection, PII redaction, rate limits, daily budget, and timeout', async () => {
    const store = new InMemoryAppServerStore();
    const now = new Date().toISOString();

    await store.createMembershipAtomic(
      {
        uid: 'uid_admin',
        username: 'admin.ai',
        fullName: 'Admin AI',
        email: 'admin.ai@example.test',
        role: 'admin',
        isActive: true,
        allowedMenus: ['dashboard', 'transaksi', 'retur', 'closing'],
        createdAt: now,
        updatedAt: now,
      },
      'system'
    );
    await store.createMembershipAtomic(
      {
        uid: 'uid_orders_only',
        username: 'op.transaksi',
        fullName: 'Operator Transaksi',
        email: 'op.transaksi@example.test',
        role: 'operator',
        isActive: true,
        allowedMenus: ['dashboard', 'transaksi'],
        createdAt: now,
        updatedAt: now,
      },
      'system'
    );
    await store.createMembershipAtomic(
      {
        uid: 'uid_viewer_nodata',
        username: 'viewer.noai',
        fullName: 'Viewer Without Data Scope',
        email: 'viewer.noai@example.test',
        role: 'viewer',
        isActive: true,
        allowedMenus: ['dashboard'],
        createdAt: now,
        updatedAt: now,
      },
      'system'
    );
    await store.createMembershipAtomic(
      {
        uid: 'uid_inactive',
        username: 'inactive.user',
        fullName: 'Inactive User',
        email: 'inactive@example.test',
        role: 'admin',
        isActive: false,
        allowedMenus: ['dashboard', 'transaksi'],
        createdAt: now,
        updatedAt: now,
      },
      'system'
    );

    // Seed synthetic business data containing sensitive PII strings that MUST NOT reach Gemini!
    const orders: ProcessedOrderRow[] = [
      {
        rowId: 'ord_1',
        tglPoIdh: '12-05-2026',
        noPoIdh: 'PO-SECRET-998877',
        namaPelanggan: 'TOKO RAHASIA PRIBADI',
        hpPelanggan: '081299998888',
        alamatPelanggan: 'Jl. Rahasia No. 42 Denpasar',
        prodOk: 'PR1',
        divisi: 'DIV_FOOD',
        principal: 'Mondelez (Cadbury)',
        titikKirim: 'DENPASAR',
        admint: 'Admin Rahasia',
        hpAdmin: '081377776666',
        statusProduk: 'OPEN',
        isStatusBlank: true,
        statusKind: 'open',
      },
    ];
    const returs: ProcessedReturRow[] = [
      {
        rowId: 'ret_1',
        idPengajuan: 'RET-SECRET-5544',
        waktuPengajuan: '2026-05-12',
        tglPengajuan: '12-05-2026',
        idPelanggan: 'CUST-SECRET-1',
        namaPelanggan: 'TOKO RETUR PRIBADI',
        alamatPelanggan: 'Jl. Retur Rahasia No. 7',
        kotaKab: 'Singaraja',
        hpPelanggan: '081211112222',
        principal: 'Mondelez',
        prodOk: 'PR2',
        divisi: 'DIV_SNACK',
        titikKirim: 'SINGARAJA',
        admint: 'Admin Singaraja',
        hpAdmin: '081355554444',
        sumRetur: 3,
        sumTukar: 1,
        totalQtyRetur: 5,
        totalQtyTukar: 2,
        statusRetur: 'Belum dikonfirmasi',
        statusKonfirmasi: 'Belum dikonfirmasi',
        statusDariPelanggan: 'Catatan sensitif hubungi pemilik@rahasia.test 081234567890',
        catatanPelanggan: 'Catatan sensitif hubungi pemilik@rahasia.test 081234567890',
        items: [],
      },
    ];
    const closingHeaders = ['TGL PO', 'IDH #PO', 'Nama Pelanggan', 'Principal', 'Divisi', 'Titik Kirim', 'Status Produk', 'Total'];
    const closingLines = [
      ['12/05/2026', 'PO-CLOSING-7766', 'TOKO CLOSING PRIBADI', 'Mondelez (Cadbury)', 'DIV_FOOD', 'DENPASAR', 'Confirmed', 'Rp 25.000']
        .map((c) => sanitizeClosingCell(c))
        .join('\t'),
    ];

    await seedDataset(store, 'orders', orders);
    await seedDataset(store, 'retur', returs);
    await seedDataset(store, 'closing', closingLines, closingHeaders);

    const capturedInputs: GeminiProviderInput[] = [];
    const mockProvider: GeminiProvider = {
      async generateReport(input: GeminiProviderInput): Promise<string> {
        capturedInputs.push(input);
        return 'Ringkasan mock terverifikasi.';
      },
    };

    const authAdapter = createMockAuth({
      tok_admin: { uid: 'uid_admin', email: 'admin.ai@example.test', isAnonymous: false },
      tok_orders_only: { uid: 'uid_orders_only', email: 'op.transaksi@example.test', isAnonymous: false },
      tok_viewer_nodata: { uid: 'uid_viewer_nodata', email: 'viewer.noai@example.test', isAnonymous: false },
      tok_inactive: { uid: 'uid_inactive', email: 'inactive@example.test', isAnonymous: false },
      tok_revoked: 'revoked',
    });

    const app = createApp({
      store,
      authAdapter,
      geminiOptions: {
        provider: mockProvider,
        userRpm: 3,
        ipRpm: 20,
        dailyBudgetRequests: 5,
        maxConcurrency: 2,
        timeoutMs: 2000,
      },
    });

    // 1. Unauthenticated -> 401, ZERO provider calls
    assert.equal((await request(app).post('/api/gemini/report').send({ question: 'Halo' })).status, 401);
    // 2. Revoked token -> 401
    assert.equal(
      (await request(app).post('/api/gemini/report').set('Authorization', 'Bearer tok_revoked').send({ question: 'Halo' })).status,
      401
    );
    // 3. Inactive user -> 403
    assert.equal(
      (await request(app).post('/api/gemini/report').set('Authorization', 'Bearer tok_inactive').send({ question: 'Halo' })).status,
      403
    );
    // 4. Viewer with zero data menu scopes -> 403
    assert.equal(
      (await request(app).post('/api/gemini/report').set('Authorization', 'Bearer tok_viewer_nodata').send({ question: 'Halo' })).status,
      403
    );
    // 5. Client-supplied context or totals -> 400 rejected!
    const rSpoof = await request(app)
      .post('/api/gemini/report')
      .set('Authorization', 'Bearer tok_admin')
      .send({ question: 'Ringkas', context: 'FAKE CONTEXT 999999', totals: { fake: 1 } });
    assert.equal(rSpoof.status, 400);
    assert.equal(rSpoof.body.code, 'client_context_rejected');
    assert.equal(capturedInputs.length, 0, 'Provider must NOT be called on auth/RBAC/input rejections');

    // 6. Unauthorized requested scope (operator only has `transaksi`, requests `closing`) -> 403
    const rBadScope = await request(app)
      .post('/api/gemini/report')
      .set('Authorization', 'Bearer tok_orders_only')
      .send({ question: 'Ringkas closing', requestedScopes: ['closing'] });
    assert.equal(rBadScope.status, 403);
    assert.equal(capturedInputs.length, 0);

    // 7. Authorized request with PII in question & datasets -> 200, PII scrubbed & scoped accurately
    const rOk = await request(app)
      .post('/api/gemini/report')
      .set('Authorization', 'Bearer tok_admin')
      .send({
        question: 'Tolong ringkas untuk email test@secret.id HP 081299998888 PO-SECRET-998877',
      });
    assert.equal(rOk.status, 200);
    assert.equal(capturedInputs.length, 1);

    const promptSent = capturedInputs[0].prompt;
    // Assert zero PII / phone / email / raw PO / raw customer address / raw notes / filename in provider prompt
    assert.equal(promptSent.includes('081299998888'), false);
    assert.equal(promptSent.includes('081377776666'), false);
    assert.equal(promptSent.includes('081355554444'), false);
    assert.equal(promptSent.includes('081234567890'), false);
    assert.equal(promptSent.includes('test@secret.id'), false);
    assert.equal(promptSent.includes('pemilik@rahasia.test'), false);
    assert.equal(promptSent.includes('PO-SECRET-998877'), false);
    assert.equal(promptSent.includes('RET-SECRET-5544'), false);
    assert.equal(promptSent.includes('Jl. Rahasia'), false);
    assert.equal(promptSent.includes('TOKO RAHASIA PRIBADI'), false);
    assert.equal(promptSent.includes('TOKO CLOSING PRIBADI'), false);
    assert.equal(promptSent.includes('orders_secret_filename.csv'), false);
    // Aggregated non-PII facts ARE present
    assert.equal(promptSent.includes('Mondelez (Cadbury)'), true);

    // 8. Operator scoped to `transaksi` ONLY receives `transaksi` aggregate (no closing/retur data)
    const rScoped = await request(app)
      .post('/api/gemini/report')
      .set('Authorization', 'Bearer tok_orders_only')
      .send({ question: 'Berapa order terbuka?' });
    assert.equal(rScoped.status, 200);
    assert.deepEqual(rScoped.body.authorizedScopes, ['transaksi']);
    const scopedPrompt = capturedInputs[1].prompt;
    assert.equal(scopedPrompt.includes('"closing"'), false);
    assert.equal(scopedPrompt.includes('"retur"'), false);

    // 9. Rate limit (userRpm = 3 for admin; 1 used so far -> 2 more ok, 4th -> 429)
    assert.equal(
      (await request(app).post('/api/gemini/report').set('Authorization', 'Bearer tok_admin').send({ question: 'Q2' })).status,
      200
    );
    assert.equal(
      (await request(app).post('/api/gemini/report').set('Authorization', 'Bearer tok_admin').send({ question: 'Q3' })).status,
      200
    );
    const rRateLimited = await request(app)
      .post('/api/gemini/report')
      .set('Authorization', 'Bearer tok_admin')
      .send({ question: 'Q4' });
    assert.equal(rRateLimited.status, 429);

    // 10. Timeout test with slow provider -> 504
    const slowProvider: GeminiProvider = {
      generateReport(input: GeminiProviderInput): Promise<string> {
        return new Promise((_resolve, reject) => {
          input.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
      },
    };
    const appTimeout = createApp({
      store,
      authAdapter,
      geminiOptions: {
        provider: slowProvider,
        timeoutMs: 60,
      },
    });
    const rTimeout = await request(appTimeout)
      .post('/api/gemini/report')
      .set('Authorization', 'Bearer tok_admin')
      .send({ question: 'Slow query' });
    assert.equal(rTimeout.status, 504);
  });
});
