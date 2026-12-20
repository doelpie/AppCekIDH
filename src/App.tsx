import React, { useState, useEffect, useMemo } from 'react';
import {
  ProcessedOrderRow,
  ProcessedReturRow,
  FilterState,
  AdminResolutionMode,
  MasterPcpEntry,
  MasterDepoEntry,
  MasterPrincipalCatalogEntry,
  ClosingDataset,
  AppUserRecord,
  AppUserSession,
  MainTabKey
} from './types';
import {
  getStoredMasterDps,
  saveStoredMasterDps,
  getStoredMasterDepo,
  saveStoredMasterDepo,
  getStoredPrincipalCatalog,
  saveStoredPrincipalCatalog,
  resetMasterDataToDefault
} from './data/masterPcpData';
import { parseCsvFile, parseReturCsvFile, ParseProgress } from './utils/csvParser';
import {
  parseClosingCsvFile,
  hasAllEnrichedColumns,
  needsMondelezCadburyUpgrade,
  reapplyPrincipalLookupToClosingDataset
} from './utils/closingParser';
import { ClosingToOrdersSummary } from './utils/closingToOrders';
import {
  canAccessMenu,
  canClearClosing,
  canEditMaster,
  canManageUsers,
  canUploadData,
  loadCachedAppUsers,
  loadStoredSession,
  saveStoredSession,
  toUserSession
} from './utils/authUtils';
import { reapplyLookupToOrders, reapplyLookupToRetur } from './utils/lookup';
import { isDateWithinRange, sortOrderRowsByDate } from './utils/dateUtils';
import {
  mergeFollowedUpIds,
  matchesFollowUpFilter,
  countFollowUpStats
} from './utils/followUpUtils';
import {
  loadOrdersFromIndexedDB,
  loadReturFromIndexedDB,
  loadClosingFromIndexedDB,
  saveClosingToIndexedDB,
  appendClosingToIndexedDB
} from './utils/idbStorage';
import { buildLargeOrdersCsvBlob } from './utils/whatsappFormatter';
import { testFirestoreConnection } from './firebase';
import {
  FollowUpRecord,
  subscribeFollowUpOrders,
  saveFollowUpOrder,
  saveBatchFollowUpOrders,
  saveBatchFollowUpRetur,
  syncCustomMasterToFirestore,
  fetchMasterDpsFromFirestore,
  fetchMasterDepoFromFirestore,
  fetchPrincipalCatalogFromFirestore,
  syncAllOrdersToFirestore,
  clearAllUploadedOrdersInFirestore,
  subscribeUploadedOrdersFromFirestore,
  syncAllReturToFirestore,
  clearAllReturInFirestore,
  subscribeReturFromFirestore,
  syncClosingBatchToFirestoreOnly,
  fetchClosingFromFirestore,
  clearAllClosingInFirestore,
  ensureDefaultSuperAdminExists,
  subscribeAppUsersFromFirestore,
  saveAppUserToFirestore,
  deleteAppUserFromFirestore,
  updateAppUserLastLogin
} from './services/firestoreService';
import { Navbar } from './components/Navbar';
import { Sidebar } from './components/Sidebar';
import { FileUpload } from './components/FileUpload';
import { StatsCards } from './components/StatsCards';
import { FilterBar } from './components/FilterBar';
import { DataTable } from './components/DataTable';
import { ReturTukarView } from './components/ReturTukarView';
import { ClosingIdhView, BackgroundSyncStatus } from './components/ClosingIdhView';
import { WhatsAppPreviewModal } from './components/WhatsAppPreviewModal';
import { MasterPcpModal } from './components/MasterPcpModal';
import { FollowUpModal } from './components/FollowUpModal';
import { LoadingOverlay } from './components/LoadingOverlay';
import { LoginView } from './components/LoginView';
import { UsersManagementView } from './components/UsersManagementView';
import { PullFromClosingModal } from './components/PullFromClosingModal';
import { DashboardView } from './components/DashboardView';
import { GeminiAssistantDrawer } from './components/GeminiAssistantDrawer';
import {
  Check,
  AlertCircle,
  Flame,
  Info,
  UploadCloud,
  X,
  Table2,
  Facebook,
  Twitter,
  Instagram,
  Youtube,
  Play
} from 'lucide-react';

