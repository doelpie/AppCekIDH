import express from 'express';
import {
  canAccessMenuStrict,
  canPerformAction,
  type RbacAction,
} from '../src/utils/rbac';
import type { DatasetKind } from '../src/utils/datasetVersioning';
import { requireActiveMembership, requireRbacAction } from './authMiddleware';
import {
  StoreError,
  type AppServerStore,
  type FollowUpRecordStatus,
  type ServerAuthAdapter,
} from './store';

const VALID_DATASETS: DatasetKind[] = ['orders', 'retur', 'closing'];

function parseDatasetParam(raw: string): DatasetKind | null {
  return VALID_DATASETS.includes(raw as DatasetKind) ? (raw as DatasetKind) : null;
}

function viewActionForDataset(dataset: DatasetKind): RbacAction {
  if (dataset === 'orders') return 'view_transaksi';
  if (dataset === 'retur') return 'view_retur';
  return 'view_closing';
}

function importActionForDataset(dataset: DatasetKind, source?: string): RbacAction {
  if (dataset === 'orders' && source === 'closing_pull') return 'pull_closing_to_orders';
  if (dataset === 'orders') return 'import_orders';
  if (dataset === 'retur') return 'import_retur';
  return 'append_closing';
}

function clearActionForDataset(dataset: DatasetKind): RbacAction {
  if (dataset === 'orders') return 'clear_orders';
  if (dataset === 'retur') return 'clear_retur';
  return 'clear_closing';
}

