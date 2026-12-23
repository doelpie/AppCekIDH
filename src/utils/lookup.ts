import {
  MasterPcpEntry,
  MasterDepoEntry,
  ProcessedOrderRow,
  RawCsvRow,
  AdminResolutionMode,
  RawReturCsvRow,
  ProcessedReturRow,
} from '../types';
import {
  buildOrderBusinessId,
  buildReturBusinessId,
  classifyOrderStatus,
  parseNormalizedNumber,
} from './parsingUtils';
import { formatShortDateDMY } from './dateUtils';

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
    'Barang',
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
  if (!dateStr) return '';
  const normalized = formatShortDateDMY(dateStr);
  if (normalized) return normalized;
  return '';
}

/**
 * Returns true ONLY for explicit OPEN / blank / pending statuses.
 * Unknown/unrecognized status strings return FALSE (flagged for manual review instead of auto-OPEN).
 */
export function isStatusBlankOrEmpty(status: string | undefined): boolean {
  return classifyOrderStatus(status) === 'open';
}

export function buildLookupIndex(dpsList: MasterPcpEntry[], depoList: MasterDepoEntry[]) {
  const compositeMap = new Map<string, MasterPcpEntry>();
  const byTitikMap = new Map<string, Array<{ key: string; entry: MasterPcpEntry }>>();
  const dpsMap = new Map<string, MasterPcpEntry>();
  const orderedDpsEntries: Array<{ key: string; entry: MasterPcpEntry }> = [];
  const adminPhonesMap = new Map<string, Set<string>>();

  const registerAdminPhone = (adminName: string | undefined, phone: string | undefined) => {
    const cleanAdmin = (adminName || '').toLowerCase().trim();
    const cleanPhone = (phone || '').trim();
    if (!cleanAdmin || cleanAdmin === '-' || !cleanPhone) return;
    let set = adminPhonesMap.get(cleanAdmin);
    if (!set) {
      set = new Set<string>();
      adminPhonesMap.set(cleanAdmin, set);
    }
    set.add(cleanPhone);
  };

  for (const entry of dpsList) {
    const tk = (entry.titikKirim || 'DENPASAR').toUpperCase().trim();
    const pKey = normalizePrincipalKey(entry.principal);
    if (!pKey) continue;

    compositeMap.set(`${tk}__${pKey}`, entry);

    if (!byTitikMap.has(tk)) {
      byTitikMap.set(tk, []);
    }
    byTitikMap.get(tk)!.push({ key: pKey, entry });

    if (tk === 'DENPASAR' || !dpsMap.has(pKey)) {
      dpsMap.set(pKey, entry);
    }

    registerAdminPhone(entry.admin, entry.noHp);
  }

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
    registerAdminPhone(entry.admint, entry.noHp);
  }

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

    if (dpsMap.has(key)) {
      const exact = dpsMap.get(key);
      dpsMemo.set(principal, exact);
      return exact;
    }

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

    const exactComposite = compositeMap.get(`${tk}__${pKey}`);
    if (exactComposite) {
      compositeMemo.set(memoKey, exactComposite);
      return exactComposite;
    }

    const listForTitik = byTitikMap.get(tk);
    const wantCadbury = isCadburyMondelezKey(pKey);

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

  const findAdminPhoneDetailed = (
    adminName: string,
    titikKirim?: string,
    principal?: string
  ): { phone: string; warning?: string } => {
    if (titikKirim && principal) {
      const match = findByTitikAndPrincipal(titikKirim, principal);
      if (match?.noHp) {
        // Check if adminName conflicts with master record
        if (
          adminName &&
          adminName !== '-' &&
          match.admin &&
          match.admin.toLowerCase().trim() !== adminName.toLowerCase().trim()
        ) {
          return {
            phone: match.noHp.trim(),
            warning: `Admin baris (${adminName}) berbeda dengan Master PCP (${match.admin}). Periksa nomor tujuan sebelum mengirim WA.`,
          };
        }
        return { phone: match.noHp.trim() };
      }
    }
    if (adminName && adminName !== '-') {
      const cleanAdmin = adminName.toLowerCase().trim();
      const exactSet = adminPhonesMap.get(cleanAdmin);
      if (exactSet && exactSet.size === 1) {
        return { phone: Array.from(exactSet)[0] };
      }
      if (exactSet && exactSet.size > 1) {
        return {
          phone: '',
          warning: `Admin "${adminName}" memiliki ${exactSet.size} nomor HP berbeda di Master. Pilih/perbaiki nomor di Master PCP terlebih dahulu.`,
        };
      }
    }
    if (titikKirim) {
      const depo = findDepo(titikKirim);
      if (depo?.noHp) return { phone: depo.noHp.trim() };
    }
    return { phone: '' };
  };

  const findAdminPhone = (adminName: string, titikKirim?: string, principal?: string): string =>
    findAdminPhoneDetailed(adminName, titikKirim, principal).phone;

  return {
    findDps,
    findByTitikAndPrincipal,
    findDepo,
    findAdminPhone,
    findAdminPhoneDetailed,
  };
}

