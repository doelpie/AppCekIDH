import {
  MasterPcpEntry,
  MasterDepoEntry,
  ProcessedOrderRow,
  RawCsvRow,
  AdminResolutionMode,
  RawReturCsvRow,
  ProcessedReturRow
} from '../types';

export const MONDELEZ_CADBURY_PRINCIPAL = 'Mondelez (Cadbury)';
const MONDELEZ_CADBURY_MASTER_KEY = 'PT MONDELEZ INDONESIA (CADBURY)';

export function normalizePrincipalKey(str: string): string {
  if (!str) return '';
  return str
    .toUpperCase()
    .replace(/[.,]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Checks whether a row matches the automatic rule:
 * Principal contains "Mondelez" AND Product contains "Cadbury".
 */
export function isMondelezCadburyRuleMatch(rawPrincipal: string, rawProduct?: string): boolean {
  if (!rawPrincipal || !rawProduct) return false;
  const pLower = rawPrincipal.toLowerCase();
  if (!pLower.includes('mondelez')) return false;
  return rawProduct.toLowerCase().includes('cadbury');
}

/**
 * Applies automatic Principal rewrite rules:
 * If Principal is Mondelez and Product is Cadbury -> "Mondelez (Cadbury)".
 */
export function resolveEffectivePrincipal(rawPrincipal: string, rawProduct?: string): string {
  const cleanPrincipal = (rawPrincipal || '').trim();
  if (!cleanPrincipal) return '';
  if (isMondelezCadburyRuleMatch(cleanPrincipal, rawProduct)) {
    return MONDELEZ_CADBURY_PRINCIPAL;
  }
  return cleanPrincipal;
}

/**
 * Extracts product name from a raw CSV row across common IDH column header variants.
 */
export function extractProductNameFromRawRow(raw: Record<string, string | undefined>): string {
  if (!raw) return '';
  const directCandidates = [
    'Nama Barang',
    'Nama Produk',
    'Produk',
    'Nama Item',
    'Product Name',
    'Product',
    'Item Name',
    'SKU Name',
    'Item',
    'Barang'
  ];
  for (const key of directCandidates) {
    const val = raw[key];
    if (val && val.trim()) return val.trim();
  }
  for (const [k, val] of Object.entries(raw)) {
    if (!val || !val.trim()) continue;
    const lower = k.trim().toLowerCase();
    if (lower === 'produk ok' || lower === 'status produk' || lower === 'prodok') continue;
    if (
      lower.includes('nama barang') ||
      lower.includes('nama produk') ||
      lower.includes('nama item') ||
      lower.includes('product name')
    ) {
      return val.trim();
    }
  }
  return '';
}

export function extractDateOnly(dateStr: string): string {
  if (!dateStr) return '-';
  const trimmed = dateStr.trim();
  const spaceIdx = trimmed.indexOf(' ');
  if (spaceIdx > 0) {
    return trimmed.substring(0, spaceIdx);
  }
  const tIdx = trimmed.indexOf('T');
  if (tIdx > 0) {
    return trimmed.substring(0, tIdx);
  }
  return trimmed;
}

export function isStatusBlankOrEmpty(status: string | undefined): boolean {
  if (!status) return true;
  const s = status.trim().toLowerCase();
  if (s === '' || s === '-' || s === 'null' || s === 'undefined' || s === 'open' || s === 'blank') {
    return true;
  }
  const standardStatuses = ['confirmed', 'canceled', 'cancelled', 'valid'];
  return !standardStatuses.includes(s);
}

export function buildLookupIndex(dpsList: MasterPcpEntry[], depoList: MasterDepoEntry[]) {
  // Map of `${TITIK_KIRIM}__${PRINCIPAL_KEY}` -> MasterPcpEntry
  const compositeMap = new Map<string, MasterPcpEntry>();
  // Map of `TITIK_KIRIM` -> MasterPcpEntry[] for fast fuzzy matching per Titik Kirim
  const byTitikMap = new Map<string, Array<{ key: string; entry: MasterPcpEntry }>>();
  // Default Principal map (prioritizing DENPASAR entries)
  const dpsMap = new Map<string, MasterPcpEntry>();
  // Sorted list of general principal entries (longest key first so specific variants match before generic)
  const orderedDpsEntries: Array<{ key: string; entry: MasterPcpEntry }> = [];
  // Admin name -> phone number map
  const adminPhoneMap = new Map<string, string>();

  for (const entry of dpsList) {
    const tk = (entry.titikKirim || 'DENPASAR').toUpperCase().trim();
    const pKey = normalizePrincipalKey(entry.principal);
    if (!pKey) continue;

    compositeMap.set(`${tk}__${pKey}`, entry);

    if (!byTitikMap.has(tk)) {
      byTitikMap.set(tk, []);
    }
    byTitikMap.get(tk)!.push({ key: pKey, entry });

    // For general principal lookup, prefer DENPASAR or set if not already set
    if (tk === 'DENPASAR' || !dpsMap.has(pKey)) {
      dpsMap.set(pKey, entry);
    }

    if (entry.admin && entry.noHp) {
      const admKey = entry.admin.toLowerCase().trim();
      if (!adminPhoneMap.has(admKey)) {
        adminPhoneMap.set(admKey, entry.noHp.trim());
      }
    }
  }

  // Sort per-titik and global lists by key length descending for deterministic specificity
  for (const list of byTitikMap.values()) {
    list.sort((a, b) => b.key.length - a.key.length);
  }
  for (const [key, entry] of dpsMap.entries()) {
    orderedDpsEntries.push({ key, entry });
  }
  orderedDpsEntries.sort((a, b) => b.key.length - a.key.length);

  const depoMap = new Map<string, MasterDepoEntry>();
  for (const entry of depoList) {
    const key = entry.titikKirim.toUpperCase().trim();
    depoMap.set(key, entry);
    if (entry.admint && entry.noHp) {
      const admKey = entry.admint.toLowerCase().trim();
      if (!adminPhoneMap.has(admKey)) {
        adminPhoneMap.set(admKey, entry.noHp.trim());
      }
    }
  }

  // Memoization caches so 100MB-800MB CSV files resolve in O(1) time
  const dpsMemo = new Map<string, MasterPcpEntry | undefined>();
  const compositeMemo = new Map<string, MasterPcpEntry | undefined>();

  const isCadburyMondelezKey = (k: string): boolean =>
    k.includes('MONDELEZ') && k.includes('CADBURY');

  const findDps = (principal: string): MasterPcpEntry | undefined => {
    if (!principal) return undefined;
    if (dpsMemo.has(principal)) return dpsMemo.get(principal);

    const key = normalizePrincipalKey(principal);
    if (!key) {
      dpsMemo.set(principal, undefined);
      return undefined;
    }

    // 1. Exact key match
    if (dpsMap.has(key)) {
      const exact = dpsMap.get(key);
      dpsMemo.set(principal, exact);
      return exact;
    }

    // 2. Explicit Mondelez (Cadbury) alias match -> PT. MONDELEZ INDONESIA (CADBURY)
    const wantCadbury = isCadburyMondelezKey(key);
    if (wantCadbury) {
      const exactCadbury = dpsMap.get(MONDELEZ_CADBURY_MASTER_KEY);
      if (exactCadbury) {
        dpsMemo.set(principal, exactCadbury);
        return exactCadbury;
      }
      for (const item of orderedDpsEntries) {
        if (isCadburyMondelezKey(item.key)) {
          dpsMemo.set(principal, item.entry);
          return item.entry;
        }
      }
    }

    // 3. Sorted substring fallback (preventing Cadbury/non-Cadbury cross-match)
    for (const item of orderedDpsEntries) {
      if (!item.key) continue;
      if (wantCadbury !== isCadburyMondelezKey(item.key)) continue;
      if (item.key.includes(key) || key.includes(item.key)) {
        dpsMemo.set(principal, item.entry);
        return item.entry;
      }
    }
    dpsMemo.set(principal, undefined);
    return undefined;
  };

  const findByTitikAndPrincipal = (
    titikKirim: string,
    principal: string
  ): MasterPcpEntry | undefined => {
    const tk = (titikKirim || 'DENPASAR').toUpperCase().trim();
    const memoKey = `${tk}__${principal}`;
    if (compositeMemo.has(memoKey)) return compositeMemo.get(memoKey);

    const pKey = normalizePrincipalKey(principal);
    if (!pKey) {
      compositeMemo.set(memoKey, undefined);
      return undefined;
    }

    // 1. Exact (Titik Kirim, Principal) match
    const exactComposite = compositeMap.get(`${tk}__${pKey}`);
    if (exactComposite) {
      compositeMemo.set(memoKey, exactComposite);
      return exactComposite;
    }

    const listForTitik = byTitikMap.get(tk);
    const wantCadbury = isCadburyMondelezKey(pKey);

    // 2. Explicit Mondelez (Cadbury) alias match within the same Titik Kirim
    if (wantCadbury) {
      const exactCadburyComposite = compositeMap.get(`${tk}__${MONDELEZ_CADBURY_MASTER_KEY}`);
      if (exactCadburyComposite) {
        compositeMemo.set(memoKey, exactCadburyComposite);
        return exactCadburyComposite;
      }
      if (listForTitik) {
        for (const item of listForTitik) {
          if (isCadburyMondelezKey(item.key)) {
            compositeMemo.set(memoKey, item.entry);
            return item.entry;
          }
        }
      }
    }

    // 3. Sorted fuzzy match within the same Titik Kirim (preventing Cadbury/non-Cadbury cross-match)
    if (listForTitik) {
      for (const item of listForTitik) {
        if (!item.key) continue;
        if (wantCadbury !== isCadburyMondelezKey(item.key)) continue;
        if (item.key.includes(pKey) || pKey.includes(item.key)) {
          compositeMemo.set(memoKey, item.entry);
          return item.entry;
        }
      }
    }

    const fallback = findDps(principal);
    compositeMemo.set(memoKey, fallback);
    return fallback;
  };

  const findDepo = (titikKirim: string): MasterDepoEntry | undefined => {
    const key = (titikKirim || '').toUpperCase().trim();
    return depoMap.get(key);
  };

  const findAdminPhone = (adminName: string, titikKirim?: string, principal?: string): string => {
    if (titikKirim && principal) {
      const match = findByTitikAndPrincipal(titikKirim, principal);
      if (match?.noHp) return match.noHp;
    }
    if (adminName && adminName !== '-') {
      const cleanAdmin = adminName.toLowerCase().trim();
      if (adminPhoneMap.has(cleanAdmin)) {
        return adminPhoneMap.get(cleanAdmin)!;
      }
      for (const [k, hp] of adminPhoneMap.entries()) {
        if (k.includes(cleanAdmin) || cleanAdmin.includes(k)) {
          return hp;
        }
      }
    }
    if (titikKirim) {
      const depo = findDepo(titikKirim);
      if (depo?.noHp) return depo.noHp;
    }
    return '';
  };

  return {
    findDps,
    findByTitikAndPrincipal,
    findDepo,
    findAdminPhone
  };
}

export function resolveTitikKirimFromKota(kotaKab: string): string {
  const k = (kotaKab || '').toUpperCase();
  if (k.includes('BULELENG') || k.includes('SINGARAJA')) return 'SINGARAJA';
  if (k.includes('JEMBRANA') || k.includes('NEGARA')) return 'NEGARA';
  if (k.includes('KARANG ASEM') || k.includes('KARANGASEM') || k.includes('AMLAPURA')) return 'KARANGASEM';
  if (k.includes('KLUNGKUNG') || k.includes('BANGLI')) return 'KLUNGKUNG';
  return 'DENPASAR';
}

export function resolveOrderAdminAndPhone(
  titikKirimRaw: string,
  principalRaw: string,
  lookup: ReturnType<typeof buildLookupIndex>,
  adminMode: AdminResolutionMode = 'auto'
): { prodOk: string; divisi: string; nd: string; admint: string; hpAdmin: string } {
  const tk = (titikKirimRaw || 'DENPASAR').toUpperCase().trim();
  const specificMatch = lookup.findByTitikAndPrincipal(tk, principalRaw);
  const dpsMatch = lookup.findDps(principalRaw);
  const depoMatch = lookup.findDepo(tk);

  const prodOk = specificMatch?.prdOk || dpsMatch?.prdOk || '-';
  const divisi = specificMatch?.divisi || dpsMatch?.divisi || '-';
  const nd = specificMatch?.nd || dpsMatch?.nd || '-';

  let admint = '-';
  let hpAdmin = '';

  if (adminMode === 'dps_first') {
    const denpasarMatch = lookup.findByTitikAndPrincipal('DENPASAR', principalRaw) || dpsMatch;
    admint = denpasarMatch?.admin || specificMatch?.admin || depoMatch?.admint || '-';
    hpAdmin = denpasarMatch?.noHp || specificMatch?.noHp || depoMatch?.noHp || '';
  } else if (adminMode === 'depo_first') {
    if (tk !== 'DENPASAR' && depoMatch?.admint) {
      // Check if Master PCP has a specific override for this Titik Kirim + Principal
      if (specificMatch && (specificMatch.titikKirim || '').toUpperCase() === tk) {
        admint = specificMatch.admin || depoMatch.admint;
        hpAdmin = specificMatch.noHp || depoMatch.noHp || '';
      } else {
        admint = depoMatch.admint;
        hpAdmin = depoMatch.noHp || '';
      }
    } else {
      admint = specificMatch?.admin || dpsMatch?.admin || depoMatch?.admint || '-';
      hpAdmin = specificMatch?.noHp || dpsMatch?.noHp || depoMatch?.noHp || '';
    }
  } else {
    // 'auto' mode: use exact (Titik Kirim, Principal) match from the 425-row CSV if available!
    if (specificMatch && (specificMatch.titikKirim || 'DENPASAR').toUpperCase() === tk) {
      admint = specificMatch.admin || depoMatch?.admint || '-';
      hpAdmin = specificMatch.noHp || depoMatch?.noHp || '';
    } else if (tk !== 'DENPASAR' && depoMatch?.admint) {
      admint = depoMatch.admint;
      hpAdmin = depoMatch.noHp || '';
    } else {
      admint = specificMatch?.admin || dpsMatch?.admin || depoMatch?.admint || '-';
      hpAdmin = specificMatch?.noHp || dpsMatch?.noHp || depoMatch?.noHp || '';
    }
  }

  if (!hpAdmin && admint !== '-') {
    hpAdmin = lookup.findAdminPhone(admint, tk, principalRaw);
  }

  return { prodOk, divisi, nd, admint, hpAdmin };
}

export function processOrderRow(
  raw: RawCsvRow,
  index: number,
  lookup: ReturnType<typeof buildLookupIndex>,
  adminMode: AdminResolutionMode = 'auto'
): ProcessedOrderRow {
  const rawPrincipal = (raw['Principal'] || raw['Nama Principal'] || '').trim();
  const rawProduct = extractProductNameFromRawRow(raw);
  const wasMondelezCadburyRewritten = isMondelezCadburyRuleMatch(rawPrincipal, rawProduct);
  const effectivePrincipal = resolveEffectivePrincipal(rawPrincipal, rawProduct);

  const titikKirimRaw = (raw['Titik Kirim'] || 'DENPASAR').trim().toUpperCase() || 'DENPASAR';
  const statusProdukRaw = (raw['Status Produk'] || '').trim();
  const dateRaw = (raw['Tanggal'] || raw['TGL PO'] || '').trim();
  const poRaw = (raw['IDH #PO'] || raw['Nomor PO'] || '').trim();
  const namaPelanggan = (raw['Nama Pelanggan'] || raw['Nama Outlet'] || '').trim();

  const resolved = resolveOrderAdminAndPhone(titikKirimRaw, effectivePrincipal, lookup, adminMode);
  const prodOk = wasMondelezCadburyRewritten
    ? resolved.prodOk
    : raw['ProdOk']?.trim() || resolved.prodOk;
  const admint = wasMondelezCadburyRewritten
    ? resolved.admint
    : raw['Nama Admint']?.trim() || resolved.admint;
  const hpAdmin =
    resolved.hpAdmin || lookup.findAdminPhone(admint, titikKirimRaw, effectivePrincipal) || '';

  const blank = isStatusBlankOrEmpty(statusProdukRaw);

  return {
    rowId: `${poRaw}_${index}`,
    tglPoIdh: extractDateOnly(dateRaw),
    noPoIdh: poRaw || '-',
    prodOk,
    divisi: resolved.divisi !== '-' ? resolved.divisi : undefined,
    principal: effectivePrincipal || '-',
    namaProduk: rawProduct || undefined,
    namaPelanggan: namaPelanggan || '-',
    titikKirim: titikKirimRaw,
    admint: admint || '-',
    hpAdmin,
    statusProduk: blank ? 'OPEN' : statusProdukRaw,
    isStatusBlank: blank
  };
}

export function accumulateReturRawRow(
  raw: RawReturCsvRow,
  grouped: Map<string, ProcessedReturRow>,
  lookup: ReturnType<typeof buildLookupIndex>,
  adminMode: AdminResolutionMode = 'auto'
): void {
  const idPengajuan = (raw['ID Pengajuan'] || '').trim();
  if (!idPengajuan) return;

  const statusRetur = (raw['Status Retur'] || '').trim();
  // Filter ONLY "Belum dikonfirmasi" in real-time during stream so 500MB files use minimal RAM
  if (statusRetur.toLowerCase() !== 'belum dikonfirmasi') {
    return;
  }

  const waktuPengajuan = (raw['Waktu Pengajuan'] || '').trim();
  const idPelanggan = (
    raw['ID Pelanggan'] ||
    raw['ID di distributor'] ||
    raw['IDH ID Pelanggan'] ||
    ''
  ).trim();
  const namaPelanggan = (raw['Nama Pelanggan'] || '').trim();
  const alamatPelanggan = (raw['Alamat Pelanggan'] || '').trim();
  const kotaKab = (raw['Kota/Kab Pelanggan'] || '').trim();
  const hpPelanggan = (raw['HP Pelanggan'] || raw['HP Ter-Verifikasi'] || '').trim();
  const rawPrincipal = (raw['Nama Principal'] || raw['Principal'] || '').trim();
  const namaProduk = (raw['Nama Produk'] || raw['Nama Barang'] || raw['Produk'] || '').trim();
  const effectivePrincipal = resolveEffectivePrincipal(rawPrincipal, namaProduk);
  const tipePengajuan = (raw['Tipe Pengajuan'] || '').trim().toLowerCase();
  const qtyNum = parseFloat(raw['Kuantitas'] || '0') || 0;

  let entry = grouped.get(idPengajuan);
  if (!entry) {
    const titikKirim = resolveTitikKirimFromKota(kotaKab);
    const resolved = resolveOrderAdminAndPhone(titikKirim, effectivePrincipal, lookup, adminMode);

    const statusLabel = statusRetur || 'Belum dikonfirmasi';
    entry = {
      idPengajuan,
      waktuPengajuan,
      tglPengajuan: extractDateOnly(waktuPengajuan),
      idPelanggan: idPelanggan || '-',
      namaPelanggan: namaPelanggan || '-',
      alamatPelanggan: alamatPelanggan || '-',
      kotaKab: kotaKab || '-',
      hpPelanggan: hpPelanggan || '-',
      principal: effectivePrincipal || '-',
      prodOk: resolved.prodOk,
      divisi: resolved.divisi !== '-' ? resolved.divisi : undefined,
      titikKirim,
      admint: resolved.admint || '-',
      hpAdmin: resolved.hpAdmin,
      sumRetur: 0,
      sumTukar: 0,
      totalQtyRetur: 0,
      totalQtyTukar: 0,
      statusKonfirmasi: statusLabel,
      statusRetur: statusLabel,
      statusDariPelanggan: (raw['Catatan Pelanggan'] || '').trim(),
      catatanPelanggan: (raw['Catatan Pelanggan'] || '').trim(),
      items: []
    };
    grouped.set(idPengajuan, entry);
  } else if (
    effectivePrincipal === MONDELEZ_CADBURY_PRINCIPAL &&
    entry.principal !== MONDELEZ_CADBURY_PRINCIPAL
  ) {
    // If any item under this Mondelez pengajuan is Cadbury, upgrade Principal, Produk Ok, Divisi & Admint
    const resolved = resolveOrderAdminAndPhone(
      entry.titikKirim,
      MONDELEZ_CADBURY_PRINCIPAL,
      lookup,
      adminMode
    );
    entry.principal = MONDELEZ_CADBURY_PRINCIPAL;
    entry.prodOk = resolved.prodOk !== '-' ? resolved.prodOk : entry.prodOk;
    entry.divisi = resolved.divisi !== '-' ? resolved.divisi : entry.divisi;
    entry.admint = resolved.admint !== '-' ? resolved.admint : entry.admint;
    entry.hpAdmin = resolved.hpAdmin || entry.hpAdmin;
  }

  const isExchange = tipePengajuan === 'exchange' || tipePengajuan === 'tukar';
  if (isExchange) {
    entry.sumTukar += 1;
    entry.totalQtyTukar += qtyNum;
  } else {
    entry.sumRetur += 1;
    entry.totalQtyRetur += qtyNum;
  }

  if (!entry.statusDariPelanggan && raw['Catatan Pelanggan']?.trim()) {
    entry.statusDariPelanggan = raw['Catatan Pelanggan'].trim();
    entry.catatanPelanggan = raw['Catatan Pelanggan'].trim();
  }

  // Cap stored item details per single pengajuan at 100 to prevent memory bloat on massive files
  if (entry.items.length < 100) {
    entry.items.push({
      idProduk: (raw['ID Produk'] || '').trim(),
      namaProduk,
      kuantitas: qtyNum,
      satuan: (raw['Satuan'] || 'pcs').trim(),
      tipePengajuan: isExchange ? 'Tukar' : 'Retur',
      kondisiProduk: (raw['Kondisi Produk'] || '').trim(),
      statusPermintaan: (raw['Status Permintaan'] || '').trim(),
      statusPengambilan: (raw['Status Pengambilan'] || '').trim(),
      catatanPelanggan: (raw['Catatan Pelanggan'] || '').trim(),
      catatanAdmin: (raw['Catatan Admin'] || '').trim()
    });
  }
}

export function groupAndProcessReturRows(
  rawRows: RawReturCsvRow[],
  dpsMaster: MasterPcpEntry[],
  depoMaster: MasterDepoEntry[],
  adminMode: AdminResolutionMode = 'auto'
): ProcessedReturRow[] {
  const lookup = buildLookupIndex(dpsMaster, depoMaster);
  const grouped = new Map<string, ProcessedReturRow>();

  for (const raw of rawRows) {
    if (!raw) continue;
    accumulateReturRawRow(raw, grouped, lookup, adminMode);
  }

  return Array.from(grouped.values());
}

/**
 * Re-applies Master PCP & Depo lookup (and Mondelez + Cadbury auto-rewrite)
 * to existing ProcessedOrderRow[] when Master data or AdminMode changes.
 */
export function reapplyLookupToOrders(
  orders: ProcessedOrderRow[],
  dpsMaster: MasterPcpEntry[],
  depoMaster: MasterDepoEntry[],
  adminMode: AdminResolutionMode = 'auto'
): ProcessedOrderRow[] {
  if (!orders || orders.length === 0) return orders;
  const lookup = buildLookupIndex(dpsMaster, depoMaster);
  return orders.map((row) => {
    const effectivePrincipal = resolveEffectivePrincipal(row.principal, row.namaProduk);
    const resolved = resolveOrderAdminAndPhone(
      row.titikKirim,
      effectivePrincipal,
      lookup,
      adminMode
    );
    return {
      ...row,
      principal: effectivePrincipal || row.principal,
      prodOk: resolved.prodOk !== '-' ? resolved.prodOk : row.prodOk,
      divisi: resolved.divisi !== '-' ? resolved.divisi : row.divisi,
      admint: resolved.admint !== '-' ? resolved.admint : row.admint,
      hpAdmin: resolved.hpAdmin || row.hpAdmin || ''
    };
  });
}

/**
 * Re-applies Master PCP & Depo lookup (and Mondelez + Cadbury auto-rewrite across items)
 * to existing ProcessedReturRow[] when Master data or AdminMode changes or on boot.
 */
export function reapplyLookupToRetur(
  returRows: ProcessedReturRow[],
  dpsMaster: MasterPcpEntry[],
  depoMaster: MasterDepoEntry[],
  adminMode: AdminResolutionMode = 'auto'
): ProcessedReturRow[] {
  if (!returRows || returRows.length === 0) return returRows;
  const lookup = buildLookupIndex(dpsMaster, depoMaster);
  return returRows.map((row) => {
    const hasCadburyItem =
      Array.isArray(row.items) &&
      row.items.some((it) => (it.namaProduk || '').toLowerCase().includes('cadbury'));
    const effectivePrincipal = hasCadburyItem
      ? resolveEffectivePrincipal(row.principal, 'Cadbury')
      : row.principal;
    const resolved = resolveOrderAdminAndPhone(
      row.titikKirim,
      effectivePrincipal,
      lookup,
      adminMode
    );
    return {
      ...row,
      principal: effectivePrincipal || row.principal,
      prodOk: resolved.prodOk !== '-' ? resolved.prodOk : row.prodOk,
      divisi: resolved.divisi !== '-' ? resolved.divisi : row.divisi,
      admint: resolved.admint !== '-' ? resolved.admint : row.admint,
      hpAdmin: resolved.hpAdmin || row.hpAdmin || ''
    };
  });
}