export default function App() {
  // Master PCP references
  const [dpsMaster, setDpsMaster] = useState<MasterPcpEntry[]>(() => getStoredMasterDps());
  const [depoMaster, setDepoMaster] = useState<MasterDepoEntry[]>(() => getStoredMasterDepo());
  const [principalCatalog, setPrincipalCatalog] = useState<MasterPrincipalCatalogEntry[]>(() =>
    getStoredPrincipalCatalog()
  );
  const [adminMode, setAdminMode] = useState<AdminResolutionMode>('auto');
  const [masterInitialTab, setMasterInitialTab] = useState<
    'dps' | 'titik_kirim' | 'principal_catalog' | 'image'
  >('dps');

  // Firebase connection & Follow-Up orders state
  const [isFirebaseConnected, setIsFirebaseConnected] = useState<boolean>(false);
  const [followUpRecords, setFollowUpRecords] = useState<FollowUpRecord[]>([]);
  const [isFollowUpModalOpen, setIsFollowUpModalOpen] = useState(false);

  // Users & Authentication state
  const [appUsers, setAppUsers] = useState<AppUserRecord[]>(() => loadCachedAppUsers());
  const [currentUser, setCurrentUser] = useState<AppUserSession | null>(() => loadStoredSession());
  const [isPullClosingModalOpen, setIsPullClosingModalOpen] = useState(false);

  // Gemini AI Instant Report Drawer state
  const [isGeminiDrawerOpen, setIsGeminiDrawerOpen] = useState(false);
  const [geminiInitialPrompt, setGeminiInitialPrompt] = useState('');

  const handleOpenGemini = (prompt?: string) => {
    if (prompt && prompt.trim()) {
      setGeminiInitialPrompt(prompt.trim());
    }
    setIsGeminiDrawerOpen(true);
  };

  // Layout & loading animation states (boot loading + menu/page switching)
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<MainTabKey>('dashboard');
  const [isInitialBootLoading, setIsInitialBootLoading] = useState<boolean>(true);
  const [bootLoadingText, setBootLoadingText] = useState<string>(
    'Memuat data tersimpan (Transaksi, Retur, & Data Closing IDH)...'
  );
  const [isPageSwitching, setIsPageSwitching] = useState<boolean>(false);
  const [switchingPageLabel, setSwitchingPageLabel] = useState<string>('');
  const pageSwitchTimerRef = React.useRef<number | null>(null);

  const handleSwitchMainTab = (nextTab: 'dashboard' | 'transaksi' | 'retur' | 'closing' | 'users') => {
    if (nextTab === 'users' && !canManageUsers(currentUser)) {
      setErrorBanner('Halaman Users & Role hanya dapat diakses oleh Super Admin.');
      return;
    }
    if (nextTab !== 'users' && nextTab !== 'dashboard' && currentUser && !canAccessMenu(currentUser, nextTab)) {
      setErrorBanner('Akun Anda tidak memiliki akses ke menu ini.');
      return;
    }
    if (nextTab === activeTab) return;
    const tabLabels: Record<'dashboard' | 'transaksi' | 'retur' | 'closing' | 'users', string> = {
      dashboard: 'Dashboard Ringkasan IDH',
      transaksi: 'Daftar Transaksi IDH',
      retur: 'Retur & Tukar',
      closing: 'Data Closing IDH',
      users: 'Manajemen Users & Role'
    };
    if (pageSwitchTimerRef.current !== null) {
      window.clearTimeout(pageSwitchTimerRef.current);
    }
    setSwitchingPageLabel(tabLabels[nextTab]);
    setIsPageSwitching(true);
    setActiveTab(nextTab);
    requestAnimationFrame(() => {
      pageSwitchTimerRef.current = window.setTimeout(() => {
        setIsPageSwitching(false);
        pageSwitchTimerRef.current = null;
      }, 240);
    });
  };

  // Order data
  const [orders, setOrders] = useState<ProcessedOrderRow[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [parseProgress, setParseProgress] = useState<ParseProgress | null>(null);
  const [activeFileName, setActiveFileName] = useState<string>('');

  // Retur & Tukar data
  const [returRows, setReturRows] = useState<ProcessedReturRow[]>([]);
  const [activeReturFileName, setActiveReturFileName] = useState<string>('');
  const [isReturLoading, setIsReturLoading] = useState<boolean>(false);
  const [returProgress, setReturProgress] = useState<ParseProgress | null>(null);

  // Accumulative Data Closing IDH state
  const [closingDataset, setClosingDataset] = useState<ClosingDataset>({
    headers: [],
    compactLines: [],
    batches: []
  });
  const [isClosingLoading, setIsClosingLoading] = useState<boolean>(false);
  const [isClosingClearing, setIsClosingClearing] = useState<boolean>(false);
  const [isClosingRefreshing, setIsClosingRefreshing] = useState<boolean>(false);
  const [closingProgress, setClosingProgress] = useState<ParseProgress | null>(null);
  const [closingBgSync, setClosingBgSync] = useState<BackgroundSyncStatus | null>(null);

  // Optimistic local + persisted sets for Follow-Up WA tracking (merged with Firebase follow_up_orders)
  const [localFollowedOrderIds, setLocalFollowedOrderIds] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem('idh_followed_orders_v1');
      if (raw) return new Set(JSON.parse(raw));
    } catch (e) {
      // ignore
    }
    return new Set();
  });

  const [localFollowedReturIds, setLocalFollowedReturIds] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem('idh_followed_retur_v1');
      if (raw) return new Set(JSON.parse(raw));
    } catch (e) {
      // ignore
    }
    return new Set();
  });

  // Filtering state
  const [filter, setFilter] = useState<FilterState>({
    statusFilter: 'blank_only', // Default focus on OPEN / blank orders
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

  // Selection state
  const [selectedRowIds, setSelectedRowIds] = useState<Set<string>>(new Set());

  // Modals state
  const [isMasterModalOpen, setIsMasterModalOpen] = useState(false);
  const [previewModalState, setPreviewModalState] = useState<{
    isOpen: boolean;
    rows: ProcessedOrderRow[];
    mode: 'single' | 'batch';
  }>({
    isOpen: false,
    rows: [],
    mode: 'single'
  });

  // Notification Toast & Error Banner
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage(null);
    }, 4000);
  };

  // Test Firestore Connection on boot & Restore from IndexedDB / Subscribe to Firebase data
  useEffect(() => {
    let unsubFollowUp: (() => void) | undefined;
    let unsubOrders: (() => void) | undefined;
    let unsubRetur: (() => void) | undefined;
    let unsubUsers: (() => void) | undefined;

    async function initAppAndStorage() {
      const bootStartedAt = performance.now();
      setIsInitialBootLoading(true);
      setBootLoadingText('Membaca data tersimpan dari penyimpanan lokal...');

      try {
        // 0. Ensure default super admin account (`teguh`) exists in Firestore/local cache
        try {
          const seededUsers = await ensureDefaultSuperAdminExists();
          setAppUsers(seededUsers);
        } catch (userBootErr) {
          console.warn('User bootstrap note:', userBootErr);
        }

        // 1. Read all high-capacity IndexedDB stores in PARALLEL for instant boot
        const [cachedOrders, cachedRetur, cachedClosing] = await Promise.all([
          loadOrdersFromIndexedDB(),
          loadReturFromIndexedDB(),
          loadClosingFromIndexedDB()
        ]);

        if (cachedOrders && cachedOrders.rows.length > 0) {
          setOrders(reapplyLookupToOrders(cachedOrders.rows, dpsMaster, depoMaster, adminMode));
          setActiveFileName(cachedOrders.fileName);
        }

        if (cachedRetur && cachedRetur.rows.length > 0) {
          setReturRows(reapplyLookupToRetur(cachedRetur.rows, dpsMaster, depoMaster, adminMode));
          setActiveReturFileName(cachedRetur.fileName);
        }

        const localClosingCount = cachedClosing ? cachedClosing.compactLines.length : 0;
        if (cachedClosing && localClosingCount > 0) {
          // Fast-path: skip scanning 500k lines on boot only if all enriched columns exist AND no Mondelez+Cadbury row needs normalization
          if (
            hasAllEnrichedColumns(cachedClosing.headers) &&
            !needsMondelezCadburyUpgrade(cachedClosing)
          ) {
            setClosingDataset(cachedClosing);
          } else {
            const upgraded = reapplyPrincipalLookupToClosingDataset(
              cachedClosing,
              principalCatalog,
              dpsMaster,
              depoMaster,
              adminMode
            );
            setClosingDataset(upgraded);
            if (upgraded !== cachedClosing) {
              // Persist upgraded columns & Mondelez (Cadbury) normalization once in background so next reload is instant
              saveClosingToIndexedDB(upgraded);
            }
          }
        }

        // 2. Connect to Firebase Firestore
        setBootLoadingText('Menghubungkan & menyinkronkan data dengan Firebase...');
        const res = await testFirestoreConnection();
        setIsFirebaseConnected(res.connected);
        if (res.connected) {
          unsubUsers = subscribeAppUsersFromFirestore((cloudUsers) => {
            if (cloudUsers.length > 0) {
              setAppUsers(cloudUsers);
              // Keep active session synced with latest role/active flag
              setCurrentUser((prev) => {
                if (!prev) return null;
                const live = cloudUsers.find((u) => u.id === prev.id);
                if (!live || !live.isActive) {
                  saveStoredSession(null);
                  return null;
                }
                const refreshed = toUserSession(live);
                saveStoredSession(refreshed);
                return refreshed;
              });
            }
          });

          unsubFollowUp = subscribeFollowUpOrders((records) => {
            setFollowUpRecords(records);
          });

          unsubOrders = subscribeUploadedOrdersFromFirestore((cloudOrders, fileName) => {
            if (Array.isArray(cloudOrders) && cloudOrders.length > 0) {
              setOrders((prev) => {
                if (prev.length > cloudOrders.length) return prev;
                return reapplyLookupToOrders(cloudOrders, dpsMaster, depoMaster, adminMode);
              });
              if (fileName) setActiveFileName(fileName);
            }
          });

          unsubRetur = subscribeReturFromFirestore((cloudRetur, returFileName) => {
            if (Array.isArray(cloudRetur) && cloudRetur.length > 0) {
              setReturRows((prev) =>
                prev.length > cloudRetur.length
                  ? prev
                  : reapplyLookupToRetur(cloudRetur, dpsMaster, depoMaster, adminMode)
              );
              if (returFileName) setActiveReturFileName(returFileName);
            }
          });

          try {
            let activeDps = dpsMaster;
            let activeCatalog = principalCatalog;

            const [cloudDps, cloudDepo, cloudCat] = await Promise.all([
              fetchMasterDpsFromFirestore(),
              fetchMasterDepoFromFirestore(),
              fetchPrincipalCatalogFromFirestore()
            ]);

            if (cloudDps.length >= 400 && cloudDps.some((d) => d.noHp)) {
              activeDps = cloudDps;
              setDpsMaster(cloudDps);
              saveStoredMasterDps(cloudDps);
            }
            if (cloudDepo.length >= 5 && cloudDepo.some((d) => d.noHp || d.alamat)) {
              setDepoMaster(cloudDepo);
              saveStoredMasterDepo(cloudDepo);
            }
            if (cloudCat.length >= 50) {
              activeCatalog = cloudCat;
              setPrincipalCatalog(cloudCat);
              saveStoredPrincipalCatalog(cloudCat);
            }

            // Only pull Data Closing IDH from Firebase automatically when local IndexedDB is empty
            // (avoids re-downloading tens of megabytes on every page reload; user can click "Sinkron Cloud" anytime)
            if (localClosingCount === 0) {
              setBootLoadingText('Memuat data Closing IDH dari Firebase...');
              const cloudClosing = await fetchClosingFromFirestore(0);
              if (cloudClosing.compactLines.length > 0) {
                const enrichedCloudClosing =
                  hasAllEnrichedColumns(cloudClosing.headers) &&
                  !needsMondelezCadburyUpgrade(cloudClosing)
                    ? cloudClosing
                    : reapplyPrincipalLookupToClosingDataset(
                        cloudClosing,
                        activeCatalog,
                        activeDps,
                        depoMaster,
                        adminMode
                      );
                setClosingDataset((prev) =>
                  prev.compactLines.length > enrichedCloudClosing.compactLines.length
                    ? prev
                    : enrichedCloudClosing
                );
              }
            }
          } catch (e) {
            console.warn('Initial cloud master/closing fetch note:', e);
          }
        }
      } catch (bootErr) {
        console.warn('App boot storage warning:', bootErr);
      } finally {
        // Ensure smooth minimum visibility (~420ms) so user clearly sees the initial loading indicator
        const elapsed = performance.now() - bootStartedAt;
        const remaining = Math.max(0, 420 - elapsed);
        if (remaining > 0) {
          await new Promise((resolve) => setTimeout(resolve, remaining));
        }
        setIsInitialBootLoading(false);
      }
    }

    initAppAndStorage();

    return () => {
      if (unsubUsers) unsubUsers();
      if (unsubFollowUp) unsubFollowUp();
      if (unsubOrders) unsubOrders();
      if (unsubRetur) unsubRetur();
      if (pageSwitchTimerRef.current !== null) {
        window.clearTimeout(pageSwitchTimerRef.current);
      }
    };
  }, []);

  // Map of rowId -> followUpStatus for quick lookup in Order table (merges optimistic local + Firebase records)
  const followUpMap = useMemo(() => {
    const map = new Map<string, string>();
    localFollowedOrderIds.forEach((id) => {
      map.set(id, 'wa_sent');
    });
    followUpRecords.forEach((r) => {
      if (!r.id.startsWith('retur_')) {
        map.set(r.id, r.followUpStatus);
      }
    });
    return map;
  }, [followUpRecords, localFollowedOrderIds]);

  // Set of idPengajuan for quick lookup in Retur & Tukar table (merges optimistic local + Firebase records)
  const followedUpReturIds = useMemo(() => {
    const set = new Set<string>(localFollowedReturIds);
    followUpRecords.forEach((r) => {
      if (r.id.startsWith('retur_')) {
        set.add(r.id.replace(/^retur_/, ''));
        if (r.noPoIdh) set.add(r.noPoIdh);
      }
    });
    return set;
  }, [followUpRecords, localFollowedReturIds]);

  // Mark one or many Order rows as Followed-Up WA (instant UI update + localStorage + Firebase batch sync)
  const handleMarkOrdersFollowedUp = async (
    rowsToMark: ProcessedOrderRow[],
    status: 'wa_sent' | 'pending' | 'confirmed' = 'wa_sent'
  ) => {
    if (!rowsToMark || rowsToMark.length === 0) return;

    setLocalFollowedOrderIds((prev) => {
      const next = mergeFollowedUpIds(
        prev,
        rowsToMark.map((r) => r.rowId)
      );
      try {
        localStorage.setItem('idh_followed_orders_v1', JSON.stringify(Array.from(next)));
      } catch (e) {
        // ignore quota errors on huge lists
      }
      return next;
    });

    try {
      if (rowsToMark.length === 1) {
        await saveFollowUpOrder(rowsToMark[0], status);
      } else {
        await saveBatchFollowUpOrders(rowsToMark, status);
      }
    } catch (err) {
      console.error('Firebase batch follow-up save error:', err);
    }
  };

  // Mark one or many Retur rows as Followed-Up WA (instant UI update + localStorage + Firebase batch sync)
  const handleMarkReturFollowedUp = async (
    rowsToMark: ProcessedReturRow[],
    status: 'wa_sent' | 'pending' | 'confirmed' = 'wa_sent'
  ) => {
    if (!rowsToMark || rowsToMark.length === 0) return;

    setLocalFollowedReturIds((prev) => {
      const next = mergeFollowedUpIds(
        prev,
        rowsToMark.map((r) => r.idPengajuan)
      );
      try {
        localStorage.setItem('idh_followed_retur_v1', JSON.stringify(Array.from(next)));
      } catch (e) {
        // ignore quota errors
      }
      return next;
    });

    try {
      await saveBatchFollowUpRetur(rowsToMark, status);
    } catch (err) {
      console.error('Firebase batch retur follow-up save error:', err);
    }
  };

  // Save/record single order to Firestore follow-up
  const handleSaveOrderToFirebase = async (
    row: ProcessedOrderRow,
    status: 'wa_sent' | 'pending' | 'confirmed' = 'wa_sent'
  ) => {
    await handleMarkOrdersFollowedUp([row], status);
    showToast(`Order #${row.noPoIdh} ditandai Sudah Follow-Up WA & tercatat di Firebase!`);
  };

  // Seed / sync master data to Firestore
  const handleSyncMasterToFirestore = async () => {
    try {
      showToast('Menyinkronkan Master PCP, Titik Kirim & Principal ke Firebase...');
      const res = await syncCustomMasterToFirestore(dpsMaster, depoMaster, principalCatalog);
      showToast(
        `Sukses! ${res.dpsCount} PCP, ${res.depoCount} Titik Kirim & ${res.catalogCount} Principal tersimpan di Firestore.`
      );
    } catch (err: any) {
      console.error('Sync error:', err);
      setErrorBanner(`Gagal sinkron Master PCP ke Firebase: ${err.message}`);
    }
  };

  // Save changes to master data & immediately re-apply lookup to active Orders, Retur, and Closing rows
  const handleSaveDpsList = (newList: MasterPcpEntry[]) => {
    setDpsMaster(newList);
    saveStoredMasterDps(newList);
    setOrders((prev) => reapplyLookupToOrders(prev, newList, depoMaster, adminMode));
    setReturRows((prev) => reapplyLookupToRetur(prev, newList, depoMaster, adminMode));
    setClosingDataset((prev) => {
      const updated = reapplyPrincipalLookupToClosingDataset(
        prev,
        principalCatalog,
        newList,
        depoMaster,
        adminMode
      );
      if (updated !== prev && updated.compactLines.length > 0) {
        saveClosingToIndexedDB(updated);
      }
      return updated;
    });
    showToast('Data Master PCP, Admin & No HP berhasil diperbarui.');
  };

  const handleSaveDepoList = (newList: MasterDepoEntry[]) => {
    setDepoMaster(newList);
    saveStoredMasterDepo(newList);
    setOrders((prev) => reapplyLookupToOrders(prev, dpsMaster, newList, adminMode));
    setReturRows((prev) => reapplyLookupToRetur(prev, dpsMaster, newList, adminMode));
    setClosingDataset((prev) => {
      const updated = reapplyPrincipalLookupToClosingDataset(
        prev,
        principalCatalog,
        dpsMaster,
        newList,
        adminMode
      );
      if (updated !== prev && updated.compactLines.length > 0) {
        saveClosingToIndexedDB(updated);
      }
      return updated;
    });
    showToast('Data Master Titik Kirim diperbarui.');
  };

  const handleSavePrincipalCatalog = (newList: MasterPrincipalCatalogEntry[]) => {
    setPrincipalCatalog(newList);
    saveStoredPrincipalCatalog(newList);
    setClosingDataset((prev) => {
      const updated = reapplyPrincipalLookupToClosingDataset(
        prev,
        newList,
        dpsMaster,
        depoMaster,
        adminMode
      );
      if (updated !== prev && updated.compactLines.length > 0) {
        saveClosingToIndexedDB(updated);
      }
      return updated;
    });
    showToast('Data Master Principal diperbarui & lookup Data Closing IDH disegarkan.');
  };

  const handleResetMaster = () => {
    const { dps, depo, catalog } = resetMasterDataToDefault();
    setDpsMaster(dps);
    setDepoMaster(depo);
    setPrincipalCatalog(catalog);
    setOrders((prev) => reapplyLookupToOrders(prev, dps, depo, adminMode));
    setReturRows((prev) => reapplyLookupToRetur(prev, dps, depo, adminMode));
    setClosingDataset((prev) => {
      const updated = reapplyPrincipalLookupToClosingDataset(prev, catalog, dps, depo, adminMode);
      if (updated !== prev && updated.compactLines.length > 0) {
        saveClosingToIndexedDB(updated);
      }
      return updated;
    });
    showToast('Data Master dikembalikan ke bawaan CSV resmi (425 baris).');
  };

  // Accumulative CSV Upload for Data Closing IDH:
  // Parses in fast array mode -> saves to chunked IndexedDB -> unlocks UI IMMEDIATELY -> syncs Firebase in background!
  const handleUploadClosingCsv = async (files: File[]) => {
    if (!files || files.length === 0) return;
    setErrorBanner(null);
    setIsClosingLoading(true);

    let runningDataset: ClosingDataset = {
      headers: [...closingDataset.headers],
      compactLines: closingDataset.compactLines,
      batches: [...closingDataset.batches]
    };

    let totalAddedRows = 0;
    let totalMatchedPrincipal = 0;

    const pendingCloudSyncQueue: Array<{
      uploadId: string;
      uploadedAt: string;
      mergedHeaders: string[];
      newCompactLines: string[];
      displayName: string;
    }> = [];

    try {
      for (let fIdx = 0; fIdx < files.length; fIdx++) {
        const file = files[fIdx];
        const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
        const displayName = `${file.name} (${sizeMb} MB)`;

        setClosingProgress({
          loadedRows: 0,
          rawRowsRead: 0,
          bytesRead: 0,
          totalBytes: file.size,
          percent: 2,
          status: 'parsing'
        });

        const parsed = await parseClosingCsvFile(
          file,
          principalCatalog,
          dpsMaster,
          runningDataset.headers,
          (prog) => setClosingProgress(prog),
          depoMaster,
          adminMode
        );

        if (parsed.newCompactLines.length === 0) {
          throw new Error(
            `File ${file.name} tidak memiliki baris data yang dapat dibaca.`
          );
        }

        // Pre-allocated merge avoids call-stack limits and cuts peak memory in half on 500k+ accumulated rows
        const oldLines = runningDataset.compactLines;
        const addLines = parsed.newCompactLines;
        const mergedLines = new Array<string>(oldLines.length + addLines.length);
        for (let i = 0; i < oldLines.length; i++) {
          mergedLines[i] = oldLines[i];
        }
        const offset = oldLines.length;
        for (let j = 0; j < addLines.length; j++) {
          mergedLines[offset + j] = addLines[j];
        }

        const uploadId = `upl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const uploadedAt = new Date().toISOString();

        const batchMeta = {
          uploadId,
          fileName: displayName,
          uploadedAt,
          rowCount: parsed.newCompactLines.length,
          columnCount: parsed.fileHeaders.length
        };

        const nextDataset: ClosingDataset = {
          headers: parsed.mergedHeaders,
          compactLines: mergedLines,
          batches: [...runningDataset.batches, batchMeta]
        };

        setClosingProgress({
          loadedRows: parsed.newCompactLines.length,
          percent: 95,
          status: 'syncing'
        });

        // Fast local persistence (~0.3s-0.6s) via flat-string IndexedDB chunks
        await appendClosingToIndexedDB(
          parsed.newCompactLines,
          parsed.mergedHeaders,
          nextDataset.batches,
          nextDataset
        );

        pendingCloudSyncQueue.push({
          uploadId,
          uploadedAt,
          mergedHeaders: parsed.mergedHeaders,
          newCompactLines: parsed.newCompactLines,
          displayName
        });

        runningDataset = nextDataset;
        totalAddedRows += parsed.newCompactLines.length;
        totalMatchedPrincipal += parsed.matchedCount;
      }

      // Immediately render & unlock Pivot Table UI without making user wait for slow network cloud uploads!
      setClosingDataset(runningDataset);
      setIsClosingLoading(false);
      setClosingProgress(null);

      showToast(
        `Berhasil akumulasi +${totalAddedRows.toLocaleString(
          'id-ID'
        )} baris Closing IDH (${totalMatchedPrincipal.toLocaleString(
          'id-ID'
        )} cocok Master Principal). Total: ${runningDataset.compactLines.length.toLocaleString(
          'id-ID'
        )} baris siap dipivot!`
      );

      // Kick off fast concurrent Firebase cloud sync in the background
      if (pendingCloudSyncQueue.length > 0) {
        const totalQueueRows = pendingCloudSyncQueue.reduce(
          (acc, item) => acc + item.newCompactLines.length,
          0
        );
        setClosingBgSync({
          active: true,
          percent: 5,
          syncedRows: 0,
          totalRows: totalQueueRows
        });

        (async () => {
          let completedBeforeCurrent = 0;
          let anyQuota = false;
          try {
            for (const job of pendingCloudSyncQueue) {
              const res = await syncClosingBatchToFirestoreOnly(
                job.uploadId,
                job.uploadedAt,
                job.mergedHeaders,
                job.newCompactLines,
                job.displayName,
                (syncedInJob) => {
                  const totalSynced = completedBeforeCurrent + syncedInJob;
                  const pct =
                    totalQueueRows > 0
                      ? Math.min(99, Math.round((totalSynced / totalQueueRows) * 100))
                      : 100;
                  setClosingBgSync({
                    active: true,
                    percent: Math.max(5, pct),
                    syncedRows: totalSynced,
                    totalRows: totalQueueRows
                  });
                }
              );
              completedBeforeCurrent += job.newCompactLines.length;
              if (res.cloudQuotaReached) {
                anyQuota = true;
              }
            }
            if (anyQuota) {
              showToast(
                'Data 100% tersimpan aman di browser (kuota tulis harian Firebase Spark tercapai & reset tengah malam Pacific).'
              );
            }
          } catch (bgErr) {
            console.warn('Background Firebase Closing sync note:', bgErr);
          } finally {
            setClosingBgSync(null);
          }
        })();
      }
    } catch (err: any) {
      console.error('Closing CSV Upload Error:', err);
      setErrorBanner(
        `Gagal memproses/menyimpan CSV Closing IDH: ${err?.message || 'Terjadi kesalahan'}`
      );
      setIsClosingLoading(false);
      setClosingProgress(null);
    }
  };

  // Clear ALL accumulated Closing IDH data from Firebase & IndexedDB
  const handleClearAllClosing = async () => {
    setErrorBanner(null);
    setIsClosingClearing(true);
    try {
      await clearAllClosingInFirestore();
      setClosingDataset({ headers: [], compactLines: [], batches: [] });
      showToast('Seluruh data Closing IDH berhasil dihapus dari Firebase dan browser.');
    } catch (err: any) {
      console.error('Clear Closing Error:', err);
      setErrorBanner(`Gagal menghapus data Closing IDH di Firebase: ${err?.message || String(err)}`);
    } finally {
      setIsClosingClearing(false);
    }
  };

  // Refresh accumulated Closing IDH data from Firebase
  const handleRefreshClosingFromFirebase = async () => {
    setErrorBanner(null);
    setIsClosingRefreshing(true);
    try {
      const localLen = closingDataset.compactLines.length;
      const cloudClosing = await fetchClosingFromFirestore(localLen);
      const enriched = reapplyPrincipalLookupToClosingDataset(
        cloudClosing,
        principalCatalog,
        dpsMaster,
        depoMaster,
        adminMode
      );
      if (localLen > enriched.compactLines.length) {
        showToast(
          `Browser menyimpan ${localLen.toLocaleString('id-ID')} baris lengkap (Firebase memuat ${enriched.compactLines.length.toLocaleString('id-ID')} baris karena batas kuota harian gratis). Data lokal tetap dipertahankan.`
        );
      } else {
        setClosingDataset(enriched);
        showToast(
          `Sinkronisasi selesai: ${enriched.compactLines.length.toLocaleString('id-ID')} baris Closing IDH (${enriched.batches.length} file) dimuat dari Firebase.`
        );
      }
    } catch (err: any) {
      console.error('Refresh Closing Error:', err);
      setErrorBanner(`Gagal sinkronisasi Data Closing dari Firebase: ${err?.message || String(err)}`);
    } finally {
      setIsClosingRefreshing(false);
    }
  };

  // Load custom CSV file (supports 5MB - 800MB via 2MB streaming chunks, deletes old Firebase data & syncs new data)
  const handleFileUpload = async (file: File) => {
    setErrorBanner(null);
    setIsLoading(true);
    const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
    setActiveFileName(`${file.name} (${sizeMb} MB)`);
    setParseProgress({
      loadedRows: 0,
      rawRowsRead: 0,
      bytesRead: 0,
      totalBytes: file.size,
      percent: 1,
      status: 'parsing'
    });

    try {
      const results = await parseCsvFile(
        file,
        dpsMaster,
        depoMaster,
        adminMode,
        (prog) => setParseProgress(prog),
        { mode: 'auto' }
      );

      if (results.length === 0) {
        throw new Error(
          'Tidak ditemukan baris order yang valid. Pastikan kolom CSV memiliki Tanggal / IDH #PO / Principal.'
        );
      }

      setOrders(results);
      setSelectedRowIds(new Set());
      setLocalFollowedOrderIds(new Set());
      try {
        localStorage.removeItem('idh_followed_orders_v1');
      } catch (e) {
        // ignore
      }
      setFilter((prev) => ({ ...prev, followUpFilter: 'all', dateFilter: '', startDate: '', endDate: '' }));

      setParseProgress({
        loadedRows: results.length,
        percent: 10,
        status: 'syncing'
      });

      await syncAllOrdersToFirestore(results, `${file.name} (${sizeMb} MB)`, (synced, total) => {
        const pct = total > 0 ? Math.min(99, Math.round((synced / total) * 100)) : 100;
        setParseProgress({
          loadedRows: synced,
          percent: pct,
          status: 'syncing'
        });
      });

      const blankCount = results.filter((r) => r.isStatusBlank).length;
      showToast(
        `Sukses memproses file ${sizeMb} MB! ${results.length.toLocaleString(
          'id-ID'
        )} ORDERAN PO IDH (${blankCount.toLocaleString('id-ID')} Status OPEN) tersinkron ke sistem & Firebase.`
      );
    } catch (err: any) {
      console.error('CSV Upload Error:', err);
      setErrorBanner(`Gagal memproses file CSV (${file.name}): ${err.message || 'Format CSV tidak sesuai'}`);
    } finally {
      setIsLoading(false);
      setParseProgress(null);
    }
  };

  // Load sample data bundled in public/assets
  const handleLoadSample = async () => {
    setErrorBanner(null);
    setIsLoading(true);
    const sampleName = 'order-IDH.csv (Sampel Sistem)';
    setActiveFileName(sampleName);
    setParseProgress({ loadedRows: 0, percent: 5, status: 'parsing' });

    try {
      let sampleUrl = '/assets/sample-order-idh.csv';
      try {
        const checkLarge = await fetch('/assets/aistudio/order-IDH_01-20_10__7bfb880f.csv', { method: 'HEAD' });
        if (checkLarge.ok) {
          sampleUrl = '/assets/aistudio/order-IDH_01-20_10__7bfb880f.csv';
        }
      } catch (e) {
        // use default sample
      }

      const results = await parseCsvFile(
        sampleUrl,
        dpsMaster,
        depoMaster,
        adminMode,
        (prog) => setParseProgress(prog),
        { mode: 'auto' }
      );
      setOrders(results);
      setSelectedRowIds(new Set());
      setLocalFollowedOrderIds(new Set());
      try {
        localStorage.removeItem('idh_followed_orders_v1');
      } catch (e) {
        // ignore
      }
      setFilter((prev) => ({ ...prev, followUpFilter: 'all', dateFilter: '', startDate: '', endDate: '' }));

      setParseProgress({
        loadedRows: results.length,
        percent: 15,
        status: 'syncing'
      });
      await syncAllOrdersToFirestore(results, sampleName, (synced, total) => {
        const pct = total > 0 ? Math.min(99, Math.round((synced / total) * 100)) : 100;
        setParseProgress({
          loadedRows: synced,
          percent: pct,
          status: 'syncing'
        });
      });

      const blankCount = results.filter((r) => r.isStatusBlank).length;
      showToast(
        `Berhasil memuat & sinkron ${results.length.toLocaleString(
          'id-ID'
        )} baris ke Firebase (${blankCount.toLocaleString('id-ID')} Status OPEN).`
      );
    } catch (err: any) {
      console.error(err);
      setErrorBanner(`Gagal memuat sampel CSV: ${err.message || 'File tidak ditemukan'}`);
    } finally {
      setIsLoading(false);
      setParseProgress(null);
    }
  };

  // Upload Retur & Tukar CSV file (supports 100MB - 500MB via streaming filter, deletes old Firebase data & syncs new data)
  const handleUploadReturCsv = async (file: File) => {
    setErrorBanner(null);
    setIsReturLoading(true);
    const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
    const displayFileName = `${file.name} (${sizeMb} MB)`;
    setActiveReturFileName(displayFileName);
    setReturProgress({
      loadedRows: 0,
      rawRowsRead: 0,
      bytesRead: 0,
      totalBytes: file.size,
      percent: 2,
      status: 'parsing'
    });

    try {
      const parsed = await parseReturCsvFile(
        file,
        dpsMaster,
        depoMaster,
        adminMode,
        false,
        (prog) => setReturProgress(prog)
      );
      setReturRows(parsed);
      setLocalFollowedReturIds(new Set());
      try {
        localStorage.removeItem('idh_followed_retur_v1');
      } catch (e) {
        // ignore
      }
      await syncAllReturToFirestore(parsed, displayFileName);
      showToast(
        `Berhasil memproses CSV Retur (${sizeMb} MB): ditemukan ${parsed.length.toLocaleString(
          'id-ID'
        )} pengajuan Belum dikonfirmasi & tersinkron ke Firebase!`
      );
    } catch (err: any) {
      console.error('Retur CSV Upload Error:', err);
      setErrorBanner(`Gagal membaca CSV Retur (${file.name}): ${err.message || 'Format tidak sesuai'}`);
    } finally {
      setIsReturLoading(false);
      setReturProgress(null);
    }
  };

  // Reset / Upload New Retur CSV File: delete old Retur data from Firebase & IndexedDB and open Retur upload screen
  const handleResetReturData = async () => {
    setErrorBanner(null);
    setActiveTab('retur');
    setReturRows([]);
    setActiveReturFileName('');
    setReturProgress(null);
    setLocalFollowedReturIds(new Set());
    try {
      localStorage.removeItem('idh_followed_retur_v1');
    } catch (e) {
      // ignore
    }

    try {
      await clearAllReturInFirestore();
      showToast('Data Retur & Tukar lama dihapus dari sistem & Firebase. Silakan upload file CSV Retur baru.');
    } catch (e) {
      console.warn('Clear old Firestore retur error:', e);
    }
  };

  // Reset / Upload New CSV File: delete old data from Firebase & IndexedDB and open upload screen
  const handleResetData = async () => {
    setErrorBanner(null);
    setActiveTab('transaksi');
    setOrders([]);
    setActiveFileName('');
    setSelectedRowIds(new Set());
    setParseProgress(null);
    setLocalFollowedOrderIds(new Set());
    try {
      localStorage.removeItem('idh_followed_orders_v1');
    } catch (e) {
      // ignore
    }

    try {
      await clearAllUploadedOrdersInFirestore();
      showToast('Data lama dihapus dari sistem & Firebase. Silakan upload file CSV baru.');
    } catch (e) {
      console.warn('Clear old Firestore orders error:', e);
    }
  };

  // Distinct lists for dropdowns
  const distinctDates = useMemo(() => {
    const set = new Set<string>();
    for (let i = 0; i < orders.length; i++) {
      const d = orders[i].tglPoIdh;
      if (d && d !== '-') set.add(d);
    }
    return Array.from(set).sort();
  }, [orders]);

  const distinctPrincipals = useMemo(() => {
    const set = new Set<string>();
    for (let i = 0; i < orders.length; i++) {
      const p = orders[i].principal;
      if (p && p !== '-') set.add(p);
    }
    return Array.from(set).sort();
  }, [orders]);

  const distinctTitikKirim = useMemo(() => {
    const set = new Set<string>();
    for (let i = 0; i < orders.length; i++) {
      const tk = orders[i].titikKirim;
      if (tk) set.add(tk);
    }
    return Array.from(set).sort();
  }, [orders]);

  const distinctAdmins = useMemo(() => {
    const set = new Set<string>();
    for (let i = 0; i < orders.length; i++) {
      const adm = orders[i].admint;
      if (adm && adm !== '-') set.add(adm);
    }
    return Array.from(set).sort();
  }, [orders]);

  // Orders scoped to active Status Produk tab (so Follow-Up WA tab counts match the active Status tab)
  const statusScopedOrders = useMemo(() => {
    return orders.filter((row) => {
      if (filter.statusFilter === 'blank_only' && !row.isStatusBlank) return false;
      if (filter.statusFilter === 'confirmed' && row.statusProduk.toLowerCase() !== 'confirmed') return false;
      if (filter.statusFilter === 'canceled' && row.statusProduk.toLowerCase() !== 'canceled') return false;
      return true;
    });
  }, [orders, filter.statusFilter]);

  // Counts of followed-up vs unfollowed orders within the active status scope
  const orderFollowUpStats = useMemo(
    () => countFollowUpStats(statusScopedOrders, (r) => r.rowId, followUpMap),
    [statusScopedOrders, followUpMap]
  );

  // Filtered rows (including Calendar Date Range TGL PO filter + Follow-Up WA filter + Oldest -> Newest sorting)
  const filteredOrders = useMemo(() => {
    const query = filter.searchQuery.toLowerCase().trim();
    const followUpMode = filter.followUpFilter || 'all';

    const matched = statusScopedOrders.filter((row) => {
      if (!matchesFollowUpFilter(row.rowId, followUpMap, followUpMode)) return false;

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

      if (query) {
        const matchPo = (row.noPoIdh || '').toLowerCase().includes(query);
        const matchCust = (row.namaPelanggan || '').toLowerCase().includes(query);
        const matchProdOk = (row.prodOk || '').toLowerCase().includes(query);
        const matchPrinc = (row.principal || '').toLowerCase().includes(query);
        const matchTitik = (row.titikKirim || '').toLowerCase().includes(query);
        const matchAdmin = (row.admint || '').toLowerCase().includes(query);
        const matchTgl = (row.tglPoIdh || '').toLowerCase().includes(query);

        if (
          !matchPo &&
          !matchCust &&
          !matchProdOk &&
          !matchPrinc &&
          !matchTitik &&
          !matchAdmin &&
          !matchTgl
        ) {
          return false;
        }
      }

      return true;
    });

    return sortOrderRowsByDate(matched, filter.sortOrder || 'asc');
  }, [statusScopedOrders, filter, followUpMap]);

  // Selection handlers
  const handleToggleSelectRow = (id: string) => {
    setSelectedRowIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const handleToggleSelectAll = (pageRowIds: string[], forceSelectOnlyThese?: boolean) => {
    if (forceSelectOnlyThese) {
      setSelectedRowIds(new Set(pageRowIds));
      return;
    }
    setSelectedRowIds((prev) => {
      const allPageSelected =
        pageRowIds.length > 0 && pageRowIds.every((id) => prev.has(id));
      if (allPageSelected) {
        return new Set();
      }
      // Only select the rows on the active page and page number
      return new Set(pageRowIds);
    });
  };

  // WhatsApp Batch Copy (ALL filtered orders without 50 limit!) & mark as Followed-Up WA
  const handleBatchCopyWhatsApp = async () => {
    if (filteredOrders.length === 0) {
      setErrorBanner('Tidak ada data ORDERAN PO IDH yang tersedia untuk disalin.');
      return;
    }

    handleMarkOrdersFollowedUp(filteredOrders);
    setPreviewModalState({
      isOpen: true,
      rows: filteredOrders,
      mode: 'batch'
    });
  };

  const handleCopySelectedWhatsApp = () => {
    const selectedList = orders.filter((r) => selectedRowIds.has(r.rowId));
    if (selectedList.length === 0) return;

    handleMarkOrdersFollowedUp(selectedList);
    setPreviewModalState({
      isOpen: true,
      rows: selectedList,
      mode: 'batch'
    });
  };

  const handlePreviewSingleRow = (row: ProcessedOrderRow) => {
    setPreviewModalState({
      isOpen: true,
      rows: [row],
      mode: 'single'
    });
  };

  // Export processed data to clean CSV using chunked Blob (supports 100,000+ rows without memory error)
  const handleExportCsv = () => {
    if (filteredOrders.length === 0) {
      setErrorBanner('Tidak ada data yang dapat diekspor.');
      return;
    }

    try {
      const blob = buildLargeOrdersCsvBlob(filteredOrders);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Order_PO_IDH_${filter.dateFilter || 'Semua_Tgl'}_${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      showToast(`Berhasil export ${filteredOrders.length.toLocaleString('id-ID')} ORDERAN PO IDH ke CSV!`);
    } catch (err: any) {
      setErrorBanner(`Gagal mengekspor CSV: ${err.message || String(err)}`);
    }
  };

  // Auth & User management handlers
  const handleLoginSuccess = async (session: AppUserSession, matchedRecord: AppUserRecord) => {
    setCurrentUser(session);
    saveStoredSession(session);
    const defaultTab: MainTabKey = canAccessMenu(session, 'dashboard')
      ? 'dashboard'
      : canAccessMenu(session, 'transaksi')
      ? 'transaksi'
      : canAccessMenu(session, 'closing')
      ? 'closing'
      : canAccessMenu(session, 'retur')
      ? 'retur'
      : canManageUsers(session)
      ? 'users'
      : 'dashboard';
    setActiveTab(defaultTab);
    showToast(`Selamat datang, ${session.fullName}!`);
    try {
      const updated = await updateAppUserLastLogin(matchedRecord);
      setAppUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
    } catch {
      // non-blocking lastLogin update
    }
  };

  const handleLogout = () => {
    setCurrentUser(null);
    saveStoredSession(null);
    setIsFollowUpModalOpen(false);
    setIsMasterModalOpen(false);
    setIsPullClosingModalOpen(false);
    setIsGeminiDrawerOpen(false);
    showToast('Anda telah keluar dari aplikasi.');
  };

  const handleSaveAppUser = async (user: AppUserRecord) => {
    await saveAppUserToFirestore(user);
    setAppUsers((prev) =>
      [...prev.filter((u) => u.id !== user.id), user].sort((a, b) =>
        a.username.localeCompare(b.username, 'id-ID')
      )
    );
    if (currentUser && currentUser.id === user.id) {
      const refreshed = toUserSession(user);
      setCurrentUser(refreshed);
      saveStoredSession(refreshed);
    }
  };

  const handleDeleteAppUser = async (userId: string) => {
    await deleteAppUserFromFirestore(userId);
    setAppUsers((prev) => prev.filter((u) => u.id !== userId));
  };

  // Extract & apply orders directly from accumulated Data Closing IDH into Daftar Transaksi
  const handleApplyOrdersFromClosing = async (
    extractedRows: ProcessedOrderRow[],
    importMode: 'replace' | 'merge',
    scopeMode: 'open_only' | 'all',
    summary: ClosingToOrdersSummary
  ) => {
    if (!extractedRows || extractedRows.length === 0) return;

    setSwitchingPageLabel('Memuat Data dari Closing IDH');
    setIsPageSwitching(true);
    setErrorBanner(null);

    try {
      let finalRows: ProcessedOrderRow[] = extractedRows;
      if (importMode === 'merge' && orders.length > 0) {
        const seen = new Set<string>();
        const merged: ProcessedOrderRow[] = [];
        for (const r of orders) {
          const key = `${r.noPoIdh}|${r.principal}|${r.statusProduk}|${r.tglPoIdh}|${r.titikKirim}`;
          if (!seen.has(key)) {
            seen.add(key);
            merged.push(r);
          }
        }
        for (const r of extractedRows) {
          const key = `${r.noPoIdh}|${r.principal}|${r.statusProduk}|${r.tglPoIdh}|${r.titikKirim}`;
          if (!seen.has(key)) {
            seen.add(key);
            merged.push(r);
          }
        }
        finalRows = merged;
      }

      const sourceLabel =
        scopeMode === 'open_only'
          ? `Data Closing IDH (OPEN / Belum Dikonfirmasi • ${summary.uniqueOpenPoCount.toLocaleString('id-ID')} PO Unik)`
          : `Data Closing IDH (Semua Status • ${summary.uniqueAllPoCount.toLocaleString('id-ID')} PO Unik)`;

      setOrders(finalRows);
      setActiveFileName(importMode === 'merge' ? `${activeFileName} + ${sourceLabel}` : sourceLabel);
      setSelectedRowIds(new Set());
      setFilter((prev) => ({
        ...prev,
        statusFilter: scopeMode === 'open_only' ? 'blank_only' : 'all',
        followUpFilter: 'all',
        dateFilter: '',
        startDate: '',
        endDate: ''
      }));
      setActiveTab('transaksi');

      const openTotal = finalRows.filter((r) => r.isStatusBlank).length;
      showToast(
        `Berhasil mengambil ${extractedRows.length.toLocaleString('id-ID')} order PO dari Data Closing IDH (${openTotal.toLocaleString('id-ID')} Status OPEN siap ditindaklanjuti).`
      );

      // Persist in background to IndexedDB & Firebase so UI responds immediately
      syncAllOrdersToFirestore(finalRows, sourceLabel).catch((syncErr) => {
        console.warn('Background sync after Closing pull warning:', syncErr);
      });
    } finally {
      window.setTimeout(() => setIsPageSwitching(false), 260);
    }
  };

  if (isInitialBootLoading) {
    return (
      <LoadingOverlay
        variant="fullscreen_boot"
        title="Memuat Data IDH..."
        subtitle={bootLoadingText}
      />
    );
  }

  if (!currentUser) {
    return (
      <>
        {toastMessage && (
          <div className="fixed bottom-5 right-5 z-60 bg-[#005b64] text-white px-4 py-3 rounded-xl shadow-2xl flex items-center gap-2.5 text-xs font-semibold border border-teal-400/40 max-w-md">
            <Check className="w-4 h-4 stroke-[3] text-teal-300 shrink-0" />
            <span>{toastMessage}</span>
          </div>
        )}
        <LoginView
          users={appUsers}
          isFirebaseConnected={isFirebaseConnected}
          onLoginSuccess={handleLoginSuccess}
        />
      </>
    );
  }

  const allowUpload = canUploadData(currentUser);
  const allowClearClosing = canClearClosing(currentUser);
  const allowEditMaster = canEditMaster(currentUser);

  return (
    <div className="min-h-screen bg-[#f4f6f8] text-slate-800 flex flex-col font-sans antialiased selection:bg-[#005b64] selection:text-white">
      {/* Initial App Startup Loading Overlay */}
      {isInitialBootLoading && (
        <LoadingOverlay
          variant="fullscreen_boot"
          title="Memuat Data IDH..."
          subtitle={bootLoadingText}
        />
      )}

      {/* Toast Notification */}
      {toastMessage && (
        <div className="fixed bottom-5 right-5 z-60 bg-[#005b64] text-white px-4 py-3 rounded-xl shadow-2xl flex items-center gap-2.5 text-xs font-semibold animate-bounce border border-teal-400/40 max-w-md">
          <Check className="w-4 h-4 stroke-[3] text-teal-300 shrink-0" />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Top Navbar in IDH Teal */}
      <Navbar
        onToggleSidebar={() => setIsSidebarOpen(!isSidebarOpen)}
        isSidebarOpen={isSidebarOpen}
        totalRows={orders.length}
        blankCount={orders.filter((r) => r.isStatusBlank).length}
        followUpCount={followUpRecords.length}
        onOpenFollowUpModal={() => {
          if (canAccessMenu(currentUser, 'followup')) setIsFollowUpModalOpen(true);
        }}
        onOpenMasterModal={() => {
          if (canAccessMenu(currentUser, 'master')) setIsMasterModalOpen(true);
        }}
        onOpenUsersTab={() => handleSwitchMainTab('users')}
        onOpenGemini={() => handleOpenGemini()}
        onOpenUploadModal={() => {
          if (allowUpload) handleResetData();
        }}
        isFirebaseConnected={isFirebaseConnected}
        hasData={orders.length > 0}
        onResetData={() => {
          if (allowUpload) handleResetData();
        }}
        currentUser={currentUser}
        onLogout={handleLogout}
      />

      {/* Portal Layout: Sidebar + Main Content */}
      <div className="flex-1 flex w-full">
        {/* Left Sidebar */}
        <Sidebar
          isOpen={isSidebarOpen}
          onCloseMobile={() => setIsSidebarOpen(false)}
          activeTab={activeTab}
          onChangeTab={(tab) => {
            if (tab === 'followup') {
              if (canAccessMenu(currentUser, 'followup')) setIsFollowUpModalOpen(true);
            } else if (tab === 'master') {
              if (canAccessMenu(currentUser, 'master')) setIsMasterModalOpen(true);
            } else {
              handleSwitchMainTab(tab);
            }
          }}
          followUpCount={followUpRecords.length}
          totalOrdersCount={orders.length}
          blankCount={orders.filter((r) => r.isStatusBlank).length}
          returCount={returRows.length}
          closingCount={closingDataset.compactLines.length}
          usersCount={appUsers.length}
          adminMode={adminMode}
          onChangeAdminMode={(mode) => {
            setAdminMode(mode);
            setOrders((prev) => reapplyLookupToOrders(prev, dpsMaster, depoMaster, mode));
            setReturRows((prev) => reapplyLookupToRetur(prev, dpsMaster, depoMaster, mode));
            setClosingDataset((prev) => {
              const updated = reapplyPrincipalLookupToClosingDataset(
                prev,
                principalCatalog,
                dpsMaster,
                depoMaster,
                mode
              );
              if (updated !== prev && updated.compactLines.length > 0) {
                saveClosingToIndexedDB(updated);
              }
              return updated;
            });
          }}
          onOpenUpload={() => {
            if (allowUpload) handleResetData();
          }}
          isFirebaseConnected={isFirebaseConnected}
          onOpenMasterTab={(tab) => {
            if (!canAccessMenu(currentUser, 'master')) return;
            setMasterInitialTab(tab);
            setIsMasterModalOpen(true);
          }}
          onOpenGemini={() => handleOpenGemini()}
          currentUser={currentUser}
          onLogout={handleLogout}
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
          {/* Dismissible Error Alert Banner */}
          {errorBanner && (
            <div className="mb-4 bg-rose-50 border border-rose-300 text-rose-800 px-4 py-3 rounded-xl flex items-center justify-between gap-3 text-xs font-semibold shadow-2xs">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                <span>{errorBanner}</span>
              </div>
              <button
                onClick={() => setErrorBanner(null)}
                className="p-1 rounded hover:bg-rose-100 text-rose-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {activeTab === 'dashboard' ? (
            <DashboardView
              orders={orders}
              activeOrderFileName={activeFileName}
              returRows={returRows}
              activeReturFileName={activeReturFileName}
              closingDataset={closingDataset}
              followUpMap={followUpMap}
              followedUpReturIds={followedUpReturIds}
              onNavigateTab={(tab) => {
                if (tab === 'followup') {
                  if (canAccessMenu(currentUser, 'followup')) setIsFollowUpModalOpen(true);
                } else if (tab === 'master') {
                  if (canAccessMenu(currentUser, 'master')) setIsMasterModalOpen(true);
                } else {
                  handleSwitchMainTab(tab);
                }
              }}
              onOpenFollowUpModal={() => {
                if (canAccessMenu(currentUser, 'followup')) setIsFollowUpModalOpen(true);
              }}
              onOpenGemini={handleOpenGemini}
            />
          ) : activeTab === 'users' ? (
            <UsersManagementView
              users={appUsers}
              currentUser={currentUser}
              onSaveUser={handleSaveAppUser}
              onDeleteUser={handleDeleteAppUser}
              onShowToast={showToast}
            />
          ) : activeTab === 'closing' ? (
            <ClosingIdhView
              dataset={closingDataset}
              isLoading={isClosingLoading}
              isClearing={isClosingClearing}
              isRefreshing={isClosingRefreshing}
              progress={closingProgress}
              backgroundSyncStatus={closingBgSync}
              onUploadClosingCsv={(files) => {
                if (!allowUpload) {
                  setErrorBanner('Akun Viewer tidak memiliki izin upload CSV Closing.');
                  return;
                }
                handleUploadClosingCsv(files);
              }}
              onClearAllClosing={async () => {
                if (!allowClearClosing) {
                  setErrorBanner('Hanya Admin atau Super Admin yang dapat menghapus seluruh data Closing.');
                  return;
                }
                await handleClearAllClosing();
              }}
              onRefreshFromFirebase={handleRefreshClosingFromFirebase}
              onShowToast={showToast}
              onOpenGemini={handleOpenGemini}
            />
          ) : activeTab === 'retur' ? (
            <ReturTukarView
              returRows={returRows}
              activeReturFileName={activeReturFileName}
              isLoading={isReturLoading}
              returProgress={returProgress}
              onUploadReturCsv={(file) => {
                if (!allowUpload) {
                  setErrorBanner('Akun Viewer tidak memiliki izin upload CSV Retur.');
                  return;
                }
                handleUploadReturCsv(file);
              }}
              onResetReturData={() => {
                if (!allowUpload) {
                  setErrorBanner('Akun Viewer tidak memiliki izin mengubah data Retur.');
                  return;
                }
                handleResetReturData();
              }}
              onShowToast={showToast}
              followedUpReturIds={followedUpReturIds}
              onMarkReturFollowedUp={(rows) => {
                handleMarkReturFollowedUp(rows);
                showToast(
                  `${rows.length.toLocaleString('id-ID')} Pengajuan Retur & Tukar ditandai Sudah Follow-Up WA!`
                );
              }}
            />
          ) : orders.length === 0 ? (
            /* Upload Screen */
            <FileUpload
              onFileUpload={(file) => {
                if (!allowUpload) {
                  setErrorBanner('Akun Viewer tidak memiliki izin upload CSV.');
                  return;
                }
                handleFileUpload(file);
              }}
              onLoadSample={() => {
                if (!allowUpload) {
                  setErrorBanner('Akun Viewer tidak memiliki izin memuat data sampel.');
                  return;
                }
                handleLoadSample();
              }}
              onPullFromClosing={() => setIsPullClosingModalOpen(true)}
              closingRowCount={closingDataset.compactLines.length}
              canUpload={allowUpload}
              progress={parseProgress}
              isLoading={isLoading}
            />
          ) : (
            /* Active Transactions View */
            <div className="space-y-4">
              {/* Header Title Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 pb-2 border-b border-slate-200">
                <div>
                  <h2 className="text-xl sm:text-2xl font-black text-slate-800 tracking-tight">
                    Daftar Transaksi
                  </h2>
                  <p className="text-xs text-slate-500">
                    File Aktif:{' '}
                    <strong className="text-slate-800 font-medium">{activeFileName}</strong> •{' '}
                    <span className="text-emerald-700 font-semibold">
                      Tersinkron Penuh dengan Firebase &amp; IndexedDB ({orders.length.toLocaleString('id-ID')} ORDERAN PO IDH)
                    </span>
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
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
                  {allowUpload && (
                    <button
                      onClick={handleResetData}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold shadow-xs transition-all"
                      title="Hapus data lama dari Firebase dan upload file CSV baru"
                    >
                      <UploadCloud className="w-4 h-4" />
                      <span>Upload File CSV Baru</span>
                    </button>
                  )}
                  {allowEditMaster && (
                    <button
                      onClick={() => setIsMasterModalOpen(true)}
                      className="p-2 rounded-lg bg-white border border-slate-300 text-slate-600 hover:text-slate-900 shadow-xs"
                      title="Informasi Master PCP"
                    >
                      <Info className="w-4 h-4" />
                    </button>
                  )}
                  {canAccessMenu(currentUser, 'followup') && (
                    <button
                      onClick={() => setIsFollowUpModalOpen(true)}
                      className="p-2 rounded-lg bg-white border border-slate-300 text-amber-600 hover:text-amber-700 shadow-xs"
                      title="Riwayat Follow-Up Firebase"
                    >
                      <Flame className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>

              {/* KPI Summary Cards */}
              <StatsCards
                data={orders}
                activeFilter={filter.statusFilter}
                onSelectFilter={(newStatus) =>
                  setFilter((prev) => ({ ...prev, statusFilter: newStatus }))
                }
              />

              {/* Collapsible Filter / Export Bar with Calendar Date Range TGL PO Filter & Follow-Up WA Filter */}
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
                totalCount={orders.length}
                followUpScopeTotal={orderFollowUpStats.total}
                followedUpCount={orderFollowUpStats.followed}
                unfollowedCount={orderFollowUpStats.unfollowed}
                onBatchCopyWhatsApp={handleBatchCopyWhatsApp}
                onExportCsv={handleExportCsv}
                selectedRowsCount={selectedRowIds.size}
                onCopySelectedWhatsApp={handleCopySelectedWhatsApp}
              />

              {/* Processed Orders Table */}
              <DataTable
                rows={filteredOrders}
                selectedRowIds={selectedRowIds}
                onToggleSelectRow={handleToggleSelectRow}
                onToggleSelectAll={handleToggleSelectAll}
                onPreviewWhatsApp={handlePreviewSingleRow}
                onOpenRowDetail={handlePreviewSingleRow}
                followUpMap={followUpMap}
                onSaveToFirebase={handleSaveOrderToFirebase}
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
        </main>
      </div>

      {/* Master PCP Reference Modal */}
      <MasterPcpModal
        key={masterInitialTab}
        isOpen={isMasterModalOpen}
        onClose={() => setIsMasterModalOpen(false)}
        dpsList={dpsMaster}
        depoList={depoMaster}
        principalCatalog={principalCatalog}
        onSaveDpsList={handleSaveDpsList}
        onSaveDepoList={handleSaveDepoList}
        onSavePrincipalCatalog={handleSavePrincipalCatalog}
        onResetMaster={handleResetMaster}
        onSyncToFirestore={handleSyncMasterToFirestore}
        initialTab={masterInitialTab}
      />

      {/* Follow-Up Orders Modal (Firebase) */}
      <FollowUpModal
        isOpen={isFollowUpModalOpen}
        onClose={() => setIsFollowUpModalOpen(false)}
        records={followUpRecords}
        onShowToast={showToast}
      />

      {/* WhatsApp Preview & Copy Modal */}
      <WhatsAppPreviewModal
        isOpen={previewModalState.isOpen}
        onClose={() =>
          setPreviewModalState((prev) => ({
            ...prev,
            isOpen: false
          }))
        }
        rows={previewModalState.rows}
        mode={previewModalState.mode}
        onMarkFollowedUp={(markedRows) => {
          handleMarkOrdersFollowedUp(markedRows);
          showToast(
            `${markedRows.length.toLocaleString('id-ID')} ORDERAN PO IDH ditandai Sudah Follow-Up WA!`
          );
        }}
      />

      {/* Pull Open Orders from Data Closing IDH Modal */}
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

      {/* Gemini AI Instant Report Assistant Drawer */}
      <GeminiAssistantDrawer
        isOpen={isGeminiDrawerOpen}
        onClose={() => setIsGeminiDrawerOpen(false)}
        initialPrompt={geminiInitialPrompt}
        onConsumeInitialPrompt={() => setGeminiInitialPrompt('')}
        orders={orders}
        activeOrderFileName={activeFileName}
        returRows={returRows}
        activeReturFileName={activeReturFileName}
        closingDataset={closingDataset}
        followUpMap={followUpMap}
        followedUpReturIds={followedUpReturIds}
      />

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
