import React, {
  Suspense,
  lazy,
  startTransition,
  useState,
  useMemo,
  useEffect,
  useCallback,
  useRef
} from 'react';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import {
  ProcessedOrderRow,
  ProcessedReturRow,
  FilterState,
  AdminResolutionMode,
  OrderGroupingMode,
  MasterPcpEntry,
  MasterDepoEntry,
  MasterPrincipalCatalogEntry,
  ClosingDataset,
  AppUserRecord,
  AppUserSession,
  MainTabKey,
  DatasetSyncState,
  CsvImportValidationSummary
} from './types';
import {
  DEFAULT_MASTER_DPS,
  DEFAULT_MASTER_DEPO,
  DEFAULT_MASTER_PRINCIPAL_CATALOG
} from './data/masterPcpData';
import {
  parseCsvFileWithSummary,
  parseReturCsvFileWithSummary,
  ParseProgress
} from './utils/csvParser';
import {
  parseClosingCsvFile,
  reapplyPrincipalLookupToClosingDataset
} from './utils/closingParser';
import { reapplyLookupToOrders, reapplyLookupToRetur } from './utils/lookup';
import { buildLargeOrdersCsvBlob } from './utils/whatsappFormatter';
import { getTodayWitaIso, isDateWithinRange, sortOrderRowsByDate } from './utils/dateUtils';
import {
  countCompletedFollowUps,
  getOrderFollowUpDocId,
  getReturFollowUpDocId,
  isCompletedFollowUpStatus,
  matchesFollowUpFilter
} from './utils/followUpUtils';
import {
  computeChunkManifestChecksum,
  computeContentHash,
  generateUploadId,
  packItemsIntoByteBoundedChunks
} from './utils/datasetVersioning';
import {
  saveOrdersToIDB,
  loadOrdersFromIDB,
  clearOrdersFromIDB,
  saveReturToIDB,
  loadReturFromIDB,
  clearReturFromIDB,
  saveClosingToIDB,
  loadClosingFromIDB,
  clearClosingFromIDB,
  clearAllUserCachesInIDB,
  preserveLegacyBusinessDataToRecovery,
  enqueuePendingUploadJob,
  listPendingUploadJobs,
  removePendingUploadJob
} from './utils/idbStorage';
import {
  canAccessMenu,
  canClearDataset,
  canEditMasterData,
  canManageUsers,
  canUploadData,
  canUserPerformAction,
  getFirstAllowedMainTab,
  purgeLegacyAuthStorage
} from './utils/authUtils';
import { auth } from './firebase';
import {
  FollowUpRecord,
  FollowUpStatus,
  CreateUserPayload,
  UpdateUserPayload,
  ApiErrorDetail,
  verifyServerSession,
  fetchAuthorizedBootstrap,
  fetchPublishedDatasetFromServer,
  publishVersionedDatasetToServer,
  clearDatasetOnServer,
  syncMasterDataToServer,
  confirmFollowUpsOnServer,
  updateFollowUpOnServer,
  deleteFollowUpOnServer,
  fetchUsersFromServer,
  createUserOnServer,
  updateUserOnServer,
  deleteUserOnServer,
  publishedClosingToDataset
} from './services/firestoreService';
import { ClosingToOrdersSummary } from './utils/closingToOrders';

import { Navbar } from './components/Navbar';
import { Sidebar } from './components/Sidebar';
import { LoadingOverlay } from './components/LoadingOverlay';
import type { MasterModalTab } from './components/MasterPcpModal';
import type { BackgroundSyncStatus } from './components/ClosingIdhView';

const FileUpload = lazy(() =>
  import('./components/FileUpload').then((m) => ({ default: m.FileUpload }))
);
const StatsCards = lazy(() =>
  import('./components/StatsCards').then((m) => ({ default: m.StatsCards }))
);
const FilterBar = lazy(() =>
  import('./components/FilterBar').then((m) => ({ default: m.FilterBar }))
);
const DataTable = lazy(() =>
  import('./components/DataTable').then((m) => ({ default: m.DataTable }))
);
const MasterPcpModal = lazy(() =>
  import('./components/MasterPcpModal').then((m) => ({ default: m.MasterPcpModal }))
);
const WhatsAppPreviewModal = lazy(() =>
  import('./components/WhatsAppPreviewModal').then((m) => ({ default: m.WhatsAppPreviewModal }))
);
const FollowUpModal = lazy(() =>
  import('./components/FollowUpModal').then((m) => ({ default: m.FollowUpModal }))
);
const ReturTukarView = lazy(() =>
  import('./components/ReturTukarView').then((m) => ({ default: m.ReturTukarView }))
);
const ClosingIdhView = lazy(() =>
  import('./components/ClosingIdhView').then((m) => ({ default: m.ClosingIdhView }))
);
const LoginView = lazy(() =>
  import('./components/LoginView').then((m) => ({ default: m.LoginView }))
);
const UsersManagementView = lazy(() =>
  import('./components/UsersManagementView').then((m) => ({ default: m.UsersManagementView }))
);
const PullFromClosingModal = lazy(() =>
  import('./components/PullFromClosingModal').then((m) => ({ default: m.PullFromClosingModal }))
);
const DashboardView = lazy(() =>
  import('./components/DashboardView').then((m) => ({ default: m.DashboardView }))
);
const GeminiAssistantDrawer = lazy(() =>
  import('./components/GeminiAssistantDrawer').then((m) => ({ default: m.GeminiAssistantDrawer }))
);
import {
  CheckCircle2,
  AlertCircle,
  X,
  Info,
  Flame,
  UploadCloud,
  Table2,
  Trash2,
  AlertTriangle,
  ShieldAlert,
  Play,
  Facebook,
  Twitter,
  Instagram,
  Youtube
} from 'lucide-react';

const EMPTY_CLOSING_DATASET: ClosingDataset = {
  headers: [],
  compactLines: [],
  batches: [],
  revision: 0
};

const SYNC_STATUS_LABELS: Record<DatasetSyncState, string> = {
  synced: 'Tersinkron penuh',
  saved_local_only: 'Tersimpan lokal (belum tersinkron ke server)',
  pending_sync: 'Menunggu sinkronisasi server',
  conflict: 'Konflik revisi — perlu muat ulang dari server',
  failed: 'Sinkronisasi gagal'
};

type PendingPublishDraft =
  | {
      kind: 'orders';
      fileName: string;
      rows: ProcessedOrderRow[];
      summary: CsvImportValidationSummary;
      groupingMode: OrderGroupingMode;
    }
  | {
      kind: 'retur';
      fileName: string;
      rows: ProcessedReturRow[];
      summary: CsvImportValidationSummary;
    };