export function resolveTitikKirimFromKota(kotaKab: string): string {
  const k = (kotaKab || '').toUpperCase();
  if (k.includes('BULELENG') || k.includes('SINGARAJA')) return 'SINGARAJA';
  if (k.includes('JEMBRANA') || k.includes('NEGARA')) return 'NEGARA';
  if (k.includes('KARANG ASEM') || k.includes('KARANGASEM') || k.includes('AMLAPURA'))
    return 'KARANGASEM';
  if (k.includes('KLUNGKUNG') || k.includes('BANGLI')) return 'KLUNGKUNG';
  return 'DENPASAR';
}

export function resolveOrderAdminAndPhone(
  titikKirimRaw: string,
  principalRaw: string,
  lookup: ReturnType<typeof buildLookupIndex>,
  adminMode: AdminResolutionMode = 'auto'
): {
  prodOk: string;
  divisi: string;
  nd: string;
  admint: string;
  hpAdmin: string;
  adminPhoneWarning?: string;
} {
  const tk = (titikKirimRaw || 'DENPASAR').toUpperCase().trim();
  const specificMatch = lookup.findByTitikAndPrincipal(tk, principalRaw);
  const dpsMatch = lookup.findDps(principalRaw);
  const depoMatch = lookup.findDepo(tk);

  const prodOk = specificMatch?.prdOk || dpsMatch?.prdOk || '-';
  const divisi = specificMatch?.divisi || dpsMatch?.divisi || '-';
  const nd = specificMatch?.nd || dpsMatch?.nd || '-';

  let admint = '-';
  let hpAdmin = '';
  let adminPhoneWarning: string | undefined;

  if (adminMode === 'dps_first') {
    const denpasarMatch = lookup.findByTitikAndPrincipal('DENPASAR', principalRaw) || dpsMatch;
    admint = denpasarMatch?.admin || specificMatch?.admin || depoMatch?.admint || '-';
    hpAdmin = denpasarMatch?.noHp || specificMatch?.noHp || depoMatch?.noHp || '';
  } else if (adminMode === 'depo_first') {
    if (tk !== 'DENPASAR' && depoMatch?.admint) {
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
    const detailed = lookup.findAdminPhoneDetailed(admint, tk, principalRaw);
    hpAdmin = detailed.phone;
    adminPhoneWarning = detailed.warning;
  }

  return { prodOk, divisi, nd, admint, hpAdmin, adminPhoneWarning };
}

export function processOrderRow(
  raw: RawCsvRow,
  duplicateSeq: number,
  lookup: ReturnType<typeof buildLookupIndex>,
  adminMode: AdminResolutionMode = 'auto'
): ProcessedOrderRow {
  const rawPrincipal = (raw['Principal'] || raw['Nama Principal'] || '').trim();
  const rawProduct = extractProductNameFromRawRow(raw);
  const wasMondelezCadburyRewritten = isMondelezCadburyRuleMatch(rawPrincipal, rawProduct);
  const effectivePrincipal = resolveEffectivePrincipal(rawPrincipal, rawProduct);

  const titikKirimRaw = (raw['Titik Kirim'] || 'DENPASAR').trim().toUpperCase() || 'DENPASAR';
  const statusProdukRaw = (raw['Status Produk'] || raw['Status Order'] || '').trim();
  const dateRaw = (raw['Tanggal'] || raw['TGL PO'] || '').trim();
  const poRaw = (raw['IDH #PO'] || raw['Nomor PO'] || '').trim();
  const namaPelanggan = (raw['Nama Pelanggan'] || raw['Nama Outlet'] || '').trim();
  const idPelanggan = (raw['ID di distributor'] || raw['IDH ID'] || raw['ID Pelanggan'] || '').trim();
  const hpPelanggan = (raw['HP Pelanggan'] || raw['HP Ter-Verifikasi'] || '').trim();
  const alamatPelanggan = (raw['Alamat Pelanggan'] || '').trim();

  const amountRaw =
    raw['Total Harga'] ||
    raw['Grand Total'] ||
    raw['Total Nilai'] ||
    raw['Subtotal'] ||
    raw['Nominal'] ||
    '';
  const nominal = amountRaw ? parseNormalizedNumber(amountRaw) : undefined;

  const resolved = resolveOrderAdminAndPhone(titikKirimRaw, effectivePrincipal, lookup, adminMode);
  const prodOk = wasMondelezCadburyRewritten
    ? resolved.prodOk
    : raw['ProdOk']?.trim() || resolved.prodOk;
  const admint = wasMondelezCadburyRewritten
    ? resolved.admint
    : raw['Nama Admint']?.trim() || resolved.admint;
  const phoneDetail = resolved.hpAdmin
    ? { phone: resolved.hpAdmin, warning: resolved.adminPhoneWarning }
    : lookup.findAdminPhoneDetailed(admint, titikKirimRaw, effectivePrincipal);

  const statusKind = classifyOrderStatus(statusProdukRaw);
  const isOpen = statusKind === 'open';
  const needsStatusReview = statusKind === 'unknown';
  const tglPoIdh = extractDateOnly(dateRaw);
  const displayStatus = isOpen ? 'OPEN' : statusProdukRaw;

  const rowId = buildOrderBusinessId(
    {
      noPo: poRaw,
      principal: effectivePrincipal,
      idPelanggan,
      namaToko: namaPelanggan,
      titikKirim: titikKirimRaw,
      tanggal: tglPoIdh,
      produk: rawProduct,
      nominal,
    },
    duplicateSeq
  );

  return {
    rowId,
    tglPoIdh: tglPoIdh || '-',
    noPoIdh: poRaw || '-',
    prodOk,
    divisi: resolved.divisi !== '-' ? resolved.divisi : undefined,
    principal: effectivePrincipal || '-',
    namaProduk: rawProduct || undefined,
    namaPelanggan: namaPelanggan || '-',
    idPelanggan: idPelanggan || undefined,
    hpPelanggan: hpPelanggan || undefined,
    alamatPelanggan: alamatPelanggan || undefined,
    titikKirim: titikKirimRaw,
    admint: admint || '-',
    hpAdmin: phoneDetail.phone || '',
    adminPhoneWarning: phoneDetail.warning,
    statusProduk: displayStatus,
    rawStatusProduk: statusProdukRaw,
    statusKind,
    isStatusBlank: isOpen,
    needsStatusReview,
    nominal,
    isMissingPo: !poRaw,
  };
}

export function accumulateReturRawRow(
  raw: RawReturCsvRow,
  grouped: Map<string, ProcessedReturRow>,
  lookup: ReturnType<typeof buildLookupIndex>,
  adminMode: AdminResolutionMode = 'auto'
): boolean {
  const idPengajuan = (raw['ID Pengajuan'] || '').trim();
  if (!idPengajuan) return false;

  const statusRetur = (raw['Status Retur'] || '').trim();
  if (statusRetur.toLowerCase() !== 'belum dikonfirmasi') {
    return false;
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
  const qtyNum = parseNormalizedNumber(raw['Kuantitas'] || '0');

  let entry = grouped.get(idPengajuan);
  if (!entry) {
    const titikKirim = resolveTitikKirimFromKota(kotaKab);
    const resolved = resolveOrderAdminAndPhone(titikKirim, effectivePrincipal, lookup, adminMode);

    const statusLabel = statusRetur || 'Belum dikonfirmasi';
    const tglPengajuan = extractDateOnly(waktuPengajuan) || '-';
    entry = {
      rowId: buildReturBusinessId({
        noRetur: idPengajuan,
        principal: effectivePrincipal,
        idPelanggan,
        namaToko: namaPelanggan,
        titikKirim,
        tanggal: tglPengajuan,
      }),
      idPengajuan,
      waktuPengajuan,
      tglPengajuan,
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
      items: [],
    };
    grouped.set(idPengajuan, entry);
  } else if (
    effectivePrincipal === MONDELEZ_CADBURY_PRINCIPAL &&
    entry.principal !== MONDELEZ_CADBURY_PRINCIPAL
  ) {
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

  // NO silent 100-item truncation cap! Keep ALL items accurately.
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
    catatanAdmin: (raw['Catatan Admin'] || '').trim(),
  });

  return true;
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
      hpAdmin: resolved.hpAdmin || row.hpAdmin || '',
      adminPhoneWarning: resolved.adminPhoneWarning,
    };
  });
}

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
      hpAdmin: resolved.hpAdmin || row.hpAdmin || '',
    };
  });
}