export function createDataRouter(deps: {
  store: AppServerStore;
  authAdapter: ServerAuthAdapter;
}): express.Router {
  const router = express.Router();
  const { store, authAdapter } = deps;
  const authGuard = requireActiveMembership(store, authAdapter);

  /**
   * GET /api/data/bootstrap
   * Returns ONLY datasets, master records, and follow-ups authorized by the caller's live RBAC membership.
   */
  router.get('/data/bootstrap', authGuard, async (req, res) => {
    const principal = req.principal!;
    try {
      const canMaster =
        canAccessMenuStrict(principal, 'master') ||
        canAccessMenuStrict(principal, 'transaksi') ||
        canAccessMenuStrict(principal, 'retur') ||
        canAccessMenuStrict(principal, 'closing');

      const master = canMaster ? await store.getMasterData() : null;
      const orders = canPerformAction(principal, 'view_transaksi')
        ? await store.getPublishedDataset('orders')
        : null;
      const retur = canPerformAction(principal, 'view_retur')
        ? await store.getPublishedDataset('retur')
        : null;
      const closing = canPerformAction(principal, 'view_closing')
        ? await store.getPublishedDataset('closing')
        : null;
      const followUps = canPerformAction(principal, 'view_followup')
        ? await store.listFollowUps()
        : null;

      return res.json({
        master,
        orders,
        retur,
        closing,
        followUps,
      });
    } catch (err) {
      if (err instanceof StoreError) {
        return res.status(err.statusCode).json({ error: err.message, code: err.code });
      }
      return res.status(500).json({ error: 'Gagal memuat data aplikasi dari server.' });
    }
  });

  /**
   * GET /api/data/:dataset/published
   * Reads ONLY committed version with verified complete chunks.
   */
  router.get('/data/:dataset/published', authGuard, async (req, res) => {
    const dataset = parseDatasetParam(String(req.params.dataset || ''));
    if (!dataset) {
      return res.status(400).json({ error: 'Dataset tidak dikenali.' });
    }
    if (!canPerformAction(req.principal!, viewActionForDataset(dataset))) {
      return res.status(403).json({ error: 'Akses ke dataset ini ditolak.', code: 'forbidden' });
    }

    try {
      const published = await store.getPublishedDataset(dataset);
      return res.json(published);
    } catch (err) {
      if (err instanceof StoreError) {
        return res.status(err.statusCode).json({ error: err.message, code: err.code });
      }
      return res.status(500).json({ error: 'Gagal memuat dataset terpublikasi.' });
    }
  });

  /**
   * POST /api/data/:dataset/stage/init
   * Initializes immutable staging manifest without touching the active published dataset.
   */
  router.post('/data/:dataset/stage/init', authGuard, async (req, res) => {
    const dataset = parseDatasetParam(String(req.params.dataset || ''));
    if (!dataset) {
      return res.status(400).json({ error: 'Dataset tidak dikenali.' });
    }
    const source = typeof req.body?.source === 'string' ? req.body.source : undefined;
    const requiredAction = importActionForDataset(dataset, source);
    if (!canPerformAction(req.principal!, requiredAction)) {
      return res.status(403).json({
        error: 'Anda tidak memiliki izin untuk mengunggah atau menarik data ke modul ini.',
        code: 'forbidden',
      });
    }

    const uploadId = String(req.body?.uploadId || '').trim();
    const baseRevision = Number(req.body?.baseRevision);
    const rowCount = Number(req.body?.rowCount);
    const expectedChunkCount = Number(req.body?.expectedChunkCount);
    const checksum = String(req.body?.checksum || '').trim();
    const fileName = String(req.body?.fileName || '').trim();
    const contentHash = String(req.body?.contentHash || '').trim();
    const clientClearEpoch =
      req.body?.clientClearEpoch !== undefined ? Number(req.body.clientClearEpoch) : undefined;

    if (
      !uploadId ||
      uploadId.length > 120 ||
      /[/\\]/.test(uploadId) ||
      !Number.isInteger(baseRevision) ||
      baseRevision < 0 ||
      !Number.isInteger(rowCount) ||
      rowCount < 0 ||
      !Number.isInteger(expectedChunkCount) ||
      expectedChunkCount < 0
    ) {
      return res.status(400).json({ error: 'Parameter inisialisasi staging tidak valid.' });
    }

    try {
      const result = await store.initStageUpload({
        dataset,
        uploadId,
        baseRevision,
        clientClearEpoch,
        rowCount,
        expectedChunkCount,
        checksum,
        fileName,
        contentHash,
        createdByUid: req.principal!.uid,
        nowIso: new Date().toISOString(),
        meta:
          req.body?.meta && typeof req.body.meta === 'object'
            ? (req.body.meta as Record<string, unknown>)
            : undefined,
      });
      return res.status(201).json(result);
    } catch (err) {
      if (err instanceof StoreError) {
        return res.status(err.statusCode).json({ error: err.message, code: err.code });
      }
      return res.status(500).json({ error: 'Gagal memulai sesi staging unggahan.' });
    }
  });

  /**
   * POST /api/data/:dataset/stage/:uploadId/chunk/:chunkIndex
   */
  router.post('/data/:dataset/stage/:uploadId/chunk/:chunkIndex', authGuard, async (req, res) => {
    const dataset = parseDatasetParam(String(req.params.dataset || ''));
    if (!dataset) {
      return res.status(400).json({ error: 'Dataset tidak dikenali.' });
    }
    const source = typeof req.body?.source === 'string' ? req.body.source : undefined;
    if (!canPerformAction(req.principal!, importActionForDataset(dataset, source))) {
      return res.status(403).json({ error: 'Akses unggah ditolak.', code: 'forbidden' });
    }

    const uploadId = String(req.params.uploadId || '').trim();
    const chunkIndex = Number(req.params.chunkIndex);
    const checksum = String(req.body?.checksum || '').trim();
    const items = req.body?.items;

    if (!uploadId || !Number.isInteger(chunkIndex) || chunkIndex < 0 || !Array.isArray(items)) {
      return res.status(400).json({ error: 'Payload chunk tidak valid.' });
    }

    try {
      await store.writeStageChunk({
        dataset,
        uploadId,
        chunkIndex,
        checksum,
        items,
        actorUid: req.principal!.uid,
        nowIso: new Date().toISOString(),
      });
      return res.json({ ok: true, chunkIndex });
    } catch (err) {
      if (err instanceof StoreError) {
        return res.status(err.statusCode).json({ error: err.message, code: err.code });
      }
      return res.status(500).json({ error: 'Gagal menyimpan chunk staging.' });
    }
  });

  /**
   * POST /api/data/:dataset/stage/:uploadId/commit
   */
  router.post('/data/:dataset/stage/:uploadId/commit', authGuard, async (req, res) => {
    const dataset = parseDatasetParam(String(req.params.dataset || ''));
    if (!dataset) {
      return res.status(400).json({ error: 'Dataset tidak dikenali.' });
    }
    const source = typeof req.body?.source === 'string' ? req.body.source : undefined;
    if (!canPerformAction(req.principal!, importActionForDataset(dataset, source))) {
      return res.status(403).json({ error: 'Akses publikasi ditolak.', code: 'forbidden' });
    }

    const uploadId = String(req.params.uploadId || '').trim();
    try {
      const committed = await store.commitStageUpload({
        dataset,
        uploadId,
        actorUid: req.principal!.uid,
        nowIso: new Date().toISOString(),
      });
      return res.json(committed);
    } catch (err) {
      if (err instanceof StoreError) {
        return res.status(err.statusCode).json({ error: err.message, code: err.code });
      }
      return res.status(500).json({ error: 'Gagal memublikasikan dataset.' });
    }
  });

  /**
   * POST /api/data/:dataset/stage/:uploadId/abort
   */
  router.post('/data/:dataset/stage/:uploadId/abort', authGuard, async (req, res) => {
    const dataset = parseDatasetParam(String(req.params.dataset || ''));
    if (!dataset) {
      return res.status(400).json({ error: 'Dataset tidak dikenali.' });
    }
    const uploadId = String(req.params.uploadId || '').trim();
    try {
      await store.abortStageUpload({
        dataset,
        uploadId,
        actorUid: req.principal!.uid,
        nowIso: new Date().toISOString(),
      });
      return res.json({ aborted: true });
    } catch {
      return res.status(500).json({ error: 'Gagal membatalkan sesi staging.' });
    }
  });

  /**
   * POST /api/data/:dataset/clear
   * Explicit elevated Clear action (Admin / Super Admin only), checking baseRevision & incrementing clearEpoch.
   */
  router.post('/data/:dataset/clear', authGuard, async (req, res) => {
    const dataset = parseDatasetParam(String(req.params.dataset || ''));
    if (!dataset) {
      return res.status(400).json({ error: 'Dataset tidak dikenali.' });
    }
    if (!canPerformAction(req.principal!, clearActionForDataset(dataset))) {
      return res.status(403).json({
        error: 'Hanya Admin atau Super Admin yang diizinkan menghapus dataset aktif.',
        code: 'forbidden',
      });
    }

    const baseRevision = Number(req.body?.baseRevision);
    if (!Number.isInteger(baseRevision) || baseRevision < 0) {
      return res.status(400).json({ error: 'baseRevision wajib disertakan untuk mencegah penghapusan data terbaru.' });
    }

    try {
      const pointer = await store.clearDatasetAtomic({
        dataset,
        baseRevision,
        reason: typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 200) : undefined,
        actorUid: req.principal!.uid,
        nowIso: new Date().toISOString(),
      });
      return res.json({ pointer });
    } catch (err) {
      if (err instanceof StoreError) {
        return res.status(err.statusCode).json({ error: err.message, code: err.code });
      }
      return res.status(500).json({ error: 'Gagal membersihkan dataset.' });
    }
  });

  /**
   * PUT /api/data/master
   * Replaces Master PCP, Master Depo, and Master Principal Catalog (including deletions!) with zero silent caps.
   */
  router.put(
    '/data/master',
    authGuard,
    requireRbacAction('edit_master'),
    async (req, res) => {
      const dpsList = req.body?.dpsList;
      const depoList = req.body?.depoList;
      const principalCatalog = req.body?.principalCatalog;

      if (!Array.isArray(dpsList) || !Array.isArray(depoList) || !Array.isArray(principalCatalog)) {
        return res.status(400).json({ error: 'Format payload data master tidak valid.' });
      }

      try {
        const master = await store.replaceMasterDataAtomic({
          dpsList,
          depoList,
          principalCatalog,
          actorUid: req.principal!.uid,
          nowIso: new Date().toISOString(),
        });
        return res.json({ master });
      } catch (err) {
        if (err instanceof StoreError) {
          return res.status(err.statusCode).json({ error: err.message, code: err.code });
        }
        return res.status(500).json({ error: 'Gagal menyimpan data master.' });
      }
    }
  );

  /**
   * Follow-Up confirmation endpoints (no 1,500 cap, explicit confirmation, preserves notes & confirmed status).
   */
  router.get(
    '/data/followups',
    authGuard,
    requireRbacAction('view_followup'),
    async (_req, res) => {
      try {
        const followUps = await store.listFollowUps();
        return res.json({ followUps });
      } catch {
        return res.status(500).json({ error: 'Gagal memuat riwayat follow-up.' });
      }
    }
  );

  router.post(
    '/data/followups/confirm',
    authGuard,
    requireRbacAction('confirm_followup'),
    async (req, res) => {
      const records = req.body?.records;
      const preserveConfirmedAndNotes = req.body?.preserveConfirmedAndNotes !== false;
      if (!Array.isArray(records) || records.length === 0) {
        return res.status(400).json({ error: 'Daftar baris follow-up tidak boleh kosong.' });
      }

      const validStatuses: FollowUpRecordStatus[] = ['pending', 'wa_sent', 'confirmed', 'canceled'];
      for (const rec of records) {
        if (
          !rec ||
          typeof rec.docId !== 'string' ||
          !rec.docId ||
          /[/\\]/.test(rec.docId) ||
          !validStatuses.includes(rec.status)
        ) {
          return res.status(400).json({ error: 'Terdapat catatan follow-up yang tidak valid.' });
        }
        const targetMenu = rec.targetType === 'retur' ? 'retur' : 'transaksi';
        if (!canPerformAction(req.principal!, 'confirm_followup', { targetMenu })) {
          return res.status(403).json({
            error: 'Anda tidak memiliki izin konfirmasi follow-up untuk modul ini.',
            code: 'forbidden',
          });
        }
      }

      try {
        const saved = await store.upsertFollowUpsAtomic({
          records,
          preserveConfirmedAndNotes,
          actorUid: req.principal!.uid,
          nowIso: new Date().toISOString(),
        });
        return res.json({ followUps: saved });
      } catch (err) {
        if (err instanceof StoreError) {
          return res.status(err.statusCode).json({ error: err.message, code: err.code });
        }
        return res.status(500).json({ error: 'Gagal menyimpan konfirmasi follow-up.' });
      }
    }
  );

  router.patch(
    '/data/followups/:docId',
    authGuard,
    requireRbacAction('confirm_followup'),
    async (req, res) => {
      const docId = String(req.params.docId || '').trim();
      const status = req.body?.status as FollowUpRecordStatus | undefined;
      const notes = typeof req.body?.notes === 'string' ? req.body.notes.slice(0, 1000) : undefined;
      const validStatuses: FollowUpRecordStatus[] = ['pending', 'wa_sent', 'confirmed', 'canceled'];
      if (status !== undefined && !validStatuses.includes(status)) {
        return res.status(400).json({ error: 'Status follow-up tidak valid.' });
      }

      try {
        const updated = await store.updateFollowUpStatus({
          docId,
          status,
          notes,
          actorUid: req.principal!.uid,
          nowIso: new Date().toISOString(),
        });
        return res.json({ followUp: updated });
      } catch (err) {
        if (err instanceof StoreError) {
          return res.status(err.statusCode).json({ error: err.message, code: err.code });
        }
        return res.status(500).json({ error: 'Gagal memperbarui status follow-up.' });
      }
    }
  );

  router.delete(
    '/data/followups/:docId',
    authGuard,
    requireRbacAction('confirm_followup'),
    async (req, res) => {
      const docId = String(req.params.docId || '').trim();
      try {
        await store.deleteFollowUp(docId, req.principal!.uid, new Date().toISOString());
        return res.json({ deleted: true });
      } catch (err) {
        if (err instanceof StoreError) {
          return res.status(err.statusCode).json({ error: err.message, code: err.code });
        }
        return res.status(500).json({ error: 'Gagal menghapus catatan follow-up.' });
      }
    }
  );

  return router;
}