export function App() {
  // === AUTHENTICATION & SESSION LIFECYCLE ===
  const [authReady, setAuthReady] = useState<boolean>(false);
  const [currentUser, setCurrentUser] = useState<AppUserSession | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [isServerConnected, setIsServerConnected] = useState<boolean>(true);
  const [appUsers, setAppUsers] = useState<AppUserRecord[]>([]);

  // Monotonic session epoch & AbortController to discard any late async responses across logout/login
  const sessionEpochRef = useRef<number>(0);
  const activeUidRef = useRef<string | null>(null);
  const bootstrapAbortRef = useRef<AbortController | null>(null);
  const isAuthFlowBusyRef = useRef<boolean>(false);

  // === NAVIGATION & UI OVERLAYS ===
  const [activeTab, setActiveTab] = useState<MainTabKey>('dashboard');
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [isInitialBootLoading, setIsInitialBootLoading] = useState<boolean>(false);
  const [initialBootStage, setInitialBootStage] = useState<string>(
    'Memverifikasi sesi & memuat data terotorisasi...'
  );
  const [isPageSwitching, setIsPageSwitching] = useState<boolean>(false);
  const [switchingPageLabel, setSwitchingPageLabel] = useState<string>('');
  const pageSwitchTimerRef = useRef<number | null>(null);

  // === MASTER DATA ===
  const [dpsMaster, setDpsMaster] = useState<MasterPcpEntry[]>(DEFAULT_MASTER_DPS);
  const [depoMaster, setDepoMaster] = useState<MasterDepoEntry[]>(DEFAULT_MASTER_DEPO);
  const [principalCatalog, setPrincipalCatalog] = useState<MasterPrincipalCatalogEntry[]>(
    DEFAULT_MASTER_PRINCIPAL_CATALOG
  );
  const [adminMode, setAdminMode] = useState<AdminResolutionMode>('auto');
  const [groupingMode, setGroupingMode] = useState<OrderGroupingMode>('compact_po');

  // === BUSINESS DATASETS + VERSIONING / SYNC STATES ===
  const [orders, setOrders] = useState<ProcessedOrderRow[]>([]);
  const [activeFileName, setActiveFileName] = useState<string>('');
  const [ordersRevision, setOrdersRevision] = useState<number>(0);
  const [ordersClearEpoch, setOrdersClearEpoch] = useState<number>(0);
  const [ordersSyncState, setOrdersSyncState] = useState<DatasetSyncState>('synced');

  const [returRows, setReturRows] = useState<ProcessedReturRow[]>([]);
  const [activeReturFileName, setActiveReturFileName] = useState<string>('');
  const [returRevision, setReturRevision] = useState<number>(0);
  const [returClearEpoch, setReturClearEpoch] = useState<number>(0);
  const [returSyncState, setReturSyncState] = useState<DatasetSyncState>('synced');

  const [closingDataset, setClosingDataset] = useState<ClosingDataset>(EMPTY_CLOSING_DATASET);
  const [closingRevision, setClosingRevision] = useState<number>(0);
  const [closingClearEpoch, setClosingClearEpoch] = useState<number>(0);
  const [closingSyncState, setClosingSyncState] = useState<DatasetSyncState>('synced');

  const [followUpRecords, setFollowUpRecords] = useState<FollowUpRecord[]>([]);

  // === ISOLATED SAMPLE MODE (In-memory preview ONLY, never persisted!) ===
  const [isSamplePreview, setIsSamplePreview] = useState<boolean>(false);
  const [sampleOrders, setSampleOrders] = useState<ProcessedOrderRow[]>([]);

  // === PROGRESS & ACTION STATES ===
  const [isLoading, setIsLoading] = useState(false);
  const [parseProgress, setParseProgress] = useState<ParseProgress | null>(null);
  const [isReturLoading, setIsReturLoading] = useState(false);
  const [returProgress, setReturProgress] = useState<ParseProgress | null>(null);
  const [isClosingLoading, setIsClosingLoading] = useState(false);
  const [isClosingClearing, setIsClosingClearing] = useState(false);
  const [isClosingRefreshing, setIsClosingRefreshing] = useState(false);
  const [closingProgress, setClosingProgress] = useState<ParseProgress | null>(null);
  const [closingBgSync, setClosingBgSync] = useState<BackgroundSyncStatus | null>(null);

  // === NON-DESTRUCTIVE PRE-PUBLISH & ELEVATED CLEAR MODALS ===
  const ordersFileInputRef = useRef<HTMLInputElement>(null);
  const [pendingDraft, setPendingDraft] = useState<PendingPublishDraft | null>(null);
  const [isPublishingDraft, setIsPublishingDraft] = useState(false);
  const [publishProgress, setPublishProgress] = useState<{ percent: number; message: string } | null>(null);
  const [showClearOrdersConfirm, setShowClearOrdersConfirm] = useState(false);
  const [isClearingOrders, setIsClearingOrders] = useState(false);

  // === NOTIFICATIONS & BANNERS ===
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [recoveryNotice, setRecoveryNotice] = useState<string | null>(null);

  // === FILTERS & MODALS ===
  const [filter, setFilter] = useState<FilterState>({
    statusFilter: 'blank_only',
    followUpFilter: 'all',
    principal: '',
    titikKirim: '',
    admint: '',
    searchQuery: '',
    dateFilter: '',
    startDate: '',
    endDate: '',
    sortOrder: 'asc'
  });
  const [selectedRowIds, setSelectedRowIds] = useState<Set<string>>(new Set());
  const [isMasterModalOpen, setIsMasterModalOpen] = useState(false);
  const [masterInitialTab, setMasterInitialTab] = useState<MasterModalTab>('dps');
  const [isFollowUpModalOpen, setIsFollowUpModalOpen] = useState(false);
  const [isPullClosingModalOpen, setIsPullClosingModalOpen] = useState(false);
  const [isGeminiDrawerOpen, setIsGeminiDrawerOpen] = useState(false);
  const [geminiInitialPrompt, setGeminiInitialPrompt] = useState<string>('');
  const [previewModalState, setPreviewModalState] = useState<{
    isOpen: boolean;
    rows: ProcessedOrderRow[];
    mode: 'single' | 'batch';
  }>({
    isOpen: false,
    rows: [],
    mode: 'single'
  });

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage((prev) => (prev === msg ? null : prev));
    }, 3800);
  }, []);

  // === CLEAN FULL STATE & CACHE WIPE ON LOGOUT / USER CHANGE / REVOCATION ===
  const resetAllBusinessState = useCallback(() => {
    setOrders([]);
    setActiveFileName('');
    setOrdersRevision(0);
    setOrdersClearEpoch(0);
    setOrdersSyncState('synced');

    setReturRows([]);
    setActiveReturFileName('');
    setReturRevision(0);
    setReturClearEpoch(0);
    setReturSyncState('synced');

    setClosingDataset(EMPTY_CLOSING_DATASET);
    setClosingRevision(0);
    setClosingClearEpoch(0);
    setClosingSyncState('synced');
    setClosingBgSync(null);

    setFollowUpRecords([]);
    setAppUsers([]);
    setDpsMaster(DEFAULT_MASTER_DPS);
    setDepoMaster(DEFAULT_MASTER_DEPO);
    setPrincipalCatalog(DEFAULT_MASTER_PRINCIPAL_CATALOG);

    setIsSamplePreview(false);
    setSampleOrders([]);
    setPendingDraft(null);
    setSelectedRowIds(new Set());
    setIsMasterModalOpen(false);
    setIsFollowUpModalOpen(false);
    setIsPullClosingModalOpen(false);
    setIsGeminiDrawerOpen(false);
    setPreviewModalState({ isOpen: false, rows: [], mode: 'single' });
    setShowClearOrdersConfirm(false);
    setErrorBanner(null);
  }, []);

  const handleLogout = useCallback(
    async (notice?: string) => {
      sessionEpochRef.current += 1;
      if (bootstrapAbortRef.current) {
        bootstrapAbortRef.current.abort();
        bootstrapAbortRef.current = null;
      }
      const prevUid = activeUidRef.current;
      activeUidRef.current = null;

      resetAllBusinessState();
      setCurrentUser(null);
      if (notice) setAuthNotice(notice);
      purgeLegacyAuthStorage();

      if (prevUid) {
        try {
          await clearAllUserCachesInIDB(prevUid);
        } catch {
          // Best-effort cache wipe
        }
      }

      try {
        await signOut(auth);
      } catch {
        // Ignore sign-out errors if already signed out
      }
    },
    [resetAllBusinessState]
  );

  // === AUTHORIZED BOOTSTRAP & PENDING QUEUE FLUSH ===
  const flushPendingUploads = useCallback(
    async (
      uid: string,
      epoch: number,
      serverState: {
        orders: { revision: number; clearEpoch: number };
        retur: { revision: number; clearEpoch: number };
        closing: { revision: number; clearEpoch: number };
      }
    ) => {
      try {
        const jobs = await listPendingUploadJobs(uid);
        if (jobs.length === 0 || epoch !== sessionEpochRef.current) return;

        for (const job of jobs) {
          if (epoch !== sessionEpochRef.current) return;
          const activeServer = serverState[job.dataset];
          // CRITICAL: Never resurrect data cleared after this job was queued!
          if (job.clearEpoch < activeServer.clearEpoch) {
            await removePendingUploadJob(uid, job.jobId);
            continue;
          }

          try {
            const flatItems: unknown[] = [];
            for (const c of job.chunks) {
              for (const it of c.items) flatItems.push(it);
            }
            const res = await publishVersionedDatasetToServer({
              dataset: job.dataset,
              items: flatItems,
              fileName: job.fileName,
              baseRevision: activeServer.revision,
              clientClearEpoch: job.clearEpoch,
              uploadId: job.uploadId,
              contentHash: job.contentHash,
              meta: job.meta
            });
            if (epoch !== sessionEpochRef.current) return;
            await removePendingUploadJob(uid, job.jobId);
            activeServer.revision = res.pointer.revision;
            activeServer.clearEpoch = res.pointer.clearEpoch;
            if (job.dataset === 'orders') {
              const syncedOrders = flatItems as ProcessedOrderRow[];
              setOrders(syncedOrders);
              setActiveFileName(job.fileName);
              setOrdersRevision(res.pointer.revision);
              setOrdersClearEpoch(res.pointer.clearEpoch);
              setOrdersSyncState('synced');
              await saveOrdersToIDB(
                uid,
                syncedOrders,
                job.fileName,
                res.pointer.revision,
                res.pointer.clearEpoch
              ).catch(() => {});
            } else if (job.dataset === 'retur') {
              const syncedRetur = flatItems as ProcessedReturRow[];
              setReturRows(syncedRetur);
              setActiveReturFileName(job.fileName);
              setReturRevision(res.pointer.revision);
              setReturClearEpoch(res.pointer.clearEpoch);
              setReturSyncState('synced');
              await saveReturToIDB(
                uid,
                syncedRetur,
                job.fileName,
                res.pointer.revision,
                res.pointer.clearEpoch
              ).catch(() => {});
            }
            showToast(`Antrean sinkronisasi ${job.dataset.toUpperCase()} (${job.fileName}) berhasil dikirim ke server.`);
          } catch (err) {
            const apiErr = err as ApiErrorDetail;
            if (apiErr.status === 409) {
              if (job.dataset === 'orders') setOrdersSyncState('conflict');
              if (job.dataset === 'retur') setReturSyncState('conflict');
              if (job.dataset === 'closing') setClosingSyncState('conflict');
            } else if (
              apiErr.status === 403 ||
              apiErr.status === 413 ||
              /Missing or insufficient permissions|permission-denied/i.test(apiErr.message || '')
            ) {
              // Drop poison jobs that cannot succeed due to permission/payload errors
              await removePendingUploadJob(uid, job.jobId).catch(() => {});
            }
          }
        }
      } catch {
        // Non-fatal pending queue flush failure
      }
    },
    [showToast]
  );

  const loadAuthorizedSessionData = useCallback(
    async (session: AppUserSession) => {
      const epoch = ++sessionEpochRef.current;
      activeUidRef.current = session.uid;

      if (bootstrapAbortRef.current) {
        bootstrapAbortRef.current.abort();
      }
      const controller = new AbortController();
      bootstrapAbortRef.current = controller;

      setIsInitialBootLoading(true);
      setInitialBootStage('Memeriksa cache lokal terisolasi...');
      setErrorBanner(null);

      // Ensure active tab is authorized for this user
      setActiveTab((prev) =>
        canAccessMenu(session, prev) ? prev : (getFirstAllowedMainTab(session) || 'dashboard')
      );

      // 1. Load UID-scoped local cache in parallel ONLY for authorized menus (fast local paint!)
      const canSeeOrders = canAccessMenu(session, 'transaksi');
      const canSeeRetur = canAccessMenu(session, 'retur');
      const canSeeClosing = canAccessMenu(session, 'closing');

      let localOrdersHint: { revision: number; clearEpoch: number; rowCount: number } | undefined;
      let localReturHint: { revision: number; clearEpoch: number; rowCount: number } | undefined;
      let localClosingHint: { revision: number; clearEpoch: number; rowCount: number } | undefined;

      // Run legacy recovery non-blockingly in parallel with local IDB hydration
      const [recoveryRes, ordersCacheRes, returCacheRes, closingCacheRes] = await Promise.allSettled([
        preserveLegacyBusinessDataToRecovery(),
        canSeeOrders ? loadOrdersFromIDB(session.uid) : Promise.resolve(null),
        canSeeRetur ? loadReturFromIDB(session.uid) : Promise.resolve(null),
        canSeeClosing ? loadClosingFromIDB(session.uid) : Promise.resolve(null)
      ]);

      if (epoch !== sessionEpochRef.current) return;

      if (
        recoveryRes.status === 'fulfilled' &&
        recoveryRes.value.archivedKeys.length > 0
      ) {
        setRecoveryNotice(
          `Data lokal versi lama (${recoveryRes.value.archivedKeys.join(', ')}) telah diamankan ke penyimpanan pemulihan (legacy_recovery) untuk rekonsiliasi pemilik.`
        );
      }

      if (ordersCacheRes.status === 'fulfilled' && ordersCacheRes.value) {
        const cached = ordersCacheRes.value;
        setOrders(cached.orders);
        setActiveFileName(cached.fileName);
        setOrdersRevision(cached.revision);
        setOrdersClearEpoch(cached.clearEpoch);
        localOrdersHint = {
          revision: cached.revision,
          clearEpoch: cached.clearEpoch,
          rowCount: cached.orders.length
        };
      }

      if (returCacheRes.status === 'fulfilled' && returCacheRes.value) {
        const cached = returCacheRes.value;
        setReturRows(cached.returRows);
        setActiveReturFileName(cached.fileName);
        setReturRevision(cached.revision);
        setReturClearEpoch(cached.clearEpoch);
        localReturHint = {
          revision: cached.revision,
          clearEpoch: cached.clearEpoch,
          rowCount: cached.returRows.length
        };
      }

      if (closingCacheRes.status === 'fulfilled' && closingCacheRes.value) {
        const cached = closingCacheRes.value;
        startTransition(() => {
          setClosingDataset(cached.dataset);
          setClosingRevision(cached.revision);
          setClosingClearEpoch(cached.clearEpoch);
        });
        localClosingHint = {
          revision: cached.revision,
          clearEpoch: cached.clearEpoch,
          rowCount: cached.dataset.compactLines.length
        };
      }

      // Immediately release fullscreen overlay so Dashboard/LCP paints right away!
      setIsInitialBootLoading(false);

      // 2. Phase 1 Server Sync (fast: Master + Orders + Retur + FollowUps; skips unchanged caches!)
      setInitialBootStage('Menyinkronkan data terotorisasi dari server...');
      const serverTrack = {
        orders: {
          revision: localOrdersHint?.revision ?? 0,
          clearEpoch: localOrdersHint?.clearEpoch ?? 0
        },
        retur: {
          revision: localReturHint?.revision ?? 0,
          clearEpoch: localReturHint?.clearEpoch ?? 0
        },
        closing: {
          revision: localClosingHint?.revision ?? 0,
          clearEpoch: localClosingHint?.clearEpoch ?? 0
        }
      };

      try {
        const boot = await fetchAuthorizedBootstrap(controller.signal, {
          includeClosing: false,
          knownLocalVersions: {
            orders: localOrdersHint,
            retur: localReturHint
          }
        });
        if (epoch !== sessionEpochRef.current) return;
        setIsServerConnected(true);

        if (boot.master) {
          setDpsMaster(
            boot.master.dpsList.length > 0 ? boot.master.dpsList : DEFAULT_MASTER_DPS
          );
          setDepoMaster(
            boot.master.depoList.length > 0 ? boot.master.depoList : DEFAULT_MASTER_DEPO
          );
          setPrincipalCatalog(
            boot.master.principalCatalog.length > 0
              ? boot.master.principalCatalog
              : DEFAULT_MASTER_PRINCIPAL_CATALOG
          );
        }

        // Orders: honor authoritative server revision (skip redundant writes when unchanged!)
        if (boot.orders && canSeeOrders) {
          const ptr = boot.orders.pointer;
          serverTrack.orders = { revision: ptr.revision, clearEpoch: ptr.clearEpoch };
          if (!boot.orders.unchanged) {
            setOrders(boot.orders.items);
            setActiveFileName(ptr.fileName || '');
            setOrdersRevision(ptr.revision);
            setOrdersClearEpoch(ptr.clearEpoch);
            setOrdersSyncState('synced');
            if (boot.orders.items.length > 0) {
              saveOrdersToIDB(
                session.uid,
                boot.orders.items,
                ptr.fileName || '',
                ptr.revision,
                ptr.clearEpoch
              ).catch(() => {});
            } else {
              clearOrdersFromIDB(session.uid).catch(() => {});
            }
          }
        } else if (!canSeeOrders) {
          setOrders([]);
          setActiveFileName('');
        }

        // Retur: honor authoritative server revision (skip redundant writes when unchanged!)
        if (boot.retur && canSeeRetur) {
          const ptr = boot.retur.pointer;
          serverTrack.retur = { revision: ptr.revision, clearEpoch: ptr.clearEpoch };
          if (!boot.retur.unchanged) {
            setReturRows(boot.retur.items);
            setActiveReturFileName(ptr.fileName || '');
            setReturRevision(ptr.revision);
            setReturClearEpoch(ptr.clearEpoch);
            setReturSyncState('synced');
            if (boot.retur.items.length > 0) {
              saveReturToIDB(
                session.uid,
                boot.retur.items,
                ptr.fileName || '',
                ptr.revision,
                ptr.clearEpoch
              ).catch(() => {});
            } else {
              clearReturFromIDB(session.uid).catch(() => {});
            }
          }
        } else if (!canSeeRetur) {
          setReturRows([]);
          setActiveReturFileName('');
        }

        if (boot.followUps) {
          setFollowUpRecords(boot.followUps);
        } else {
          setFollowUpRecords([]);
        }

        if (canManageUsers(session)) {
          fetchUsersFromServer()
            .then((usersList) => {
              if (epoch === sessionEpochRef.current) {
                setAppUsers(usersList);
              }
            })
            .catch(() => {
              // Non-fatal
            });
        }

        // 3. Phase 2 Background Closing Sync (non-blocking; skips 128 MiB download when cache matches!)
        if (canSeeClosing) {
          const syncClosingInBackground = async () => {
            if (epoch !== sessionEpochRef.current || controller.signal.aborted) return;
            setClosingBgSync({
              active: true,
              percent: 15,
              syncedRows: 0,
              totalRows: 0
            });
            try {
              const closingRes = await fetchPublishedDatasetFromServer<string>(
                'closing',
                controller.signal,
                localClosingHint
              );
              if (epoch !== sessionEpochRef.current || controller.signal.aborted) return;
              const ptr = closingRes.pointer;
              serverTrack.closing = { revision: ptr.revision, clearEpoch: ptr.clearEpoch };

              if (!closingRes.unchanged) {
                const ds = publishedClosingToDataset(closingRes);
                startTransition(() => {
                  setClosingDataset(ds);
                  setClosingRevision(ptr.revision);
                  setClosingClearEpoch(ptr.clearEpoch);
                  setClosingSyncState('synced');
                });
                if (ds.compactLines.length > 0) {
                  await saveClosingToIDB(session.uid, ds, ptr.revision, ptr.clearEpoch).catch(
                    () => {}
                  );
                } else {
                  await clearClosingFromIDB(session.uid).catch(() => {});
                }
              }
              await flushPendingUploads(session.uid, epoch, serverTrack);
            } catch {
              // Keep cached closing intact if background sync fails
            } finally {
              if (epoch === sessionEpochRef.current) {
                setClosingBgSync(null);
              }
            }
          };
          window.setTimeout(() => {
            void syncClosingInBackground();
          }, 80);
        } else {
          setClosingDataset(EMPTY_CLOSING_DATASET);
          await flushPendingUploads(session.uid, epoch, serverTrack);
        }
      } catch (err) {
        if (epoch !== sessionEpochRef.current) return;
        const apiErr = err as ApiErrorDetail;
        if (apiErr.status === 401 || apiErr.status === 403) {
          await handleLogout('Sesi atau hak akses Anda telah dicabut. Silakan login kembali.');
          return;
        }
        if ((err as Error)?.name !== 'AbortError') {
          setIsServerConnected(false);
          setErrorBanner(
            `Koneksi ke server terganggu (${apiErr.message || 'offline'}). Menampilkan cache lokal terisolasi terakhir.`
          );
        }
      } finally {
        if (epoch === sessionEpochRef.current) {
          setIsInitialBootLoading(false);
        }
      }
    },
    [flushPendingUploads, handleLogout]
  );

  // === AUTH-FIRST BOOT LISTENER (Zero business reads before verified membership!) ===
  useEffect(() => {
    purgeLegacyAuthStorage();

    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      if (!fbUser || fbUser.isAnonymous) {
        if (fbUser?.isAnonymous) {
          try {
            await signOut(auth);
          } catch {
            // ignore
          }
        }
        sessionEpochRef.current += 1;
        activeUidRef.current = null;
        resetAllBusinessState();
        setCurrentUser(null);
        setAuthReady(true);
        return;
      }

      if (isAuthFlowBusyRef.current) {
        return;
      }

      try {
        const session = await verifyServerSession(false);
        if (!session || !session.isActive) {
          await handleLogout('Akun Anda tidak aktif atau belum terdaftar pada sistem.');
          setAuthReady(true);
          return;
        }
        setAuthNotice(null);
        setCurrentUser(session);
        setAuthReady(true);
        await loadAuthorizedSessionData(session);
      } catch (err) {
        const apiErr = err as ApiErrorDetail;
        await handleLogout(
          apiErr.status === 403
            ? 'Keanggotaan Anda dinonaktifkan atau belum terdaftar. Hubungi Super Admin.'
            : 'Gagal memverifikasi sesi login. Silakan masuk kembali.'
        );
        setAuthReady(true);
      }
    });

    return () => {
      unsubscribe();
      if (bootstrapAbortRef.current) bootstrapAbortRef.current.abort();
      if (pageSwitchTimerRef.current !== null) window.clearTimeout(pageSwitchTimerRef.current);
    };
  }, [handleLogout, loadAuthorizedSessionData, resetAllBusinessState]);

  // === DERIVED PERMISSIONS ===
  const allowUploadOrders = canUserPerformAction(currentUser, 'import_orders');
  const allowUploadRetur = canUserPerformAction(currentUser, 'import_retur');
  const allowUploadClosing = canUserPerformAction(currentUser, 'append_closing');
  const allowClearOrders = canClearDataset(currentUser, 'orders');
  const allowClearRetur = canClearDataset(currentUser, 'retur');
  const allowClearClosing = canClearDataset(currentUser, 'closing');
  const allowPullClosing = canUserPerformAction(currentUser, 'pull_closing_to_orders');
  const allowEditMaster = canEditMasterData(currentUser);
  const allowConfirmFollowUp = canUserPerformAction(currentUser, 'confirm_followup');
  const allowEditFollowUp = canUserPerformAction(currentUser, 'confirm_followup');
  const allowAskGemini = canUserPerformAction(currentUser, 'ask_gemini');

  const allowedGeminiScopes = useMemo(() => {
    const scopes: Array<'orders' | 'retur' | 'closing'> = [];
    if (canAccessMenu(currentUser, 'transaksi')) scopes.push('orders');
    if (canAccessMenu(currentUser, 'retur')) scopes.push('retur');
    if (canAccessMenu(currentUser, 'closing')) scopes.push('closing');
    return scopes;
  }, [currentUser]);

  // === FOLLOW-UP MAPS (Completed status ONLY counts `wa_sent` & `confirmed`) ===
  const followUpRecordMap = useMemo(() => {
    const map = new Map<string, FollowUpRecord>();
    for (const rec of followUpRecords) {
      map.set(rec.docId, rec);
    }
    return map;
  }, [followUpRecords]);

  // Map used by DashboardView (rowId / docId -> followUpStatus)
  const dashboardOrderFollowUpMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const rec of followUpRecords) {
      if (rec.targetType === 'order') {
        map.set(rec.docId, rec.status);
        map.set(rec.businessId, rec.status);
      }
    }
    return map;
  }, [followUpRecords]);

  const completedReturFollowUpIds = useMemo(() => {
    const set = new Set<string>();
    for (const rec of followUpRecords) {
      if (rec.targetType === 'retur' && isCompletedFollowUpStatus(rec.status)) {
        set.add(rec.businessId);
        set.add(rec.noPoIdh);
      }
    }
    return set;
  }, [followUpRecords]);

  // === ACTIVE DISPLAYED ORDERS (Sample Preview vs Real Published Data) ===
  const displayedOrders = isSamplePreview ? sampleOrders : orders;

  const distinctPrincipals = useMemo(() => {
    const set = new Set<string>();
    displayedOrders.forEach((o) => {
      if (o.principal) set.add(o.principal);
    });
    return Array.from(set).sort();
  }, [displayedOrders]);

  const distinctTitikKirim = useMemo(() => {
    const set = new Set<string>();
    displayedOrders.forEach((o) => {
      if (o.titikKirim) set.add(o.titikKirim);
    });
    return Array.from(set).sort();
  }, [displayedOrders]);

  const distinctAdmins = useMemo(() => {
    const set = new Set<string>();
    displayedOrders.forEach((o) => {
      if (o.admint) set.add(o.admint);
    });
    return Array.from(set).sort();
  }, [displayedOrders]);

  const distinctDates = useMemo(() => {
    const set = new Set<string>();
    displayedOrders.forEach((o) => {
      if (o.tglPoIdh && o.tglPoIdh !== '-') set.add(o.tglPoIdh);
    });
    return Array.from(set).sort().reverse();
  }, [displayedOrders]);

  const statusScopedOrders = useMemo(() => {
    return displayedOrders.filter((row) => {
      if (filter.statusFilter === 'blank_only') {
        return row.statusKind ? row.statusKind === 'open' : row.isStatusBlank;
      }
      if (filter.statusFilter === 'confirmed') {
        return row.statusKind
          ? row.statusKind === 'confirmed'
          : row.statusProduk.toLowerCase() === 'confirmed';
      }
      if (filter.statusFilter === 'canceled') {
        return row.statusKind
          ? row.statusKind === 'canceled'
          : row.statusProduk.toLowerCase() === 'canceled';
      }
      if (filter.statusFilter === 'unknown') {
        return row.statusKind === 'unknown';
      }
      return true;
    });
  }, [displayedOrders, filter.statusFilter]);

  const orderFollowUpStats = useMemo(() => {
    const counts = countCompletedFollowUps(statusScopedOrders, followUpRecordMap);
    return {
      total: statusScopedOrders.length,
      followed: counts.followedCount,
      unfollowed: counts.unfollowedCount
    };
  }, [statusScopedOrders, followUpRecordMap]);

  const filteredOrders = useMemo(() => {
    const q = filter.searchQuery.toLowerCase().trim();
    const matched = statusScopedOrders.filter((row) => {
      const docId = getOrderFollowUpDocId(row);
      if (!matchesFollowUpFilter(docId, filter.followUpFilter, followUpRecordMap)) {
        return false;
      }
      if (filter.dateFilter && row.tglPoIdh !== filter.dateFilter) return false;
      if (
        (filter.startDate || filter.endDate) &&
        !isDateWithinRange(row.tglPoIdh, filter.startDate, filter.endDate)
      ) {
        return false;
      }
      if (filter.principal && row.principal !== filter.principal) return false;
      if (filter.titikKirim && row.titikKirim !== filter.titikKirim) return false;
      if (filter.admint && row.admint !== filter.admint) return false;
      if (q) {
        const hay = `${row.noPoIdh} ${row.namaPelanggan} ${row.prodOk} ${row.principal} ${row.admint} ${row.titikKirim} ${row.tglPoIdh}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return sortOrderRowsByDate(matched, filter.sortOrder || 'asc');
  }, [statusScopedOrders, filter, followUpRecordMap]);

  // === NAVIGATION HANDLERS ===
  const handleSwitchMainTab = useCallback(
    (nextTab: MainTabKey) => {
      if (!canAccessMenu(currentUser, nextTab)) {
        setErrorBanner('Akun Anda tidak memiliki izin untuk membuka menu tersebut.');
        return;
      }
      if (nextTab === activeTab) return;
      const labels: Record<MainTabKey, string> = {
        dashboard: 'Dashboard Ringkasan',
        transaksi: 'Daftar Transaksi PO IDH',
        retur: 'Retur & Tukar Barang',
        closing: 'Data Closing IDH',
        followup: 'Monitoring Follow-Up',
        master: 'Master PCP & Depo',
        users: 'Users & Role'
      };
      if (pageSwitchTimerRef.current !== null) {
        window.clearTimeout(pageSwitchTimerRef.current);
      }
      setSwitchingPageLabel(labels[nextTab]);
      setIsPageSwitching(true);
      setActiveTab(nextTab);
      requestAnimationFrame(() => {
        pageSwitchTimerRef.current = window.setTimeout(() => {
          setIsPageSwitching(false);
          pageSwitchTimerRef.current = null;
        }, 180);
      });
    },
    [activeTab, currentUser]
  );

  const handleOpenGemini = useCallback(
    (prompt?: string) => {
      if (!allowAskGemini) {
        setErrorBanner('Anda tidak memiliki izin menggunakan Laporan Instan AI.');
        return;
      }
      if (prompt) setGeminiInitialPrompt(prompt);
      setIsGeminiDrawerOpen(true);
    },
    [allowAskGemini]
  );

  // === NON-DESTRUCTIVE ORDERS CSV UPLOAD -> PRE-PUBLISH VALIDATION ===
  const handleOrdersFileSelected = async (file: File) => {
    if (!allowUploadOrders) {
      setErrorBanner('Anda tidak memiliki izin mengunggah CSV Daftar Transaksi.');
      return;
    }
    setIsLoading(true);
    setErrorBanner(null);
    try {
      const { rows, summary } = await parseCsvFileWithSummary(
        file,
        dpsMaster,
        depoMaster,
        adminMode,
        (prog: ParseProgress) => setParseProgress(prog),
        { mode: groupingMode }
      );
      setPendingDraft({
        kind: 'orders',
        fileName: file.name,
        rows,
        summary,
        groupingMode
      });
    } catch (err) {
      setErrorBanner(
        `Gagal membaca file CSV Transaksi: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setIsLoading(false);
      setParseProgress(null);
    }
  };

  // === NON-DESTRUCTIVE RETUR CSV UPLOAD -> PRE-PUBLISH VALIDATION ===
  const handleReturFileSelected = async (file: File) => {
    if (!allowUploadRetur) {
      setErrorBanner('Anda tidak memiliki izin mengunggah CSV Retur & Tukar.');
      return;
    }
    setIsReturLoading(true);
    setErrorBanner(null);
    try {
      const { rows, summary } = await parseReturCsvFileWithSummary(
        file,
        dpsMaster,
        depoMaster,
        adminMode,
        false,
        (prog: ParseProgress) => setReturProgress(prog)
      );
      setPendingDraft({
        kind: 'retur',
        fileName: file.name,
        rows,
        summary
      });
    } catch (err) {
      setErrorBanner(
        `Gagal membaca file CSV Retur: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setIsReturLoading(false);
      setReturProgress(null);
    }
  };

  // === ATOMIC PUBLISH OF VALIDATED DRAFT (Orders / Retur) ===
  const handlePublishPendingDraft = async () => {
    if (!pendingDraft || !currentUser) return;
    const epoch = sessionEpochRef.current;
    setIsPublishingDraft(true);
    setPublishProgress({ percent: 2, message: 'Memulai persiapan publikasi ke Firebase...' });
    setErrorBanner(null);

    const isOrders = pendingDraft.kind === 'orders';
    const baseRevision = isOrders ? ordersRevision : returRevision;
    const clearEpoch = isOrders ? ordersClearEpoch : returClearEpoch;

    try {
      const res = await publishVersionedDatasetToServer<ProcessedOrderRow | ProcessedReturRow>({
        dataset: pendingDraft.kind,
        items: pendingDraft.rows,
        fileName: pendingDraft.fileName,
        baseRevision,
        clientClearEpoch: clearEpoch,
        meta: isOrders
          ? {
              groupingMode: pendingDraft.groupingMode,
              rawRowsRead: pendingDraft.summary.totalRawRows
            }
          : { rawRowsRead: pendingDraft.summary.totalRawRows },
        onProgress: (pct, message) => {
          setPublishProgress({ percent: pct, message });
          if (isOrders) {
            setParseProgress({
              loadedRows: pendingDraft.rows.length,
              totalBytes: 100,
              bytesRead: pct,
              percent: pct,
              status: 'syncing'
            });
          } else {
            setReturProgress({
              loadedRows: pendingDraft.rows.length,
              totalBytes: 100,
              bytesRead: pct,
              percent: pct,
              status: 'syncing'
            });
          }
        }
      });

      if (epoch !== sessionEpochRef.current) return;

      if (pendingDraft.kind === 'orders') {
        setIsSamplePreview(false);
        setSampleOrders([]);
        setOrders(pendingDraft.rows);
        setActiveFileName(pendingDraft.fileName);
        setOrdersRevision(res.pointer.revision);
        setOrdersClearEpoch(res.pointer.clearEpoch);
        setOrdersSyncState('synced');
        setSelectedRowIds(new Set());
        await saveOrdersToIDB(
          currentUser.uid,
          pendingDraft.rows,
          pendingDraft.fileName,
          res.pointer.revision,
          res.pointer.clearEpoch
        ).catch(() => {});
        showToast(
          `Berhasil memublikasikan ${pendingDraft.rows.length.toLocaleString('id-ID')} ORDERAN PO IDH (revisi #${res.pointer.revision}).`
        );
      } else {
        setReturRows(pendingDraft.rows);
        setActiveReturFileName(pendingDraft.fileName);
        setReturRevision(res.pointer.revision);
        setReturClearEpoch(res.pointer.clearEpoch);
        setReturSyncState('synced');
        await saveReturToIDB(
          currentUser.uid,
          pendingDraft.rows,
          pendingDraft.fileName,
          res.pointer.revision,
          res.pointer.clearEpoch
        ).catch(() => {});
        showToast(
          `Berhasil memublikasikan ${pendingDraft.rows.length.toLocaleString('id-ID')} pengajuan Retur & Tukar (revisi #${res.pointer.revision}).`
        );
      }
      setPendingDraft(null);
    } catch (err) {
      if (epoch !== sessionEpochRef.current) return;
      const apiErr = err as ApiErrorDetail;
      const msg = apiErr.message || String(err);
      const isPermissionOrClientErr =
        apiErr.status === 403 ||
        apiErr.status === 413 ||
        apiErr.status === 429 ||
        apiErr.status === 400 ||
        /Missing or insufficient permissions|permission-denied|quota/i.test(msg);

      if (apiErr.status === 409) {
        if (isOrders) setOrdersSyncState('conflict');
        else setReturSyncState('conflict');
        setErrorBanner(
          'Konflik revisi: pengguna lain baru saja memublikasikan perubahan lebih baru. Muat ulang data terbaru sebelum memublikasikan ulang.'
        );
      } else if (isPermissionOrClientErr) {
        if (isOrders) setOrdersSyncState('failed');
        else setReturSyncState('failed');
        setErrorBanner(`Gagal memublikasikan: ${msg}`);
      } else if (!apiErr.status || apiErr.status >= 500) {
        // Genuine offline/server error -> queue locally for retry without corrupting server active dataset
        const uploadId = generateUploadId(pendingDraft.kind);
        const chunks = packItemsIntoByteBoundedChunks<ProcessedOrderRow | ProcessedReturRow>(
          pendingDraft.rows
        );
        const checksum = computeChunkManifestChecksum(
          chunks.map((c) => ({ chunkIndex: c.chunkIndex, checksum: c.checksum }))
        );
        const contentHash = computeContentHash([
          pendingDraft.kind,
          String(pendingDraft.rows.length),
          checksum
        ]);
        await enqueuePendingUploadJob(currentUser.uid, {
          jobId: uploadId,
          dataset: pendingDraft.kind,
          uploadId,
          baseRevision,
          clearEpoch,
          fileName: pendingDraft.fileName,
          contentHash,
          rowCount: pendingDraft.rows.length,
          checksum,
          chunks,
          createdAt: new Date().toISOString(),
          lastError: msg
        }).catch(() => {});
        if (isOrders) setOrdersSyncState('pending_sync');
        else setReturSyncState('pending_sync');
        setErrorBanner(
          `Gagal sinkronisasi ke server (${msg}). Perubahan masuk antrean sinkronisasi lokal; data aktif di server tetap utuh.`
        );
        setPendingDraft(null);
      } else {
        setErrorBanner(`Gagal memublikasikan: ${msg}`);
      }
    } finally {
      setIsPublishingDraft(false);
      setPublishProgress(null);
      setParseProgress(null);
      setReturProgress(null);
    }
  };

  // === ISOLATED SAMPLE MODE (In-memory ONLY, never writes to server/IDB!) ===
  const handleLoadSample = async () => {
    setIsLoading(true);
    setErrorBanner(null);
    try {
      const resp = await fetch('/assets/sample-order-idh.csv');
      if (!resp.ok) throw new Error('File sampel sintetis tidak ditemukan.');
      const text = await resp.text();
      const { rows: parsed } = await parseCsvFileWithSummary(
        text,
        dpsMaster,
        depoMaster,
        adminMode,
        undefined,
        { mode: groupingMode, isRawCsvText: true }
      );
      setSampleOrders(parsed);
      setIsSamplePreview(true);
      setSelectedRowIds(new Set());
      showToast(
        `Mode Pratinjau Sampel Terisolasi aktif (${parsed.length} baris sintetis). Data bisnis aktif Anda tidak berubah.`
      );
    } catch (err) {
      setErrorBanner(
        `Gagal memuat sampel sintetis: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setIsLoading(false);
    }
  };

  // === ELEVATED SEPARATE CLEAR ACTIONS ===
  const handleConfirmClearOrders = async () => {
    if (!currentUser || !allowClearOrders) return;
    setIsClearingOrders(true);
    setErrorBanner(null);
    try {
      const ptr = await clearDatasetOnServer({
        dataset: 'orders',
        baseRevision: ordersRevision,
        reason: 'Clear eksplisit oleh Admin'
      });
      setOrders([]);
      setActiveFileName('');
      setOrdersRevision(ptr.revision);
      setOrdersClearEpoch(ptr.clearEpoch);
      setOrdersSyncState('synced');
      setSelectedRowIds(new Set());
      await clearOrdersFromIDB(currentUser.uid).catch(() => {});
      setShowClearOrdersConfirm(false);
      showToast(`Seluruh data Daftar Transaksi berhasil dikosongkan (revisi #${ptr.revision}).`);
    } catch (err) {
      setErrorBanner(
        `Gagal mengosongkan data Transaksi: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setIsClearingOrders(false);
    }
  };

  const handleClearReturData = async () => {
    if (!currentUser || !allowClearRetur) return;
    setErrorBanner(null);
    const ptr = await clearDatasetOnServer({
      dataset: 'retur',
      baseRevision: returRevision,
      reason: 'Clear eksplisit Retur oleh Admin'
    });
    setReturRows([]);
    setActiveReturFileName('');
    setReturRevision(ptr.revision);
    setReturClearEpoch(ptr.clearEpoch);
    setReturSyncState('synced');
    await clearReturFromIDB(currentUser.uid).catch(() => {});
    showToast(`Seluruh data Retur & Tukar berhasil dikosongkan (revisi #${ptr.revision}).`);
  };

  // === CLOSING IDH ACCUMULATIVE UPLOAD (Append-Only + Duplicate Content-Hash Detection) ===
  const handleUploadClosingCsv = async (files: File[]) => {
    if (!currentUser || !allowUploadClosing || files.length === 0) return;
    const epoch = sessionEpochRef.current;
    setIsClosingLoading(true);
    setErrorBanner(null);
    try {
      let runningHeaders = [...closingDataset.headers];
      const allNewLines: string[] = [];
      for (let i = 0; i < files.length; i++) {
        const res = await parseClosingCsvFile(
          files[i],
          principalCatalog,
          dpsMaster,
          runningHeaders,
          (prog: ParseProgress) => setClosingProgress(prog),
          depoMaster,
          adminMode
        );
        runningHeaders = res.mergedHeaders;
        for (const ln of res.newCompactLines) {
          allNewLines.push(ln);
        }
      }
      if (epoch !== sessionEpochRef.current) return;

      // Fast O(n) deterministic content hash without double-packing chunks
      const sampleStep = Math.max(1, Math.floor(allNewLines.length / 200));
      const hashParts: string[] = [
        runningHeaders.join('|'),
        String(allNewLines.length),
        allNewLines[0] || '',
        allNewLines[allNewLines.length - 1] || ''
      ];
      for (let idx = 0; idx < allNewLines.length; idx += sampleStep) {
        hashParts.push(`${idx}:${allNewLines[idx]}`);
      }
      const contentHash = computeContentHash(hashParts);

      const duplicateBatch = closingDataset.batches.find(
        (b) => b.contentHash && b.contentHash === contentHash
      );
      if (duplicateBatch) {
        showToast(
          `File duplikat terdeteksi (${duplicateBatch.fileName} sudah terakumulasi sebelumnya). Upload dilewati untuk mencegah penggandaan data.`
        );
        return;
      }

      const fileNameLabel =
        files.length === 1 ? files[0].name : `${files[0].name} (+${files.length - 1} file)`;

      setClosingBgSync({
        active: true,
        percent: 10,
        syncedRows: 0,
        totalRows: allNewLines.length
      });

      const res = await publishVersionedDatasetToServer({
        dataset: 'closing',
        items: allNewLines,
        fileName: fileNameLabel,
        baseRevision: closingRevision,
        clientClearEpoch: closingClearEpoch,
        contentHash,
        meta: {
          headers: runningHeaders,
          columnCount: runningHeaders.length
        },
        onProgress: (pct) => {
          setClosingBgSync({
            active: pct < 100,
            percent: pct,
            syncedRows: Math.round((pct / 100) * allNewLines.length),
            totalRows: allNewLines.length
          });
        }
      });

      if (epoch !== sessionEpochRef.current) return;

      if (res.duplicateSkipped) {
        showToast('Batch Closing identik sudah tersimpan di server (duplikat dilewati).');
        return;
      }

      const colCount = runningHeaders.length;
      const paddedExisting = closingDataset.compactLines.map((ln) => {
        const parts = ln.split('\t');
        while (parts.length < colCount) parts.push('');
        return parts.join('\t');
      });
      const paddedNew = allNewLines.map((ln) => {
        const parts = ln.split('\t');
        while (parts.length < colCount) parts.push('');
        return parts.join('\t');
      });

      const merged: ClosingDataset = {
        headers: runningHeaders,
        compactLines: [...paddedExisting, ...paddedNew],
        batches: [
          ...closingDataset.batches,
          {
            uploadId: res.uploadId,
            fileName: fileNameLabel,
            uploadedAt: new Date().toISOString(),
            rowCount: allNewLines.length,
            columnCount: runningHeaders.length,
            contentHash,
            revision: res.pointer.revision
          }
        ],
        revision: res.pointer.revision
      };

      setClosingDataset(merged);
      setClosingRevision(res.pointer.revision);
      setClosingClearEpoch(res.pointer.clearEpoch);
      setClosingSyncState('synced');
      await saveClosingToIDB(
        currentUser.uid,
        merged,
        res.pointer.revision,
        res.pointer.clearEpoch
      ).catch(() => {});

      showToast(
        `+${allNewLines.length.toLocaleString('id-ID')} baris Closing IDH berhasil diakumulasi (Total: ${merged.compactLines.length.toLocaleString('id-ID')} baris).`
      );
    } catch (err) {
      if (epoch !== sessionEpochRef.current) return;
      const apiErr = err as ApiErrorDetail;
      if (apiErr.status === 409) {
        setClosingSyncState('conflict');
        setErrorBanner(
          'Konflik revisi pada Data Closing IDH. Klik "Sinkron Cloud" terlebih dahulu lalu unggah ulang.'
        );
      } else {
        setClosingSyncState('failed');
        setErrorBanner(
          `Gagal memproses/menyimpan CSV Closing IDH: ${apiErr.message || String(err)}`
        );
      }
    } finally {
      setIsClosingLoading(false);
      setClosingProgress(null);
      setClosingBgSync(null);
    }
  };

  const handleClearAllClosing = async () => {
    if (!currentUser || !allowClearClosing) return;
    setIsClosingClearing(true);
    setErrorBanner(null);
    try {
      const ptr = await clearDatasetOnServer({
        dataset: 'closing',
        baseRevision: closingRevision,
        reason: 'Clear semua Closing IDH oleh Admin'
      });
      setClosingDataset({ ...EMPTY_CLOSING_DATASET, revision: ptr.revision });
      setClosingRevision(ptr.revision);
      setClosingClearEpoch(ptr.clearEpoch);
      setClosingSyncState('synced');
      await clearClosingFromIDB(currentUser.uid).catch(() => {});
      showToast(`Seluruh data Closing IDH berhasil dihapus (revisi #${ptr.revision}).`);
    } catch (err) {
      setErrorBanner(
        `Gagal menghapus data Closing: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setIsClosingClearing(false);
    }
  };

  const handleRefreshClosingFromServer = async () => {
    if (!currentUser || !canAccessMenu(currentUser, 'closing')) return;
    setIsClosingRefreshing(true);
    setErrorBanner(null);
    try {
      const published = await fetchPublishedDatasetFromServer<string>('closing');
      const ds = publishedClosingToDataset(published);
      setClosingDataset(ds);
      setClosingRevision(published.pointer.revision);
      setClosingClearEpoch(published.pointer.clearEpoch);
      setClosingSyncState('synced');
      if (ds.compactLines.length > 0) {
        await saveClosingToIDB(
          currentUser.uid,
          ds,
          published.pointer.revision,
          published.pointer.clearEpoch
        ).catch(() => {});
      } else {
        await clearClosingFromIDB(currentUser.uid).catch(() => {});
      }
      showToast(
        `Sinkronisasi selesai: ${ds.compactLines.length.toLocaleString('id-ID')} baris Closing IDH (revisi #${published.pointer.revision}).`
      );
    } catch (err) {
      setErrorBanner(
        `Gagal sinkronisasi Closing: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setIsClosingRefreshing(false);
    }
  };

  // === PULL OPEN ORDERS FROM CLOSING ===
  const handleApplyOrdersFromClosing = async (
    pulledRows: ProcessedOrderRow[],
    importMode: 'replace' | 'merge',
    scopeMode: 'open_only' | 'all',
    _summary: ClosingToOrdersSummary
  ) => {
    if (!currentUser || !allowPullClosing) {
      setErrorBanner('Anda memerlukan izin Closing dan Transaksi untuk menarik order dari Closing.');
      return;
    }
    const mergedRows =
      importMode === 'merge'
        ? [
            ...orders,
            ...pulledRows.filter(
              (nr) => !orders.some((existing) => existing.rowId === nr.rowId)
            )
          ]
        : pulledRows;

    const label = `Data Closing IDH (${scopeMode === 'open_only' ? 'Status OPEN' : 'Semua Status'})`;
    const res = await publishVersionedDatasetToServer({
      dataset: 'orders',
      items: mergedRows,
      fileName: label,
      baseRevision: ordersRevision,
      clientClearEpoch: ordersClearEpoch,
      source: 'closing_pull'
    });

    setIsSamplePreview(false);
    setSampleOrders([]);
    setOrders(mergedRows);
    setActiveFileName(label);
    setOrdersRevision(res.pointer.revision);
    setOrdersClearEpoch(res.pointer.clearEpoch);
    setOrdersSyncState('synced');
    await saveOrdersToIDB(
      currentUser.uid,
      mergedRows,
      label,
      res.pointer.revision,
      res.pointer.clearEpoch
    ).catch(() => {});
    setIsPullClosingModalOpen(false);
    showToast(
      `Berhasil memuat ${mergedRows.length.toLocaleString('id-ID')} ORDERAN PO IDH dari Data Closing IDH.`
    );
  };

  // === FOLLOW-UP CONFIRMATION (EXPLICIT ONLY, SERVER-VERIFIED, ROLLBACK ON ERROR) ===
  const handleConfirmOrdersSent = async (rowsToConfirm: ProcessedOrderRow[]) => {
    if (!allowConfirmFollowUp || rowsToConfirm.length === 0) {
      throw new Error('Akun Anda tidak memiliki izin mengonfirmasi tindak lanjut WA.');
    }
    const nowIso = new Date().toISOString();
    const payloadRecords = rowsToConfirm.map((row) => ({
      docId: getOrderFollowUpDocId(row),
      targetType: 'order' as const,
      businessId: row.rowId,
      noPoIdh: row.noPoIdh,
      principal: row.principal,
      prodOk: row.prodOk,
      namaPelanggan: row.namaPelanggan,
      titikKirim: row.titikKirim,
      admint: row.admint,
      hpAdmin: row.hpAdmin || '',
      status: 'wa_sent' as FollowUpStatus,
      notes: '',
      followedUpAt: nowIso
    }));
    const saved = await confirmFollowUpsOnServer({
      records: payloadRecords,
      preserveConfirmedAndNotes: true
    });
    setFollowUpRecords((prev) => {
      const map = new Map(prev.map((r) => [r.docId, r]));
      for (const s of saved) map.set(s.docId, s);
      return Array.from(map.values()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    });
    showToast(
      `${saved.length.toLocaleString('id-ID')} ORDERAN PO IDH berhasil dikonfirmasi terkirim WA.`
    );
  };

  const handleConfirmReturSent = async (rowsToConfirm: ProcessedReturRow[]) => {
    if (!allowConfirmFollowUp || rowsToConfirm.length === 0) {
      throw new Error('Akun Anda tidak memiliki izin mengonfirmasi tindak lanjut WA.');
    }
    const nowIso = new Date().toISOString();
    const payloadRecords = rowsToConfirm.map((row) => ({
      docId: getReturFollowUpDocId(row),
      targetType: 'retur' as const,
      businessId: row.rowId || row.idPengajuan,
      noPoIdh: row.idPengajuan,
      principal: row.principal,
      prodOk: row.prodOk,
      namaPelanggan: row.namaPelanggan,
      titikKirim: row.titikKirim,
      admint: row.admint,
      hpAdmin: row.hpAdmin || '',
      status: 'wa_sent' as FollowUpStatus,
      notes: '',
      followedUpAt: nowIso
    }));
    const saved = await confirmFollowUpsOnServer({
      records: payloadRecords,
      preserveConfirmedAndNotes: true
    });
    setFollowUpRecords((prev) => {
      const map = new Map(prev.map((r) => [r.docId, r]));
      for (const s of saved) map.set(s.docId, s);
      return Array.from(map.values()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    });
  };

  const handleUpdateFollowUpStatus = async (
    docId: string,
    status: FollowUpStatus,
    notes?: string
  ) => {
    const updated = await updateFollowUpOnServer(docId, {
      status,
      ...(notes !== undefined ? { notes } : {})
    });
    setFollowUpRecords((prev) =>
      prev.map((r) => (r.docId === docId ? updated : r))
    );
  };

  const handleDeleteFollowUpRecord = async (docId: string) => {
    await deleteFollowUpOnServer(docId);
    setFollowUpRecords((prev) => prev.filter((r) => r.docId !== docId));
  };

  // === MASTER DATA HANDLERS (RBAC-GATED, SERVER-SYNCED) ===
  const applyMasterReprocess = useCallback(
    (
      nextDps: MasterPcpEntry[],
      nextDepo: MasterDepoEntry[],
      nextCatalog: MasterPrincipalCatalogEntry[],
      nextMode: AdminResolutionMode
    ) => {
      if (orders.length > 0) {
        setOrders((prev) => reapplyLookupToOrders(prev, nextDps, nextDepo, nextMode));
      }
      if (returRows.length > 0) {
        setReturRows((prev) => reapplyLookupToRetur(prev, nextDps, nextDepo, nextMode));
      }
      if (closingDataset.compactLines.length > 0) {
        setClosingDataset((prev) => {
          const enriched = reapplyPrincipalLookupToClosingDataset(
            prev,
            nextCatalog,
            nextDps,
            nextDepo,
            nextMode
          );
          return {
            ...enriched,
            revision: (prev.revision ?? 0) + 1
          };
        });
      }
    },
    [orders.length, returRows.length, closingDataset.compactLines.length]
  );

  const handleSaveMasterBundle = async (
    nextDps: MasterPcpEntry[],
    nextDepo: MasterDepoEntry[],
    nextCatalog: MasterPrincipalCatalogEntry[]
  ) => {
    if (!allowEditMaster) {
      setErrorBanner('Anda tidak memiliki izin mengubah Master PCP / DEPO / Principal.');
      return;
    }
    setDpsMaster(nextDps);
    setDepoMaster(nextDepo);
    setPrincipalCatalog(nextCatalog);
    applyMasterReprocess(nextDps, nextDepo, nextCatalog, adminMode);
    try {
      await syncMasterDataToServer({
        dpsList: nextDps,
        depoList: nextDepo,
        principalCatalog: nextCatalog
      });
      showToast('Data Master berhasil disimpan & disinkronkan ke server.');
    } catch (err) {
      setErrorBanner(
        `Gagal menyimpan Master ke server: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  // === USER ADMINISTRATION HANDLERS (SERVER-MANAGED, SUPER_ADMIN ONLY) ===
  const handleRefreshUsers = async () => {
    const list = await fetchUsersFromServer();
    setAppUsers(list);
  };

  const handleCreateUser = async (payload: CreateUserPayload) => {
    const res = await createUserOnServer(payload);
    setAppUsers((prev) => [res.user, ...prev.filter((u) => u.uid !== res.user.uid)]);
  };

  const handleUpdateUser = async (uid: string, payload: UpdateUserPayload) => {
    const updated = await updateUserOnServer(uid, payload);
    setAppUsers((prev) => prev.map((u) => (u.uid === uid ? updated : u)));
  };

  const handleDeleteUser = async (uid: string) => {
    await deleteUserOnServer(uid);
    setAppUsers((prev) => prev.filter((u) => u.uid !== uid));
  };

  // === TABLE SELECTION & EXPORT ===
  const handleToggleSelectRow = (id: string) => {
    setSelectedRowIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleToggleSelectAll = (pageRowIds: string[], forceSelectOnlyThese?: boolean) => {
    if (forceSelectOnlyThese) {
      setSelectedRowIds(new Set(pageRowIds));
      return;
    }
    const allSelected =
      pageRowIds.length > 0 && pageRowIds.every((id) => selectedRowIds.has(id));
    if (allSelected) {
      setSelectedRowIds(new Set());
    } else {
      setSelectedRowIds(new Set(pageRowIds));
    }
  };

  const handleExportCsv = () => {
    if (filteredOrders.length === 0) {
      showToast('Tidak ada data transaksi untuk diekspor.');
      return;
    }
    const blob = buildLargeOrdersCsvBlob(filteredOrders);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Order_IDH_${getTodayWitaIso()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(
      `CSV Transaksi (${filteredOrders.length.toLocaleString('id-ID')} baris) berhasil diunduh dengan perlindungan formula!`
    );
  };

  // === AUTH GATE RENDERING ===
  if (!authReady) {
    return (
      <LoadingOverlay
        variant="fullscreen_boot"
        title="Memverifikasi Sesi Keamanan..."
        subtitle="Memeriksa kredensial & keanggotaan aktif AppCekIDH"
      />
    );
  }

  if (!currentUser) {
    return (
      <Suspense
        fallback={
          <LoadingOverlay
            variant="fullscreen_boot"
            title="Menyiapkan Halaman Login..."
            subtitle="Memuat modul autentikasi AppCekIDH"
          />
        }
      >
        <LoginView
          isFirebaseConnected={isServerConnected}
          authNotice={authNotice}
          onAuthFlowChange={(busy) => {
            isAuthFlowBusyRef.current = busy;
          }}
          onLoginSuccess={async (session, notice) => {
            setAuthNotice(null);
            setCurrentUser(session);
            if (notice) showToast(notice);
            await loadAuthorizedSessionData(session);
          }}
        />
      </Suspense>
    );
  }

  const openOrdersCount = displayedOrders.filter((o) =>
    o.statusKind ? o.statusKind === 'open' : o.isStatusBlank
  ).length;

  return (
    <div className="min-h-screen bg-slate-100 text-slate-800 flex flex-col font-sans">
      {/* Hidden non-destructive CSV file picker for "Ganti File" / "Upload File CSV Baru" */}
      <input
        ref={ordersFileInputRef}
        type="file"
        accept=".csv,text/csv"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) {
            setActiveTab('transaksi');
            handleOrdersFileSelected(f);
          }
          e.target.value = '';
        }}
      />

      {isInitialBootLoading && (
        <LoadingOverlay
          variant="fullscreen_boot"
          title="Memuat Data Terotorisasi..."
          subtitle={initialBootStage}
        />
      )}

      {/* Toast Notification */}
      {toastMessage && (
        <div className="fixed bottom-5 right-5 z-50 max-w-md bg-slate-900 text-white px-4 py-3 rounded-xl shadow-xl border border-slate-700 flex items-center gap-2.5 text-xs font-semibold">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{toastMessage}</span>
        </div>
      )}

      <Navbar
        onToggleSidebar={() => setIsSidebarOpen((v) => !v)}
        isSidebarOpen={isSidebarOpen}
        totalRows={displayedOrders.length}
        blankCount={openOrdersCount}
        followUpCount={followUpRecords.filter((r) => isCompletedFollowUpStatus(r.status)).length}
        onOpenFollowUpModal={() => {
          if (canAccessMenu(currentUser, 'followup')) setIsFollowUpModalOpen(true);
        }}
        onOpenMasterModal={() => {
          if (canAccessMenu(currentUser, 'master')) setIsMasterModalOpen(true);
        }}
        onOpenUsersTab={() => handleSwitchMainTab('users')}
        onOpenGemini={() => handleOpenGemini()}
        onOpenUploadModal={() => {
          if (!allowUploadOrders) {
            setErrorBanner('Anda tidak memiliki izin mengunggah CSV Transaksi.');
            return;
          }
          ordersFileInputRef.current?.click();
        }}
        isFirebaseConnected={isServerConnected}
        hasData={displayedOrders.length > 0}
        onResetData={() => {
          if (allowUploadOrders) ordersFileInputRef.current?.click();
        }}
        currentUser={currentUser}
        onLogout={() => handleLogout()}
      />

      <div className="flex flex-1 min-h-0">
        <Sidebar
          isOpen={isSidebarOpen}
          onCloseMobile={() => setIsSidebarOpen(false)}
          activeTab={activeTab}
          onChangeTab={handleSwitchMainTab}
          followUpCount={followUpRecords.filter((r) => isCompletedFollowUpStatus(r.status)).length}
          totalOrdersCount={displayedOrders.length}
          blankCount={openOrdersCount}
          returCount={returRows.length}
          closingCount={closingDataset.compactLines.length}
          usersCount={appUsers.length}
          adminMode={adminMode}
          onChangeAdminMode={(mode) => {
            setAdminMode(mode);
            applyMasterReprocess(dpsMaster, depoMaster, principalCatalog, mode);
          }}
          onOpenUpload={() => {
            if (!allowUploadOrders) {
              setErrorBanner('Anda tidak memiliki izin mengunggah CSV Transaksi.');
              return;
            }
            ordersFileInputRef.current?.click();
          }}
          isFirebaseConnected={isServerConnected}
          onOpenMasterTab={(tab) => {
            if (!canAccessMenu(currentUser, 'master')) return;
            setMasterInitialTab(tab);
            setIsMasterModalOpen(true);
          }}
          onOpenGemini={() => handleOpenGemini()}
          currentUser={currentUser}
          onLogout={() => handleLogout()}
        />

        {/* Main Workspace */}
        <main className="relative flex-1 min-w-0 p-4 sm:p-6 lg:p-8 overflow-x-hidden">
          {isPageSwitching && (
            <LoadingOverlay
              variant="page_transition"
              title={`Membuka ${switchingPageLabel}...`}
              subtitle="Menyiapkan data halaman..."
            />
          )}

          {currentUser.mustResetPassword && (
            <div className="mb-4 bg-amber-50 border border-amber-300 text-amber-900 px-4 py-3 rounded-xl flex items-center gap-2.5 text-xs font-semibold">
              <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0" />
              <span>
                Keamanan Akun: Password Anda ditandai wajib direset. Segera perbarui kredensial melalui tautan reset password Firebase Auth atau hubungi Super Admin.
              </span>
            </div>
          )}

          {recoveryNotice && (
            <div className="mb-4 bg-teal-50 border border-teal-300 text-teal-900 px-4 py-3 rounded-xl flex items-center justify-between gap-3 text-xs font-semibold">
              <div className="flex items-center gap-2">
                <Info className="w-4 h-4 text-[#005b64] shrink-0" />
                <span>{recoveryNotice}</span>
              </div>
              <button
                type="button"
                onClick={() => setRecoveryNotice(null)}
                className="p-1 rounded hover:bg-teal-100 text-teal-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {errorBanner && (
            <div className="mb-4 bg-rose-50 border border-rose-300 text-rose-800 px-4 py-3 rounded-xl flex items-center justify-between gap-3 text-xs font-semibold shadow-2xs">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                <span>{errorBanner}</span>
              </div>
              <button
                type="button"
                onClick={() => setErrorBanner(null)}
                className="p-1 rounded hover:bg-rose-100 text-rose-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          <Suspense
            fallback={
              <div className="bg-white border border-slate-200 rounded-xl p-6 animate-pulse space-y-3">
                <div className="h-5 w-48 bg-slate-200 rounded" />
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  <div className="h-24 bg-slate-100 rounded-xl" />
                  <div className="h-24 bg-slate-100 rounded-xl" />
                  <div className="h-24 bg-slate-100 rounded-xl" />
                  <div className="h-24 bg-slate-100 rounded-xl" />
                </div>
              </div>
            }
          >
          {activeTab === 'dashboard' ? (
            <DashboardView
              orders={orders}
              activeOrderFileName={activeFileName}
              returRows={returRows}
              activeReturFileName={activeReturFileName}
              closingDataset={closingDataset}
              followUpMap={dashboardOrderFollowUpMap}
              followedUpReturIds={completedReturFollowUpIds}
              canSeeTransaksi={canAccessMenu(currentUser, 'transaksi')}
              canSeeRetur={canAccessMenu(currentUser, 'retur')}
              canSeeClosing={canAccessMenu(currentUser, 'closing')}
              canSeeFollowUp={canAccessMenu(currentUser, 'followup')}
              canAskGemini={allowAskGemini}
              onNavigateTab={(tab) => handleSwitchMainTab(tab)}
              onOpenFollowUpModal={() => {
                if (canAccessMenu(currentUser, 'followup')) setIsFollowUpModalOpen(true);
              }}
              onOpenGemini={handleOpenGemini}
            />
          ) : activeTab === 'users' && canManageUsers(currentUser) ? (
            <UsersManagementView
              users={appUsers}
              currentUser={currentUser}
              onCreateUser={handleCreateUser}
              onUpdateUser={handleUpdateUser}
              onDeleteUser={handleDeleteUser}
              onRefreshUsers={handleRefreshUsers}
              onShowToast={showToast}
            />
          ) : activeTab === 'closing' && canAccessMenu(currentUser, 'closing') ? (
            <ClosingIdhView
              dataset={closingDataset}
              isLoading={isClosingLoading}
              isClearing={isClosingClearing}
              isRefreshing={isClosingRefreshing}
              progress={closingProgress}
              backgroundSyncStatus={closingBgSync}
              canUploadClosing={allowUploadClosing}
              canClearClosing={allowClearClosing}
              syncStatusLabel={SYNC_STATUS_LABELS[closingSyncState]}
              onUploadClosingCsv={handleUploadClosingCsv}
              onClearAllClosing={handleClearAllClosing}
              onRefreshFromFirebase={handleRefreshClosingFromServer}
              onShowToast={showToast}
              onOpenGemini={allowAskGemini ? handleOpenGemini : undefined}
            />
          ) : activeTab === 'retur' && canAccessMenu(currentUser, 'retur') ? (
            <ReturTukarView
              returRows={returRows}
              activeReturFileName={activeReturFileName}
              isLoading={isReturLoading}
              returProgress={returProgress}
              canUploadRetur={allowUploadRetur}
              canClearRetur={allowClearRetur}
              canConfirmFollowUp={allowConfirmFollowUp}
              syncStatusLabel={SYNC_STATUS_LABELS[returSyncState]}
              onUploadReturCsv={handleReturFileSelected}
              onClearReturData={allowClearRetur ? handleClearReturData : undefined}
              onShowToast={showToast}
              followUpMap={followUpRecordMap}
              onConfirmReturSent={allowConfirmFollowUp ? handleConfirmReturSent : undefined}
            />
          ) : displayedOrders.length === 0 ? (
            <FileUpload
              onFileUpload={handleOrdersFileSelected}
              onLoadSample={handleLoadSample}
              onPullFromClosing={
                allowPullClosing ? () => setIsPullClosingModalOpen(true) : undefined
              }
              closingRowCount={closingDataset.compactLines.length}
              canUpload={allowUploadOrders}
              groupingMode={groupingMode}
              onChangeGroupingMode={setGroupingMode}
              progress={parseProgress}
              isLoading={isLoading}
            />
          ) : (
            <div className="space-y-4">
              {isSamplePreview && (
                <div className="bg-amber-50 border border-amber-300 text-amber-950 px-4 py-3 rounded-xl flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2 font-semibold">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>
                      Mode Pratinjau Sampel Terisolasi aktif ({sampleOrders.length} baris sintetis). Data ini hanya di memori dan tidak mengubah data bisnis aktif Anda.
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setIsSamplePreview(false);
                      setSampleOrders([]);
                      setSelectedRowIds(new Set());
                    }}
                    className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold"
                  >
                    Keluar dari Mode Sampel
                  </button>
                </div>
              )}

              {/* Header Title Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 pb-2 border-b border-slate-200">
                <div>
                  <h2 className="text-xl sm:text-2xl font-black text-slate-800 tracking-tight">
                    Daftar Transaksi
                  </h2>
                  <p className="text-xs text-slate-500">
                    File Aktif:{' '}
                    <strong className="text-slate-800 font-medium">
                      {isSamplePreview ? 'Sampel Sintetis Terisolasi' : activeFileName || '-'}
                    </strong>{' '}
                    •{' '}
                    <span className="text-emerald-700 font-semibold">
                      {isSamplePreview
                        ? 'Pratinjau Lokal Saja'
                        : `${SYNC_STATUS_LABELS[ordersSyncState]} (Rev #${ordersRevision})`}{' '}
                      ({displayedOrders.length.toLocaleString('id-ID')} ORDERAN PO IDH)
                    </span>
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {allowPullClosing && (
                    <button
                      type="button"
                      onClick={() => setIsPullClosingModalOpen(true)}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#005b64] hover:bg-[#00474f] text-white text-xs font-bold shadow-xs transition-all"
                      title="Cek transaksi OPEN / belum dikonfirmasi dari Data Closing IDH"
                    >
                      <Table2 className="w-4 h-4 text-emerald-300" />
                      <span>Ambil dari Data Closing IDH</span>
                      {closingDataset.compactLines.length > 0 && (
                        <span className="px-1.5 py-0.5 rounded bg-white/15 text-[10px] font-bold tabular-nums">
                          {closingDataset.compactLines.length.toLocaleString('id-ID')}
                        </span>
                      )}
                    </button>
                  )}

                  {allowUploadOrders && (
                    <button
                      type="button"
                      onClick={() => ordersFileInputRef.current?.click()}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold shadow-xs transition-all"
                      title="Pilih CSV baru (data aktif tetap aman sampai Anda klik Publikasikan)"
                    >
                      <UploadCloud className="w-4 h-4" />
                      <span>Upload File CSV Baru</span>
                    </button>
                  )}

                  {allowClearOrders && !isSamplePreview && (
                    <button
                      type="button"
                      onClick={() => setShowClearOrdersConfirm(true)}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shadow-xs transition-all"
                      title="Kosongkan seluruh data Daftar Transaksi (Admin / Super Admin)"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Clear Data</span>
                    </button>
                  )}

                  {canAccessMenu(currentUser, 'master') && (
                    <button
                      type="button"
                      onClick={() => setIsMasterModalOpen(true)}
                      className="p-2 rounded-lg bg-white border border-slate-300 text-slate-600 hover:text-slate-900 shadow-xs"
                      title="Master PCP & DEPO"
                    >
                      <Info className="w-4 h-4" />
                    </button>
                  )}
                  {canAccessMenu(currentUser, 'followup') && (
                    <button
                      type="button"
                      onClick={() => setIsFollowUpModalOpen(true)}
                      className="p-2 rounded-lg bg-white border border-slate-300 text-amber-600 hover:text-amber-700 shadow-xs"
                      title="Riwayat Follow-Up"
                    >
                      <Flame className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>

              <StatsCards
                data={displayedOrders}
                activeFilter={filter.statusFilter}
                onSelectFilter={(newStatus) =>
                  setFilter((prev) => ({ ...prev, statusFilter: newStatus }))
                }
              />

              <FilterBar
                filter={filter}
                onFilterChange={(newVals) => setFilter((prev) => ({ ...prev, ...newVals }))}
                onResetFilters={() => {
                  setFilter({
                    statusFilter: 'all',
                    followUpFilter: 'all',
                    principal: '',
                    titikKirim: '',
                    admint: '',
                    searchQuery: '',
                    dateFilter: '',
                    startDate: '',
                    endDate: '',
                    sortOrder: 'asc'
                  });
                  setSelectedRowIds(new Set());
                }}
                principals={distinctPrincipals}
                titikKirimList={distinctTitikKirim}
                adminList={distinctAdmins}
                availableDates={distinctDates}
                filteredCount={filteredOrders.length}
                totalCount={displayedOrders.length}
                followUpScopeTotal={orderFollowUpStats.total}
                followedUpCount={orderFollowUpStats.followed}
                unfollowedCount={orderFollowUpStats.unfollowed}
                onBatchCopyWhatsApp={() => {
                  if (filteredOrders.length === 0) {
                    showToast('Tidak ada data transaksi untuk dibagikan ke WhatsApp.');
                    return;
                  }
                  setPreviewModalState({
                    isOpen: true,
                    rows: filteredOrders,
                    mode: 'batch'
                  });
                }}
                onExportCsv={handleExportCsv}
                selectedRowsCount={selectedRowIds.size}
                onCopySelectedWhatsApp={() => {
                  const chosen = displayedOrders.filter((o) => selectedRowIds.has(o.rowId));
                  if (chosen.length === 0) return;
                  setPreviewModalState({
                    isOpen: true,
                    rows: chosen,
                    mode: 'batch'
                  });
                }}
              />

              <DataTable
                rows={filteredOrders}
                selectedRowIds={selectedRowIds}
                onToggleSelectRow={handleToggleSelectRow}
                onToggleSelectAll={handleToggleSelectAll}
                onPreviewWhatsApp={(row) =>
                  setPreviewModalState({ isOpen: true, rows: [row], mode: 'single' })
                }
                onOpenRowDetail={(row) =>
                  setPreviewModalState({ isOpen: true, rows: [row], mode: 'single' })
                }
                followUpMap={followUpRecordMap}
                sortOrder={filter.sortOrder || 'asc'}
                onToggleSortOrder={() =>
                  setFilter((prev) => ({
                    ...prev,
                    sortOrder: prev.sortOrder === 'desc' ? 'asc' : 'desc'
                  }))
                }
              />
            </div>
          )}
          </Suspense>
        </main>
      </div>

      {/* Pre-Publish Validation Summary Modal (Non-Destructive Upload Gate!) */}
      {pendingDraft && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-lg w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-extrabold text-slate-900">
                  Konfirmasi Publikasi CSV {pendingDraft.kind === 'orders' ? 'Daftar Transaksi' : 'Retur & Tukar'}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  File: <strong className="text-slate-800">{pendingDraft.fileName}</strong>
                </p>
              </div>
              <button
                type="button"
                disabled={isPublishingDraft}
                onClick={() => setPendingDraft(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                <span className="text-slate-500 block">Baris CSV Dibaca</span>
                <strong className="text-base text-slate-900">
                  {pendingDraft.summary.totalRawRows.toLocaleString('id-ID')}
                </strong>
              </div>
              <div className="p-3 rounded-xl bg-teal-50 border border-teal-200">
                <span className="text-[#005b64] block">Siap Dipublikasikan</span>
                <strong className="text-base text-[#005b64]">
                  {pendingDraft.rows.length.toLocaleString('id-ID')} baris
                </strong>
              </div>
              {pendingDraft.kind === 'orders' && (
                <>
                  <div className="p-3 rounded-xl bg-amber-50 border border-amber-200">
                    <span className="text-amber-800 block">Duplikat / Dilewati</span>
                    <strong className="text-slate-900">
                      {pendingDraft.summary.duplicateRows.toLocaleString('id-ID')} /{' '}
                      {pendingDraft.summary.skippedRows.toLocaleString('id-ID')}
                    </strong>
                  </div>
                  <div className="p-3 rounded-xl bg-orange-50 border border-orange-200">
                    <span className="text-orange-800 block">Status Tidak Dikenal / Tgl Invalid</span>
                    <strong className="text-slate-900">
                      {pendingDraft.summary.unknownStatusRows.toLocaleString('id-ID')} /{' '}
                      {pendingDraft.summary.invalidDateRows.toLocaleString('id-ID')}
                    </strong>
                  </div>
                </>
              )}
            </div>

            {pendingDraft.summary.warnings.length > 0 && (
              <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-900 space-y-1 max-h-32 overflow-y-auto">
                <p className="font-bold">Catatan Validasi:</p>
                {pendingDraft.summary.warnings.map((w: string, i: number) => (
                  <p key={i}>• {w}</p>
                ))}
              </div>
            )}

            {isPublishingDraft && publishProgress && (
              <div className="bg-teal-50 border border-teal-200 rounded-xl p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-[#005b64] truncate">
                    {publishProgress.message}
                  </span>
                  <span className="font-mono font-extrabold text-[#005b64] shrink-0">
                    {publishProgress.percent}%
                  </span>
                </div>
                <div className="w-full bg-white h-2.5 rounded-full overflow-hidden border border-teal-200">
                  <div
                    className="bg-gradient-to-r from-[#005b64] to-[#f39c12] h-full rounded-full transition-all duration-200"
                    style={{ width: `${Math.max(4, publishProgress.percent)}%` }}
                  />
                </div>
              </div>
            )}

            <p className="text-[11px] text-slate-500">
              Data aktif saat ini tetap aman sampai Anda menekan <strong>Publikasikan Versi Baru</strong>. Menekan Batal tidak akan mengubah data yang sedang aktif.
            </p>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={isPublishingDraft}
                onClick={() => setPendingDraft(null)}
                className="px-4 py-2 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-semibold disabled:opacity-50"
              >
                Batal (Pertahankan Data Aktif)
              </button>
              <button
                type="button"
                disabled={isPublishingDraft}
                onClick={handlePublishPendingDraft}
                className="px-4 py-2 rounded-lg bg-[#005b64] hover:bg-[#00474f] text-white text-xs font-bold disabled:opacity-50"
              >
                {isPublishingDraft
                  ? `Memublikasikan (${publishProgress?.percent ?? 0}%)...`
                  : 'Publikasikan Versi Baru'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Elevated Clear Orders Confirmation Modal */}
      {showClearOrdersConfirm && allowClearOrders && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-5 shadow-xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-lg bg-rose-50 border border-rose-200 flex items-center justify-center text-rose-600 shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">Clear Semua Data Transaksi?</h3>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  Tindakan ini akan mengosongkan{' '}
                  <strong>{orders.length.toLocaleString('id-ID')} ORDERAN PO IDH</strong> aktif di server dan cache lokal dengan pencatatan audit.
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={isClearingOrders}
                onClick={() => setShowClearOrdersConfirm(false)}
                className="px-4 py-2 rounded-lg bg-white border border-slate-300 text-slate-700 text-xs font-semibold"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={isClearingOrders}
                onClick={handleConfirmClearOrders}
                className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold disabled:opacity-50"
              >
                {isClearingOrders ? 'Menghapus...' : 'Ya, Clear Data Transaksi'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Master PCP Reference Modal (Lazy-mounted ONLY when open) */}
      {isMasterModalOpen && canAccessMenu(currentUser, 'master') && (
        <Suspense fallback={null}>
          <MasterPcpModal
            key={masterInitialTab}
            isOpen={isMasterModalOpen}
            onClose={() => setIsMasterModalOpen(false)}
            dpsList={dpsMaster}
            depoList={depoMaster}
            principalCatalog={principalCatalog}
            canEditMaster={allowEditMaster}
            onSaveDpsList={(next) => handleSaveMasterBundle(next, depoMaster, principalCatalog)}
            onSaveDepoList={(next) => handleSaveMasterBundle(dpsMaster, next, principalCatalog)}
            onSavePrincipalCatalog={(next) => handleSaveMasterBundle(dpsMaster, depoMaster, next)}
            onSaveAllMaster={({ dpsList: nextDps, depoList: nextDepo, principalCatalog: nextCat }) =>
              handleSaveMasterBundle(nextDps, nextDepo, nextCat)
            }
            onResetMaster={() =>
              handleSaveMasterBundle(
                DEFAULT_MASTER_DPS,
                DEFAULT_MASTER_DEPO,
                DEFAULT_MASTER_PRINCIPAL_CATALOG
              )
            }
            onSyncToFirestore={() =>
              handleSaveMasterBundle(dpsMaster, depoMaster, principalCatalog)
            }
            initialTab={masterInitialTab}
          />
        </Suspense>
      )}

      {/* Follow-Up Orders Modal (Lazy-mounted ONLY when open) */}
      {isFollowUpModalOpen && canAccessMenu(currentUser, 'followup') && (
        <Suspense fallback={null}>
          <FollowUpModal
            isOpen={isFollowUpModalOpen}
            onClose={() => setIsFollowUpModalOpen(false)}
            records={followUpRecords}
            canEditFollowUp={allowEditFollowUp}
            onUpdateStatus={handleUpdateFollowUpStatus}
            onDeleteRecord={handleDeleteFollowUpRecord}
            onShowToast={showToast}
          />
        </Suspense>
      )}

      {/* WhatsApp Preview Modal (Lazy-mounted ONLY when open) */}
      {previewModalState.isOpen && (
        <Suspense fallback={null}>
          <WhatsAppPreviewModal
            isOpen={previewModalState.isOpen}
            onClose={() => setPreviewModalState((prev) => ({ ...prev, isOpen: false }))}
            rows={previewModalState.rows}
            mode={previewModalState.mode}
            canConfirmFollowUp={allowConfirmFollowUp && !isSamplePreview}
            onConfirmSent={
              allowConfirmFollowUp && !isSamplePreview ? handleConfirmOrdersSent : undefined
            }
          />
        </Suspense>
      )}

      {/* Pull Open Orders from Closing Modal (Lazy-mounted ONLY when open) */}
      {isPullClosingModalOpen && allowPullClosing && (
        <Suspense fallback={null}>
          <PullFromClosingModal
            isOpen={isPullClosingModalOpen}
            onClose={() => setIsPullClosingModalOpen(false)}
            closingDataset={closingDataset}
            dpsMaster={dpsMaster}
            depoMaster={depoMaster}
            adminMode={adminMode}
            existingOrderCount={orders.length}
            onApplyOrders={handleApplyOrdersFromClosing}
            onGoToClosingTab={() => handleSwitchMainTab('closing')}
          />
        </Suspense>
      )}

      {/* Server-Verified Gemini AI Reporting Drawer (Lazy-mounted ONLY when open) */}
      {isGeminiDrawerOpen && allowAskGemini && (
        <Suspense fallback={null}>
          <GeminiAssistantDrawer
            isOpen={isGeminiDrawerOpen}
            onClose={() => setIsGeminiDrawerOpen(false)}
            initialPrompt={geminiInitialPrompt}
            onConsumeInitialPrompt={() => setGeminiInitialPrompt('')}
            ordersCount={orders.length}
            returCount={returRows.length}
            closingCount={closingDataset.compactLines.length}
            allowedScopes={allowedGeminiScopes}
            canAskGemini={allowAskGemini}
            allowedMenus={currentUser.allowedMenus}
          />
        </Suspense>
      )}

      {/* Footer */}
      <footer className="mt-auto border-t border-slate-200 bg-white py-6 text-center text-xs text-slate-500">
        <div className="max-w-7xl mx-auto px-4 flex flex-col items-center justify-center space-y-2">
          <div className="flex items-center gap-4 text-[#005b64]">
            <Play className="w-4 h-4 fill-current cursor-pointer hover:opacity-80" />
            <Facebook className="w-4 h-4 fill-current cursor-pointer hover:opacity-80" />
            <Twitter className="w-4 h-4 fill-current cursor-pointer hover:opacity-80" />
            <Instagram className="w-4 h-4 cursor-pointer hover:opacity-80" />
            <Youtube className="w-4 h-4 cursor-pointer hover:opacity-80" />
          </div>
          <p className="text-[11px] text-slate-500">
            © 2019 - 2026 IDH - Indonesia Distribution Hub • Delta Group Denpasar Bali
          </p>
        </div>
      </footer>
    </div>
  );
}

export default App;

