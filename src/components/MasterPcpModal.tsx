import React, { useState, useMemo } from 'react';
import {
  X,
  Search,
  Plus,
  RotateCcw,
  Image,
  Check,
  ShieldCheck,
  MapPin,
  SquarePen,
  Trash2,
  Phone,
  Building2,
  UserCheck,
  Navigation
} from 'lucide-react';
import {
  MasterPcpEntry,
  MasterDepoEntry,
  MasterPrincipalCatalogEntry
} from '../types';

interface MasterPcpModalProps {
  isOpen: boolean;
  onClose: () => void;
  dpsList: MasterPcpEntry[];
  depoList: MasterDepoEntry[];
  principalCatalog: MasterPrincipalCatalogEntry[];
  onSaveDpsList: (newList: MasterPcpEntry[]) => void;
  onSaveDepoList: (newList: MasterDepoEntry[]) => void;
  onSavePrincipalCatalog: (newList: MasterPrincipalCatalogEntry[]) => void;
  onResetMaster: () => void;
  onSyncToFirestore?: () => void;
  initialTab?: 'dps' | 'titik_kirim' | 'principal_catalog' | 'image';
  canEditMaster?: boolean;
}

export const MasterPcpModal: React.FC<MasterPcpModalProps> = ({
  isOpen,
  onClose,
  dpsList,
  depoList,
  principalCatalog,
  onSaveDpsList,
  onSaveDepoList,
  onSavePrincipalCatalog,
  onResetMaster,
  onSyncToFirestore,
  initialTab = 'dps',
  canEditMaster = true
}) => {
  const [activeTab, setActiveTab] = useState<
    'dps' | 'titik_kirim' | 'principal_catalog' | 'image'
  >(initialTab === 'image' ? 'dps' : initialTab);
  const [search, setSearch] = useState('');
  const [titikFilter, setTitikFilter] = useState('');
  const [divisiFilter, setDivisiFilter] = useState('');
  const [saveSuccessMessage, setSaveSuccessMessage] = useState('');

  // Form modal state for Tab 1: Master PCP & Admin & No HP
  const [editingPcp, setEditingPcp] = useState<MasterPcpEntry | null>(null);
  const [isAddingPcp, setIsAddingPcp] = useState(false);
  const [pcpForm, setPcpForm] = useState<{
    titikKirim: string;
    customTitikKirim: string;
    principal: string;
    customPrincipal: string;
    prdOk: string;
    customPrdOk: string;
    divisi: string;
    customDivisi: string;
    admin: string;
    nd: string;
    noHp: string;
  }>({
    titikKirim: 'DENPASAR',
    customTitikKirim: '',
    principal: '',
    customPrincipal: '',
    prdOk: '',
    customPrdOk: '',
    divisi: '',
    customDivisi: '',
    admin: '',
    nd: '',
    noHp: ''
  });

  // Form modal state for Tab 2: Master Titik Kirim
  const [editingDepo, setEditingDepo] = useState<MasterDepoEntry | null>(null);
  const [isAddingDepo, setIsAddingDepo] = useState(false);
  const [depoForm, setDepoForm] = useState<{
    titikKirim: string;
    alamat: string;
    latLong: string;
    area: string;
    admint: string;
    noHp: string;
  }>({
    titikKirim: '',
    alamat: '',
    latLong: '',
    area: '',
    admint: '',
    noHp: ''
  });

  // Form modal state for Tab 3: Master Principal Catalog
  const [editingCatalog, setEditingCatalog] = useState<MasterPrincipalCatalogEntry | null>(null);
  const [isAddingCatalog, setIsAddingCatalog] = useState(false);
  const [catalogForm, setCatalogForm] = useState<{
    principal: string;
    prdOk: string;
    divisi: string;
    nd: string;
  }>({
    principal: '',
    prdOk: '',
    divisi: '',
    nd: ''
  });

  const showToast = (msg: string) => {
    setSaveSuccessMessage(msg);
    setTimeout(() => setSaveSuccessMessage(''), 3500);
  };

  // Distinct dropdown options derived dynamically from Master Titik Kirim & Master Principal
  const titikKirimOptions = useMemo(() => {
    const set = new Set<string>();
    depoList.forEach((d) => {
      if (d.titikKirim) set.add(d.titikKirim.toUpperCase().trim());
    });
    dpsList.forEach((d) => {
      if (d.titikKirim) set.add(d.titikKirim.toUpperCase().trim());
    });
    return Array.from(set);
  }, [depoList, dpsList]);

  const principalOptions = useMemo(() => {
    const set = new Set<string>();
    principalCatalog.forEach((c) => {
      if (c.principal) set.add(c.principal.trim());
    });
    dpsList.forEach((d) => {
      if (d.principal) set.add(d.principal.trim());
    });
    return Array.from(set).sort();
  }, [principalCatalog, dpsList]);

  const prdOkOptions = useMemo(() => {
    const set = new Set<string>();
    principalCatalog.forEach((c) => {
      if (c.prdOk) set.add(c.prdOk.trim());
    });
    dpsList.forEach((d) => {
      if (d.prdOk) set.add(d.prdOk.trim());
    });
    return Array.from(set).sort();
  }, [principalCatalog, dpsList]);

  const divisiOptions = useMemo(() => {
    const set = new Set<string>();
    principalCatalog.forEach((c) => {
      if (c.divisi) set.add(c.divisi.trim());
    });
    dpsList.forEach((d) => {
      if (d.divisi) set.add(d.divisi.trim());
    });
    return Array.from(set).sort();
  }, [principalCatalog, dpsList]);

  const filteredDps = useMemo(() => {
    const q = search.toLowerCase().trim();
    return dpsList.filter((item) => {
      const tk = (item.titikKirim || 'DENPASAR').toUpperCase();
      if (titikFilter && tk !== titikFilter) return false;
      if (divisiFilter && (item.divisi || '') !== divisiFilter) return false;
      if (!q) return true;
      return (
        item.principal.toLowerCase().includes(q) ||
        item.prdOk.toLowerCase().includes(q) ||
        item.admin.toLowerCase().includes(q) ||
        tk.toLowerCase().includes(q) ||
        (item.noHp && item.noHp.toLowerCase().includes(q)) ||
        (item.divisi && item.divisi.toLowerCase().includes(q))
      );
    });
  }, [dpsList, search, titikFilter, divisiFilter]);

  const filteredCatalog = useMemo(() => {
    const q = search.toLowerCase().trim();
    return principalCatalog.filter((item) => {
      if (divisiFilter && (item.divisi || '') !== divisiFilter) return false;
      if (!q) return true;
      return (
        item.principal.toLowerCase().includes(q) ||
        item.prdOk.toLowerCase().includes(q) ||
        (item.divisi && item.divisi.toLowerCase().includes(q))
      );
    });
  }, [principalCatalog, search, divisiFilter]);

  if (!isOpen) return null;

  // Handlers for Tab 1: Master PCP & Admin & No HP
  const openAddPcpModal = () => {
    const defaultTitik = titikFilter || titikKirimOptions[0] || 'DENPASAR';
    const firstCatalog = principalCatalog[0];
    setEditingPcp(null);
    setPcpForm({
      titikKirim: defaultTitik,
      customTitikKirim: '',
      principal: firstCatalog?.principal || '',
      customPrincipal: '',
      prdOk: firstCatalog?.prdOk || '',
      customPrdOk: '',
      divisi: firstCatalog?.divisi || 'Local 1',
      customDivisi: '',
      admin: '',
      nd: firstCatalog?.nd || 'DSD',
      noHp: ''
    });
    setIsAddingPcp(true);
  };

  const openEditPcpModal = (item: MasterPcpEntry) => {
    setIsAddingPcp(false);
    setEditingPcp(item);
    setPcpForm({
      titikKirim: (item.titikKirim || 'DENPASAR').toUpperCase(),
      customTitikKirim: '',
      principal: item.principal,
      customPrincipal: '',
      prdOk: item.prdOk,
      customPrdOk: '',
      divisi: item.divisi || '',
      customDivisi: '',
      admin: item.admin || '',
      nd: item.nd || '',
      noHp: item.noHp || ''
    });
  };

  const handleSelectPrincipalInPcpForm = (val: string) => {
    if (val === '__MANUAL__') {
      setPcpForm((prev) => ({ ...prev, principal: '__MANUAL__' }));
      return;
    }
    const found = principalCatalog.find((c) => c.principal === val);
    setPcpForm((prev) => ({
      ...prev,
      principal: val,
      prdOk: found ? found.prdOk : prev.prdOk,
      divisi: found ? found.divisi : prev.divisi,
      nd: found?.nd || prev.nd
    }));
  };

  const handleSavePcpForm = (e: React.FormEvent) => {
    e.preventDefault();
    const finalTitik =
      pcpForm.titikKirim === '__MANUAL__'
        ? pcpForm.customTitikKirim.trim().toUpperCase()
        : pcpForm.titikKirim.trim().toUpperCase();
    const finalPrincipal =
      pcpForm.principal === '__MANUAL__'
        ? pcpForm.customPrincipal.trim()
        : pcpForm.principal.trim();
    const finalPrdOk =
      pcpForm.prdOk === '__MANUAL__' ? pcpForm.customPrdOk.trim() : pcpForm.prdOk.trim();
    const finalDivisi =
      pcpForm.divisi === '__MANUAL__' ? pcpForm.customDivisi.trim() : pcpForm.divisi.trim();

    if (!finalTitik || !finalPrincipal || !finalPrdOk) {
      return;
    }

    // If user typed a new Titik Kirim manually, also add it to Master Titik Kirim automatically!
    if (
      !depoList.some((d) => d.titikKirim.toUpperCase() === finalTitik)
    ) {
      const newDepo: MasterDepoEntry = {
        id: `depo_${Date.now()}`,
        titikKirim: finalTitik,
        area: finalTitik.slice(0, 3),
        admint: pcpForm.admin.trim() || '-',
        noHp: pcpForm.noHp.trim() || '',
        alamat: '-',
        latLong: '-'
      };
      onSaveDepoList([...depoList, newDepo]);
    }

    // If user typed a new Principal / Produk Ok / Divisi manually, also add/update it in Master Principal!
    if (
      !principalCatalog.some(
        (c) => c.principal.toLowerCase() === finalPrincipal.toLowerCase()
      )
    ) {
      const newCat: MasterPrincipalCatalogEntry = {
        id: `cat_${Date.now()}`,
        principal: finalPrincipal,
        prdOk: finalPrdOk,
        divisi: finalDivisi || '-',
        nd: pcpForm.nd.trim() || ''
      };
      onSavePrincipalCatalog([newCat, ...principalCatalog]);
    }

    if (editingPcp) {
      const updated = dpsList.map((item) =>
        item.id === editingPcp.id
          ? {
              ...item,
              titikKirim: finalTitik,
              principal: finalPrincipal,
              prdOk: finalPrdOk,
              divisi: finalDivisi,
              admin: pcpForm.admin.trim() || '-',
              nd: pcpForm.nd.trim(),
              noHp: pcpForm.noHp.trim()
            }
          : item
      );
      onSaveDpsList(updated);
      setEditingPcp(null);
      showToast(`Data Master PCP (${finalPrincipal} - ${finalTitik}) berhasil diperbarui!`);
    } else {
      const newEntry: MasterPcpEntry = {
        id: `dps_${Date.now()}`,
        titikKirim: finalTitik,
        principal: finalPrincipal,
        prdOk: finalPrdOk,
        divisi: finalDivisi,
        admin: pcpForm.admin.trim() || '-',
        nd: pcpForm.nd.trim(),
        noHp: pcpForm.noHp.trim()
      };
      onSaveDpsList([newEntry, ...dpsList]);
      setIsAddingPcp(false);
      showToast(`Data Master PCP baru (${finalPrincipal} - ${finalTitik}) berhasil ditambahkan!`);
    }
  };

  const handleDeletePcp = (id: string) => {
    const updated = dpsList.filter((item) => item.id !== id);
    onSaveDpsList(updated);
    showToast('Baris Master PCP berhasil dihapus.');
  };

  // Handlers for Tab 2: Halaman Data Master Titik Kirim
  const openAddDepoModal = () => {
    setEditingDepo(null);
    setDepoForm({
      titikKirim: '',
      alamat: '',
      latLong: '',
      area: '',
      admint: '',
      noHp: ''
    });
    setIsAddingDepo(true);
  };

  const openEditDepoModal = (depo: MasterDepoEntry) => {
    setIsAddingDepo(false);
    setEditingDepo(depo);
    setDepoForm({
      titikKirim: depo.titikKirim,
      alamat: depo.alamat || '',
      latLong: depo.latLong || '',
      area: depo.area || '',
      admint: depo.admint || '',
      noHp: depo.noHp || ''
    });
  };

  const handleSaveDepoForm = (e: React.FormEvent) => {
    e.preventDefault();
    const tk = depoForm.titikKirim.trim().toUpperCase();
    if (!tk) return;

    if (editingDepo) {
      const oldTk = editingDepo.titikKirim.toUpperCase();
      const updated = depoList.map((d) =>
        (d.id && d.id === editingDepo.id) || d.titikKirim === editingDepo.titikKirim
          ? {
              ...d,
              titikKirim: tk,
              alamat: depoForm.alamat.trim(),
              latLong: depoForm.latLong.trim(),
              area: depoForm.area.trim() || tk.slice(0, 3),
              admint: depoForm.admint.trim() || '-',
              noHp: depoForm.noHp.trim()
            }
          : d
      );
      onSaveDepoList(updated);

      // Also update any dpsList rows that used the old Titik Kirim name
      if (oldTk !== tk) {
        onSaveDpsList(
          dpsList.map((item) =>
            (item.titikKirim || 'DENPASAR').toUpperCase() === oldTk
              ? { ...item, titikKirim: tk }
              : item
          )
        );
      }
      setEditingDepo(null);
      showToast(`Master Titik Kirim "${tk}" berhasil diperbarui & muncul di pilihan dropdown!`);
    } else {
      const newDepo: MasterDepoEntry = {
        id: `depo_${Date.now()}`,
        titikKirim: tk,
        alamat: depoForm.alamat.trim() || '-',
        latLong: depoForm.latLong.trim() || '-',
        area: depoForm.area.trim() || tk.slice(0, 3),
        admint: depoForm.admint.trim() || '-',
        noHp: depoForm.noHp.trim()
      };
      onSaveDepoList([...depoList, newDepo]);
      setIsAddingDepo(false);
      showToast(`Master Titik Kirim "${tk}" berhasil ditambahkan & otomatis masuk ke dropdown!`);
    }
  };

  const handleDeleteDepo = (titikKirim: string) => {
    const updated = depoList.filter((d) => d.titikKirim !== titikKirim);
    onSaveDepoList(updated);
    showToast(`Titik Kirim ${titikKirim} dihapus.`);
  };

  // Handlers for Tab 3: Halaman Data Master Principal
  const openAddCatalogModal = () => {
    setEditingCatalog(null);
    setCatalogForm({
      principal: '',
      prdOk: '',
      divisi: 'Local 1',
      nd: 'DSD'
    });
    setIsAddingCatalog(true);
  };

  const openEditCatalogModal = (cat: MasterPrincipalCatalogEntry) => {
    setIsAddingCatalog(false);
    setEditingCatalog(cat);
    setCatalogForm({
      principal: cat.principal,
      prdOk: cat.prdOk,
      divisi: cat.divisi || '',
      nd: cat.nd || ''
    });
  };

  const handleSaveCatalogForm = (e: React.FormEvent) => {
    e.preventDefault();
    const princ = catalogForm.principal.trim();
    const prdOk = catalogForm.prdOk.trim();
    const divisi = catalogForm.divisi.trim();
    const nd = catalogForm.nd.trim();
    if (!princ || !prdOk) return;

    if (editingCatalog) {
      const oldPrincipal = editingCatalog.principal;
      const updated = principalCatalog.map((c) =>
        c.id === editingCatalog.id
          ? {
              ...c,
              principal: princ,
              prdOk,
              divisi,
              nd
            }
          : c
      );
      onSavePrincipalCatalog(updated);

      // Propagate Principal / ProdOk / Divisi changes to all matching rows in Master PCP & Depo
      const updatedDps = dpsList.map((d) =>
        d.principal.toLowerCase() === oldPrincipal.toLowerCase()
          ? {
              ...d,
              principal: princ,
              prdOk,
              divisi: divisi || d.divisi,
              nd: nd || d.nd
            }
          : d
      );
      onSaveDpsList(updatedDps);
      setEditingCatalog(null);
      showToast(
        `Data Master Principal "${princ}" (${prdOk}) berhasil diperbarui & tersinkron ke dropdown!`
      );
    } else {
      const newCat: MasterPrincipalCatalogEntry = {
        id: `cat_${Date.now()}`,
        principal: princ,
        prdOk,
        divisi,
        nd
      };
      onSavePrincipalCatalog([newCat, ...principalCatalog]);
      setIsAddingCatalog(false);
      showToast(
        `Master Principal baru "${princ}" (${prdOk}) berhasil disimpan & muncul di dropdown!`
      );
    }
  };

  const handleDeleteCatalog = (id: string) => {
    const updated = principalCatalog.filter((c) => c.id !== id);
    onSavePrincipalCatalog(updated);
    showToast('Data Master Principal dihapus.');
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/80 backdrop-blur-sm animate-fade-in">
      <div className="bg-slate-900 border border-slate-700/80 rounded-2xl w-full max-w-6xl max-h-[94vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-800 flex items-center justify-between bg-slate-950/60">
          <div>
            <h3 className="text-base sm:text-lg font-bold text-white flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-emerald-400" />
              <span>Manajemen Data Master PCP &amp; DEPO, Master Titik Kirim &amp; Master Principal</span>
            </h3>
            <p className="text-xs text-slate-400">
              Kelola Titik Kirim, Nama Principal, Produk Ok, Divisi, Nama Admin &amp; Nomor HP WhatsApp Admin secara terpusat
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="px-6 py-3 border-b border-slate-800 bg-slate-900 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5 bg-slate-800/90 p-1 rounded-xl text-xs font-semibold">
            <button
              onClick={() => setActiveTab('dps')}
              className={`px-3 py-2 rounded-lg transition-all flex items-center gap-1.5 ${
                activeTab === 'dps'
                  ? 'bg-emerald-600 text-white shadow-sm font-bold'
                  : 'text-slate-300 hover:text-white hover:bg-slate-700/50'
              }`}
            >
              <UserCheck className="w-3.5 h-3.5" />
              <span>1. Master PCP, Admin &amp; No HP ({dpsList.length})</span>
            </button>

            <button
              onClick={() => setActiveTab('titik_kirim')}
              className={`px-3 py-2 rounded-lg transition-all flex items-center gap-1.5 ${
                activeTab === 'titik_kirim'
                  ? 'bg-emerald-600 text-white shadow-sm font-bold'
                  : 'text-slate-300 hover:text-white hover:bg-slate-700/50'
              }`}
            >
              <MapPin className="w-3.5 h-3.5" />
              <span>2. Data Master Titik Kirim ({depoList.length})</span>
            </button>

            <button
              onClick={() => setActiveTab('principal_catalog')}
              className={`px-3 py-2 rounded-lg transition-all flex items-center gap-1.5 ${
                activeTab === 'principal_catalog'
                  ? 'bg-emerald-600 text-white shadow-sm font-bold'
                  : 'text-slate-300 hover:text-white hover:bg-slate-700/50'
              }`}
            >
              <Building2 className="w-3.5 h-3.5" />
              <span>3. Data Master Principal ({principalCatalog.length})</span>
            </button>

            <button
              onClick={() => setActiveTab('image')}
              className={`px-3 py-2 rounded-lg transition-all flex items-center gap-1.5 ${
                activeTab === 'image'
                  ? 'bg-emerald-600 text-white shadow-sm font-bold'
                  : 'text-slate-300 hover:text-white hover:bg-slate-700/50'
              }`}
            >
              <Image className="w-3.5 h-3.5" />
              <span>Referensi Tabel</span>
            </button>
          </div>

          {/* Action button per tab */}
          <div className="flex items-center gap-2">
            {canEditMaster && activeTab === 'dps' && (
              <button
                onClick={openAddPcpModal}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-sm transition-all"
              >
                <Plus className="w-4 h-4" />
                <span>Tambah Pemetaan PCP &amp; Admin</span>
              </button>
            )}
            {canEditMaster && activeTab === 'titik_kirim' && (
              <button
                onClick={openAddDepoModal}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-sm transition-all"
              >
                <Plus className="w-4 h-4" />
                <span>Tambah Master Titik Kirim Baru</span>
              </button>
            )}
            {canEditMaster && activeTab === 'principal_catalog' && (
              <button
                onClick={openAddCatalogModal}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-sm transition-all"
              >
                <Plus className="w-4 h-4" />
                <span>Tambah Master Principal Baru</span>
              </button>
            )}
          </div>
        </div>

        {/* Sub-bar filters for Tab 1 & Tab 3 */}
        {(activeTab === 'dps' || activeTab === 'principal_catalog') && (
          <div className="px-6 py-2.5 bg-slate-900/90 border-b border-slate-800 flex flex-wrap items-center gap-3 text-xs">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari Nama Principal, Produk Ok, Divisi, Nama Admin, atau Nomor HP..."
                className="w-full bg-slate-800 border border-slate-700 rounded-lg pl-9 pr-3 py-1.5 text-xs text-white placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-emerald-500"
              />
            </div>

            {activeTab === 'dps' && (
              <div className="flex items-center gap-2">
                <span className="text-slate-400 font-semibold">Titik Kirim:</span>
                <select
                  value={titikFilter}
                  onChange={(e) => setTitikFilter(e.target.value)}
                  className="bg-slate-800 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white font-semibold focus:outline-none focus:ring-1 focus:ring-emerald-500"
                >
                  <option value="">Semua Titik Kirim ({titikKirimOptions.length})</option>
                  {titikKirimOptions.map((tk) => (
                    <option key={tk} value={tk}>
                      {tk}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="flex items-center gap-2">
              <span className="text-slate-400 font-semibold">Divisi:</span>
              <select
                value={divisiFilter}
                onChange={(e) => setDivisiFilter(e.target.value)}
                className="bg-slate-800 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white font-semibold focus:outline-none focus:ring-1 focus:ring-emerald-500"
              >
                <option value="">Semua Divisi ({divisiOptions.length})</option>
                {divisiOptions.map((div) => (
                  <option key={div} value={div}>
                    {div}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        {/* Content Body */}
        <div className="p-6 overflow-y-auto flex-1">
          {saveSuccessMessage && (
            <div className="mb-4 p-3 rounded-lg bg-emerald-950 border border-emerald-500/40 text-emerald-300 text-xs flex items-center gap-2">
              <Check className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>{saveSuccessMessage}</span>
            </div>
          )}

          {/* TAB 1: MASTER PCP, ADMIN & NO HP */}
          {activeTab === 'dps' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                <span>
                  Menampilkan <strong className="text-white">{filteredDps.length}</strong> dari{' '}
                  <strong className="text-emerald-400">{dpsList.length}</strong> baris pemetaan
                  (Titik Kirim + Principal → Produk Ok, Divisi, Nama Admin &amp; Nomor HP WA Admin)
                </span>
                <span className="text-[11px] text-amber-300">
                  Klik tombol <strong>Edit</strong> pada baris mana saja untuk mengubah Titik Kirim, Principal, Produk Ok, Divisi, Admin, atau Nomor HP
                </span>
              </div>

              <div className="overflow-x-auto border border-slate-800 rounded-xl max-h-[55vh]">
                <table className="w-full text-left text-xs text-slate-300 divide-y divide-slate-800">
                  <thead className="bg-slate-950 text-[11px] font-bold uppercase text-slate-400 sticky top-0 z-10">
                    <tr>
                      <th className="py-3 px-3">Titik Kirim</th>
                      <th className="py-3 px-3">Nama Principal</th>
                      <th className="py-3 px-3">Produk Ok</th>
                      <th className="py-3 px-3">Divisi</th>
                      <th className="py-3 px-3">Nama Admin</th>
                      <th className="py-3 px-3">ND</th>
                      <th className="py-3 px-3">Nomor HP (WA Admin)</th>
                      <th className="py-3 px-3 text-right">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60 font-sans">
                    {filteredDps.map((item) => (
                      <tr key={item.id} className="hover:bg-slate-800/50">
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span className="px-2 py-0.5 rounded bg-teal-950 text-teal-300 border border-teal-700/60 font-bold text-[10px]">
                            {item.titikKirim || 'DENPASAR'}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 font-semibold text-white">{item.principal}</td>
                        <td className="py-2.5 px-3 text-emerald-300 font-mono font-bold">
                          {item.prdOk}
                        </td>
                        <td className="py-2.5 px-3 text-slate-300">{item.divisi || '-'}</td>
                        <td className="py-2.5 px-3 text-indigo-300 font-semibold">{item.admin}</td>
                        <td className="py-2.5 px-3 text-slate-400 font-mono">{item.nd || '-'}</td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          {item.noHp ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-950/80 text-emerald-300 border border-emerald-700/50 font-mono text-[11px]">
                              <Phone className="w-3 h-3 text-emerald-400" />
                              {item.noHp}
                            </span>
                          ) : (
                            <span className="text-slate-500">-</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          {canEditMaster ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => openEditPcpModal(item)}
                                className="px-2.5 py-1 rounded bg-slate-800 hover:bg-emerald-600 text-slate-200 hover:text-white text-[11px] font-semibold flex items-center gap-1 transition-colors"
                              >
                                <SquarePen className="w-3 h-3" />
                                <span>Edit</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeletePcp(item.id)}
                                className="p-1 rounded bg-slate-800 hover:bg-rose-600 text-rose-400 hover:text-white transition-colors"
                                title="Hapus"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ) : (
                            <span className="text-[10px] text-slate-500">Hanya baca</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 2: HALAMAN DATA MASTER TITIK KIRIM */}
          {activeTab === 'titik_kirim' && (
            <div className="space-y-4">
              <div className="p-3.5 bg-teal-950/40 border border-teal-500/30 rounded-xl text-xs text-teal-200 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <strong className="text-white block mb-0.5">
                    Halaman Data Master Titik Kirim (Depo)
                  </strong>
                  Berisi Nama Titik Kirim, Alamat Lengkap, Titik Koordinat (Long / Lat), Admin Default, dan Nomor HP. Data yang ditambahkan atau diedit di halaman ini otomatis tersimpan dan muncul pada pilihan Dropdown Titik Kirim.
                </div>
              </div>

              <div className="overflow-x-auto border border-slate-800 rounded-xl">
                <table className="w-full text-left text-xs text-slate-300 divide-y divide-slate-800">
                  <thead className="bg-slate-950 text-[11px] font-bold uppercase text-slate-400">
                    <tr>
                      <th className="py-3 px-4">Nama Titik Kirim</th>
                      <th className="py-3 px-4">Kode Area</th>
                      <th className="py-3 px-4">Alamat</th>
                      <th className="py-3 px-4">Long / Lat</th>
                      <th className="py-3 px-4">Admin Default</th>
                      <th className="py-3 px-4">Nomor HP Admin</th>
                      <th className="py-3 px-4 text-right">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {depoList.map((depo) => (
                      <tr key={depo.id || depo.titikKirim} className="hover:bg-slate-800/40">
                        <td className="py-3 px-4 font-bold text-white whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            <MapPin className="w-4 h-4 text-teal-400 shrink-0" />
                            <span>{depo.titikKirim}</span>
                          </div>
                        </td>
                        <td className="py-3 px-4 font-mono text-slate-400 font-semibold">
                          {depo.area || '-'}
                        </td>
                        <td className="py-3 px-4 text-slate-200 max-w-xs">
                          {depo.alamat || '-'}
                        </td>
                        <td className="py-3 px-4 font-mono text-amber-300 text-[11px] whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <Navigation className="w-3 h-3 text-amber-400" />
                            <span>{depo.latLong || '-'}</span>
                          </div>
                        </td>
                        <td className="py-3 px-4 font-semibold text-indigo-300">
                          {depo.admint || '-'}
                        </td>
                        <td className="py-3 px-4 font-mono text-emerald-300 whitespace-nowrap">
                          {depo.noHp || '-'}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          {canEditMaster ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => openEditDepoModal(depo)}
                                className="px-2.5 py-1 rounded bg-slate-800 hover:bg-emerald-600 text-slate-200 hover:text-white text-[11px] font-semibold flex items-center gap-1 transition-colors"
                              >
                                <SquarePen className="w-3 h-3" />
                                <span>Edit</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteDepo(depo.titikKirim)}
                                className="p-1 rounded bg-slate-800 hover:bg-rose-600 text-rose-400 hover:text-white transition-colors"
                                title="Hapus Titik Kirim"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ) : (
                            <span className="text-[10px] text-slate-500">Hanya baca</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 3: HALAMAN DATA MASTER PRINCIPAL */}
          {activeTab === 'principal_catalog' && (
            <div className="space-y-4">
              <div className="p-3.5 bg-indigo-950/40 border border-indigo-500/30 rounded-xl text-xs text-indigo-200">
                <strong className="text-white block mb-0.5">
                  Halaman Data Master Principal (Katalog Principal, Produk Ok &amp; Divisi)
                </strong>
                Berisi daftar master Nama Principal, Nama Produk Ok, dan Nama Divisi. Setiap data yang ditambahkan atau diedit di halaman ini otomatis tersimpan dan muncul pada pilihan Dropdown di halaman Master PCP &amp; Depo.
              </div>

              <div className="overflow-x-auto border border-slate-800 rounded-xl max-h-[55vh]">
                <table className="w-full text-left text-xs text-slate-300 divide-y divide-slate-800">
                  <thead className="bg-slate-950 text-[11px] font-bold uppercase text-slate-400 sticky top-0 z-10">
                    <tr>
                      <th className="py-3 px-4">Nama Principal</th>
                      <th className="py-3 px-4">Nama Produk Ok (Prod_Ok)</th>
                      <th className="py-3 px-4">Nama Divisi</th>
                      <th className="py-3 px-4">ND</th>
                      <th className="py-3 px-4 text-right">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {filteredCatalog.map((cat) => (
                      <tr key={cat.id} className="hover:bg-slate-800/40">
                        <td className="py-2.5 px-4 font-bold text-white">{cat.principal}</td>
                        <td className="py-2.5 px-4 font-mono font-bold text-emerald-300">
                          {cat.prdOk}
                        </td>
                        <td className="py-2.5 px-4 text-slate-300">{cat.divisi || '-'}</td>
                        <td className="py-2.5 px-4 font-mono text-slate-400">{cat.nd || '-'}</td>
                        <td className="py-2.5 px-4 text-right whitespace-nowrap">
                          {canEditMaster ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => openEditCatalogModal(cat)}
                                className="px-2.5 py-1 rounded bg-slate-800 hover:bg-emerald-600 text-slate-200 hover:text-white text-[11px] font-semibold flex items-center gap-1 transition-colors"
                              >
                                <SquarePen className="w-3 h-3" />
                                <span>Edit</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteCatalog(cat.id)}
                                className="p-1 rounded bg-slate-800 hover:bg-rose-600 text-rose-400 hover:text-white transition-colors"
                                title="Hapus Master Principal"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ) : (
                            <span className="text-[10px] text-slate-500">Hanya baca</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 4: PRIVACY NOTICE (Public contact screenshot removed) */}
          {activeTab === 'image' && (
            <div className="p-8 border border-slate-800 rounded-xl bg-slate-950/60 text-center space-y-2">
              <Image className="w-8 h-8 mx-auto text-slate-500" />
              <p className="text-sm font-bold text-white">
                Gambar Referensi Kontak Publik Telah Dihapus Demi Keamanan Data
              </p>
              <p className="text-xs text-slate-400 max-w-lg mx-auto leading-relaxed">
                Untuk mencegah kebocoran nomor kontak admin internal pada aset statis publik, tangkapan layar Master PCP tidak lagi disajikan dari folder publik. Gunakan Tab 1–3 untuk mengelola data master terproteksi.
              </p>
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="px-6 py-4 border-t border-slate-800 bg-slate-950/60 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {canEditMaster && (
              <button
                type="button"
                onClick={() => {
                  onResetMaster();
                  showToast('Data Master dikembalikan ke data awal fiktif bawaan.');
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 hover:text-amber-300 transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset ke Master Bawaan</span>
              </button>
            )}

            {canEditMaster && onSyncToFirestore && (
              <button
                type="button"
                onClick={onSyncToFirestore}
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-amber-950/70 hover:bg-amber-900 border border-amber-500/50 text-xs text-amber-300 font-bold transition-all"
              >
                <span>Sinkronkan Semua Master ke Server</span>
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-bold text-white transition-all"
          >
            Selesai &amp; Tutup
          </button>
        </div>
      </div>

      {/* SUB-MODAL 1: ADD / EDIT MASTER PCP, ADMIN & NO HP (With Dropdowns + Manual Input) */}
      {(isAddingPcp || editingPcp) && (
        <div className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-black/75">
          <form
            onSubmit={handleSavePcpForm}
            className="bg-slate-900 border border-slate-700 rounded-2xl p-6 w-full max-w-lg shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h4 className="text-sm font-bold text-white">
                {editingPcp
                  ? 'Edit Data Master PCP, Admin & Nomor HP'
                  : 'Tambah Pemetaan Master PCP, Admin & Nomor HP'}
              </h4>
              <button
                type="button"
                onClick={() => {
                  setIsAddingPcp(false);
                  setEditingPcp(null);
                }}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              {/* 1. Titik Kirim Dropdown (from Master Titik Kirim) + Manual */}
              <div>
                <label className="block text-slate-300 mb-1 font-semibold">
                  1. Pilih Titik Kirim (Dari Master Titik Kirim):*
                </label>
                <select
                  value={pcpForm.titikKirim}
                  onChange={(e) =>
                    setPcpForm((prev) => ({ ...prev, titikKirim: e.target.value }))
                  }
                  className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-white font-semibold"
                >
                  {titikKirimOptions.map((tk) => (
                    <option key={tk} value={tk}>
                      {tk}
                    </option>
                  ))}
                  <option value="__MANUAL__">+ Tambah Titik Kirim Manual Baru...</option>
                </select>
                {pcpForm.titikKirim === '__MANUAL__' && (
                  <input
                    type="text"
                    required
                    placeholder="Ketik Nama Titik Kirim baru (contoh: TABANAN)"
                    value={pcpForm.customTitikKirim}
                    onChange={(e) =>
                      setPcpForm((prev) => ({ ...prev, customTitikKirim: e.target.value }))
                    }
                    className="mt-2 w-full bg-slate-800 border border-emerald-500 rounded-lg px-3 py-2 text-white"
                  />
                )}
              </div>

              {/* 2. Nama Principal Dropdown (from Master Principal) + Manual */}
              <div>
                <label className="block text-slate-300 mb-1 font-semibold">
                  2. Pilih Nama Principal (Dari Master Principal):*
                </label>
                <select
                  value={pcpForm.principal}
                  onChange={(e) => handleSelectPrincipalInPcpForm(e.target.value)}
                  className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-white font-semibold"
                >
                  {principalOptions.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                  <option value="__MANUAL__">+ Tambah Nama Principal Manual Baru...</option>
                </select>
                {pcpForm.principal === '__MANUAL__' && (
                  <input
                    type="text"
                    required
                    placeholder="Ketik Nama Principal baru (contoh: PT. MAJU JAYA)"
                    value={pcpForm.customPrincipal}
                    onChange={(e) =>
                      setPcpForm((prev) => ({ ...prev, customPrincipal: e.target.value }))
                    }
                    className="mt-2 w-full bg-slate-800 border border-emerald-500 rounded-lg px-3 py-2 text-white"
                  />
                )}
              </div>

              {/* 3. Produk Ok & 4. Divisi Dropdowns */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-300 mb-1 font-semibold">
                    3. Pilih Produk Ok (Prod_Ok):*
                  </label>
                  <select
                    value={pcpForm.prdOk}
                    onChange={(e) =>
                      setPcpForm((prev) => ({ ...prev, prdOk: e.target.value }))
                    }
                    className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-emerald-300 font-mono font-bold"
                  >
                    {prdOkOptions.map((po) => (
                      <option key={po} value={po}>
                        {po}
                      </option>
                    ))}
                    <option value="__MANUAL__">+ Ketik Produk Ok Manual...</option>
                  </select>
                  {pcpForm.prdOk === '__MANUAL__' && (
                    <input
                      type="text"
                      required
                      placeholder="Contoh: MJJ"
                      value={pcpForm.customPrdOk}
                      onChange={(e) =>
                        setPcpForm((prev) => ({ ...prev, customPrdOk: e.target.value }))
                      }
                      className="mt-2 w-full bg-slate-800 border border-emerald-500 rounded-lg px-3 py-2 text-white font-mono"
                    />
                  )}
                </div>

                <div>
                  <label className="block text-slate-300 mb-1 font-semibold">
                    4. Pilih Divisi:
                  </label>
                  <select
                    value={pcpForm.divisi}
                    onChange={(e) =>
                      setPcpForm((prev) => ({ ...prev, divisi: e.target.value }))
                    }
                    className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-white"
                  >
                    {divisiOptions.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                    <option value="__MANUAL__">+ Ketik Divisi Manual...</option>
                  </select>
                  {pcpForm.divisi === '__MANUAL__' && (
                    <input
                      type="text"
                      placeholder="Contoh: Local 1 / Farmasi"
                      value={pcpForm.customDivisi}
                      onChange={(e) =>
                        setPcpForm((prev) => ({ ...prev, customDivisi: e.target.value }))
                      }
                      className="mt-2 w-full bg-slate-800 border border-emerald-500 rounded-lg px-3 py-2 text-white"
                    />
                  )}
                </div>
              </div>

              {/* 5. Nama Admin & 6. ND */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-300 mb-1 font-semibold">
                    5. Nama Admin:*
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="Contoh: Ratna & Teguh / Suci"
                    value={pcpForm.admin}
                    onChange={(e) =>
                      setPcpForm((prev) => ({ ...prev, admin: e.target.value }))
                    }
                    className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-white font-semibold"
                  />
                </div>
                <div>
                  <label className="block text-slate-300 mb-1 font-semibold">6. ND:</label>
                  <input
                    type="text"
                    placeholder="Contoh: DSD / DPI / PLZ"
                    value={pcpForm.nd}
                    onChange={(e) =>
                      setPcpForm((prev) => ({ ...prev, nd: e.target.value }))
                    }
                    className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-white font-mono"
                  />
                </div>
              </div>

              {/* 7. Nomor HP (WA Admin) */}
              <div>
                <label className="block text-emerald-300 mb-1 font-bold flex items-center gap-1.5">
                  <Phone className="w-3.5 h-3.5" />
                  <span>7. Nomor HP WhatsApp Admin:*</span>
                </label>
                <input
                  type="text"
                  required
                  placeholder="Contoh: 6281916438509"
                  value={pcpForm.noHp}
                  onChange={(e) =>
                    setPcpForm((prev) => ({ ...prev, noHp: e.target.value }))
                  }
                  className="w-full bg-slate-800 border border-emerald-600/60 rounded-lg px-3 py-2 text-emerald-300 font-mono font-bold"
                />
                <p className="text-[11px] text-slate-400 mt-1">
                  Nomor HP ini akan menjadi tujuan tombol Chat WA pada menu Daftar Transaksi IDH &amp; Retur/Tukar IDH.
                </p>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-800">
              <button
                type="button"
                onClick={() => {
                  setIsAddingPcp(false);
                  setEditingPcp(null);
                }}
                className="px-4 py-2 rounded-lg bg-slate-800 text-xs text-slate-300 font-semibold"
              >
                Batal
              </button>
              <button
                type="submit"
                className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-bold text-white"
              >
                Simpan Perubahan
              </button>
            </div>
          </form>
        </div>
      )}

      {/* SUB-MODAL 2: ADD / EDIT DATA MASTER TITIK KIRIM */}
      {(isAddingDepo || editingDepo) && (
        <div className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-black/75">
          <form
            onSubmit={handleSaveDepoForm}
            className="bg-slate-900 border border-slate-700 rounded-2xl p-6 w-full max-w-md shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h4 className="text-sm font-bold text-white">
                {editingDepo ? 'Edit Data Master Titik Kirim' : 'Tambah Data Master Titik Kirim Baru'}
              </h4>
              <button
                type="button"
                onClick={() => {
                  setIsAddingDepo(false);
                  setEditingDepo(null);
                }}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-300 mb-1 font-semibold">
                  Nama Titik Kirim:*
                </label>
                <input
                  type="text"
                  required
                  placeholder="Contoh: DENPASAR / SINGARAJA / TABANAN"
                  value={depoForm.titikKirim}
                  onChange={(e) =>
                    setDepoForm((prev) => ({ ...prev, titikKirim: e.target.value }))
                  }
                  className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-white font-bold uppercase"
                />
              </div>

              <div>
                <label className="block text-slate-300 mb-1 font-semibold">
                  Alamat Lengkap Titik Kirim:*
                </label>
                <textarea
                  rows={2}
                  required
                  placeholder="Contoh: Jl. Cargo Permai No. 88, Denpasar, Bali"
                  value={depoForm.alamat}
                  onChange={(e) =>
                    setDepoForm((prev) => ({ ...prev, alamat: e.target.value }))
                  }
                  className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-white"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-300 mb-1 font-semibold">
                    Long / Lat (Koordinat):*
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="-8.6345, 115.2065"
                    value={depoForm.latLong}
                    onChange={(e) =>
                      setDepoForm((prev) => ({ ...prev, latLong: e.target.value }))
                    }
                    className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-amber-300 font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-300 mb-1 font-semibold">
                    Kode Area:
                  </label>
                  <input
                    type="text"
                    placeholder="Contoh: DPS / SGR"
                    value={depoForm.area}
                    onChange={(e) =>
                      setDepoForm((prev) => ({ ...prev, area: e.target.value }))
                    }
                    className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-white font-mono uppercase"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-300 mb-1 font-semibold">
                    Nama Admin Default:
                  </label>
                  <input
                    type="text"
                    placeholder="Contoh: Suci / Ketut"
                    value={depoForm.admint}
                    onChange={(e) =>
                      setDepoForm((prev) => ({ ...prev, admint: e.target.value }))
                    }
                    className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-300 mb-1 font-semibold">
                    Nomor HP Admin:
                  </label>
                  <input
                    type="text"
                    placeholder="Contoh: 6287762168512"
                    value={depoForm.noHp}
                    onChange={(e) =>
                      setDepoForm((prev) => ({ ...prev, noHp: e.target.value }))
                    }
                    className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-emerald-300 font-mono"
                  />
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-800">
              <button
                type="button"
                onClick={() => {
                  setIsAddingDepo(false);
                  setEditingDepo(null);
                }}
                className="px-4 py-2 rounded-lg bg-slate-800 text-xs text-slate-300 font-semibold"
              >
                Batal
              </button>
              <button
                type="submit"
                className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-bold text-white"
              >
                Simpan Titik Kirim
              </button>
            </div>
          </form>
        </div>
      )}

      {/* SUB-MODAL 3: ADD / EDIT DATA MASTER PRINCIPAL */}
      {(isAddingCatalog || editingCatalog) && (
        <div className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-black/75">
          <form
            onSubmit={handleSaveCatalogForm}
            className="bg-slate-900 border border-slate-700 rounded-2xl p-6 w-full max-w-md shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h4 className="text-sm font-bold text-white">
                {editingCatalog
                  ? 'Edit Data Master Principal'
                  : 'Tambah Data Master Principal Baru'}
              </h4>
              <button
                type="button"
                onClick={() => {
                  setIsAddingCatalog(false);
                  setEditingCatalog(null);
                }}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-300 mb-1 font-semibold">
                  Nama Principal:*
                </label>
                <input
                  type="text"
                  required
                  placeholder="Contoh: PT DUA BERLIAN"
                  value={catalogForm.principal}
                  onChange={(e) =>
                    setCatalogForm((prev) => ({ ...prev, principal: e.target.value }))
                  }
                  className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-white font-bold"
                />
              </div>

              <div>
                <label className="block text-slate-300 mb-1 font-semibold">
                  Nama Produk Ok (Prod_Ok):*
                </label>
                <input
                  type="text"
                  required
                  placeholder="Contoh: DBL"
                  value={catalogForm.prdOk}
                  onChange={(e) =>
                    setCatalogForm((prev) => ({ ...prev, prdOk: e.target.value }))
                  }
                  className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-emerald-300 font-mono font-bold"
                />
              </div>

              <div>
                <label className="block text-slate-300 mb-1 font-semibold">
                  Nama Divisi:*
                </label>
                <input
                  type="text"
                  required
                  placeholder="Contoh: Local 1 / Local 2 / Farmasi"
                  value={catalogForm.divisi}
                  onChange={(e) =>
                    setCatalogForm((prev) => ({ ...prev, divisi: e.target.value }))
                  }
                  className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-white"
                />
              </div>

              <div>
                <label className="block text-slate-300 mb-1 font-semibold">
                  Kode ND (Opsional):
                </label>
                <input
                  type="text"
                  placeholder="Contoh: DSD / DPI / PLZ"
                  value={catalogForm.nd}
                  onChange={(e) =>
                    setCatalogForm((prev) => ({ ...prev, nd: e.target.value }))
                  }
                  className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-white font-mono"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-800">
              <button
                type="button"
                onClick={() => {
                  setIsAddingCatalog(false);
                  setEditingCatalog(null);
                }}
                className="px-4 py-2 rounded-lg bg-slate-800 text-xs text-slate-300 font-semibold"
              >
                Batal
              </button>
              <button
                type="submit"
                className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-bold text-white"
              >
                Simpan Master Principal
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
