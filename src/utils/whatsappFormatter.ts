import { ProcessedOrderRow, ProcessedReturRow } from '../types';
import { getTodayWitaDMY, sortOrderRowsByDate, sortReturRowsByDate } from './dateUtils';
import { formatSafeCsvCell } from './exportSafety';

export interface RecipientBatchGroup<T> {
  groupKey: string;
  admint: string;
  hpAdminRaw: string;
  normalizedPhone: string;
  rows: T[];
  warnings: string[];
  hasValidRecipientPhone: boolean;
}

export function normalizePhoneNumberForWa(phone: string | undefined): string {
  if (!phone) return '';
  const digits = phone.replace(/[^0-9]/g, '');
  if (digits.length < 8 || digits.length > 15) return '';
  if (digits.startsWith('0')) {
    return '62' + digits.substring(1);
  }
  if (digits.startsWith('62')) {
    return digits;
  }
  return digits;
}

/**
 * Splits a mixed batch of Order rows by verified `(admint, normalizedPhone)` recipient.
 * NEVER sends rows belonging to Admin B to Admin A's phone number!
 * Flags rows with missing/invalid phones or admin-phone mismatches.
 */
export function groupOrderRowsByRecipient(
  rows: ProcessedOrderRow[]
): RecipientBatchGroup<ProcessedOrderRow>[] {
  const groups = new Map<string, RecipientBatchGroup<ProcessedOrderRow>>();
  const adminToPhones = new Map<string, Set<string>>();

  for (const row of rows) {
    const admint = (row.admint || '-').trim() || '-';
    const hpRaw = (row.hpAdmin || '').trim();
    const normPhone = normalizePhoneNumberForWa(hpRaw);

    if (admint !== '-' && normPhone) {
      let set = adminToPhones.get(admint.toLowerCase());
      if (!set) {
        set = new Set<string>();
        adminToPhones.set(admint.toLowerCase(), set);
      }
      set.add(normPhone);
    }

    const groupKey = `${admint.toLowerCase()}::${normPhone || 'NO_PHONE'}`;
    let grp = groups.get(groupKey);
    if (!grp) {
      grp = {
        groupKey,
        admint,
        hpAdminRaw: hpRaw,
        normalizedPhone: normPhone,
        rows: [],
        warnings: [],
        hasValidRecipientPhone: Boolean(normPhone),
      };
      groups.set(groupKey, grp);
    }
    grp.rows.push(row);
    if (row.adminPhoneWarning && !grp.warnings.includes(row.adminPhoneWarning)) {
      grp.warnings.push(row.adminPhoneWarning);
    }
  }

  for (const grp of groups.values()) {
    if (!grp.hasValidRecipientPhone) {
      grp.warnings.push(
        `Nomor WA untuk Admin "${grp.admint}" kosong atau tidak valid. Perbarui di Master PCP & Depo sebelum mengirim.`
      );
    }
    const phoneSet = adminToPhones.get(grp.admint.toLowerCase());
    if (phoneSet && phoneSet.size > 1) {
      grp.warnings.push(
        `Admin "${grp.admint}" terdeteksi memiliki lebih dari satu nomor HP (${phoneSet.size} nomor berbeda). Pastikan tujuan pengiriman sudah benar.`
      );
    }
  }

  return Array.from(groups.values()).sort((a, b) => b.rows.length - a.rows.length);
}

/**
 * Splits a mixed batch of Retur rows by verified `(admint, normalizedPhone)` recipient.
 */
export function groupReturRowsByRecipient(
  rows: ProcessedReturRow[]
): RecipientBatchGroup<ProcessedReturRow>[] {
  const groups = new Map<string, RecipientBatchGroup<ProcessedReturRow>>();
  const adminToPhones = new Map<string, Set<string>>();

  for (const row of rows) {
    const admint = (row.admint || '-').trim() || '-';
    const hpRaw = (row.hpAdmin || '').trim();
    const normPhone = normalizePhoneNumberForWa(hpRaw);

    if (admint !== '-' && normPhone) {
      let set = adminToPhones.get(admint.toLowerCase());
      if (!set) {
        set = new Set<string>();
        adminToPhones.set(admint.toLowerCase(), set);
      }
      set.add(normPhone);
    }

    const groupKey = `${admint.toLowerCase()}::${normPhone || 'NO_PHONE'}`;
    let grp = groups.get(groupKey);
    if (!grp) {
      grp = {
        groupKey,
        admint,
        hpAdminRaw: hpRaw,
        normalizedPhone: normPhone,
        rows: [],
        warnings: [],
        hasValidRecipientPhone: Boolean(normPhone),
      };
      groups.set(groupKey, grp);
    }
    grp.rows.push(row);
  }

  for (const grp of groups.values()) {
    if (!grp.hasValidRecipientPhone) {
      grp.warnings.push(
        `Nomor WA untuk Admin "${grp.admint}" kosong atau tidak valid. Lengkapi di Master PCP & Depo.`
      );
    }
    const phoneSet = adminToPhones.get(grp.admint.toLowerCase());
    if (phoneSet && phoneSet.size > 1) {
      grp.warnings.push(
        `Admin "${grp.admint}" memiliki ${phoneSet.size} nomor HP berbeda pada batch ini.`
      );
    }
  }

  return Array.from(groups.values()).sort((a, b) => b.rows.length - a.rows.length);
}

export function getUniquePoRows(rows: ProcessedOrderRow[]): ProcessedOrderRow[] {
  const map = new Map<string, ProcessedOrderRow>();
  for (const r of rows) {
    const key = `${r.noPoIdh}_${r.principal}_${r.statusProduk}_${r.tglPoIdh}`;
    if (!map.has(key)) map.set(key, r);
  }
  return Array.from(map.values());
}

export function formatSingleRowForWhatsApp(
  row: ProcessedOrderRow,
  options: { includeHeader?: boolean; customNote?: string } = {}
): string {
  const { includeHeader = true, customNote } = options;
  const statusLabel = row.isStatusBlank ? 'OPEN (BELUM KONFIRMASI)' : row.statusProduk.toUpperCase();
  const lines: string[] = [];

  if (includeHeader) {
    lines.push('📦 *DATA ORDERAN PO IDH*');
    lines.push('──────────────────────────────');
  }

  lines.push(`📅 *TGL PO      :* ${row.tglPoIdh}`);
  lines.push(`🔢 *Nomor PO    :* #${row.noPoIdh}`);
  lines.push(`🏪 *Nama Outlet :* ${row.namaPelanggan}`);
  lines.push(`🏷️ *ProdOk      :* ${row.prodOk}`);
  lines.push(`🏢 *Principal   :* ${row.principal}`);
  lines.push(`🚚 *Titik Kirim :* ${row.titikKirim}`);
  lines.push(`👤 *Nama Admint :* ${row.admint}`);
  lines.push(`⚡ *Status Produk:* *${statusLabel}*`);

  if (customNote && customNote.trim()) {
    lines.push('──────────────────────────────');
    lines.push(`📝 *Catatan     :* ${customNote.trim()}`);
  }

  return lines.join('\n');
}

export function formatMultipleRowsForWhatsApp(
  rows: ProcessedOrderRow[],
  options: {
    title?: string;
    deduplicateByPo?: boolean;
    deduplicatePo?: boolean;
    maxPreviewItems?: number;
  } = {}
): string {
  if (rows.length === 0) return '';
  if (rows.length === 1) return formatSingleRowForWhatsApp(rows[0]);

  const chronologicallySorted = sortOrderRowsByDate(rows, 'asc');
  const shouldDedup = options.deduplicateByPo || options.deduplicatePo;
  const fullList = shouldDedup ? getUniquePoRows(chronologicallySorted) : chronologicallySorted;
  const totalCount = fullList.length;

  const listToFormat =
    options.maxPreviewItems && fullList.length > options.maxPreviewItems
      ? fullList.slice(0, options.maxPreviewItems)
      : fullList;

  const title =
    options.title ||
    `📋 *DAFTAR ORDER IDH (${totalCount.toLocaleString('id-ID')} ORDERAN PO IDH PERLU TINDAKAN)*`;
  const lines: string[] = [];
  lines.push(title);
  lines.push(
    `🕒 Dicetak pada: ${getTodayWitaDMY()} | Total: ${totalCount.toLocaleString('id-ID')} ORDERAN PO IDH`
  );
  lines.push('══════════════════════════════');

  for (let idx = 0; idx < listToFormat.length; idx++) {
    const row = listToFormat[idx];
    const statusText = row.isStatusBlank ? 'OPEN' : row.statusProduk;
    lines.push(`*#${idx + 1}. Nomor PO: ${row.noPoIdh}* | *TGL PO:* ${row.tglPoIdh}`);
    lines.push(`• *Nama Outlet:* ${row.namaPelanggan}`);
    lines.push(`• *ProdOk:* ${row.prodOk} | *Nama Admint:* ${row.admint}`);
    lines.push(`• *Principal:* ${row.principal}`);
    lines.push(`• *Titik Kirim:* ${row.titikKirim}`);
    lines.push(`• *Status Produk:* ${statusText}`);
    if (idx < listToFormat.length - 1) {
      lines.push('──────────────────────────────');
    }
  }

  if (options.maxPreviewItems && totalCount > options.maxPreviewItems) {
    lines.push('══════════════════════════════');
    lines.push(
      `... _(Pratinjau ${options.maxPreviewItems} dari ${totalCount.toLocaleString('id-ID')} baris. Gunakan tombol Salin / Kirim per Bagian untuk menyertakan seluruh baris.)_`
    );
  }

  lines.push('══════════════════════════════');
  lines.push('_Mohon segera dicek dan ditindaklanjuti. Terima kasih._ 🙏');

  return lines.join('\n');
}

export function formatSingleReturForWhatsApp(
  row: ProcessedReturRow,
  customNote?: string
): string {
  const statusLabel = row.statusKonfirmasi || row.statusRetur || 'Belum dikonfirmasi';
  const lines: string[] = [];
  lines.push('🔄 *PENGAJUAN RETUR & TUKAR BARANG IDH*');
  lines.push('──────────────────────────────');
  lines.push(`🔢 *No. Pengajuan :* No. ${row.idPengajuan}`);
  lines.push(`📅 *Waktu         :* ${row.waktuPengajuan}`);
  lines.push(`🏪 *Pelanggan     :* ${row.namaPelanggan}`);
  lines.push(`🏢 *Principal     :* ${row.principal}`);
  lines.push(`🏷️ *ProdOk        :* ${row.prodOk} | *Admint:* ${row.admint}`);
  lines.push(`🚚 *Titik Kirim   :* ${row.titikKirim}`);
  lines.push(`📦 *Σ Retur       :* ${row.sumRetur} item | *Σ Tukar:* ${row.sumTukar} item`);
  lines.push(`⚡ *Status Konfirm:* ⚡ *${statusLabel}*`);
  if (row.statusDariPelanggan) {
    lines.push(`💬 *Catatan Toko  :* ${row.statusDariPelanggan}`);
  }

  if (Array.isArray(row.items) && row.items.length > 0) {
    lines.push('──────────────────────────────');
    lines.push('*Rincian Barang:*');
    row.items.forEach((it, i) => {
      lines.push(
        `${i + 1}. [${(it.tipePengajuan || 'Retur').toUpperCase()}] ${it.namaProduk} — *${it.kuantitas} ${it.satuan}* (${it.kondisiProduk || '-'})`
      );
    });
  }

  if (customNote && customNote.trim()) {
    lines.push('──────────────────────────────');
    lines.push(`📝 *Catatan Admin :* ${customNote.trim()}`);
  }

  lines.push('──────────────────────────────');
  lines.push('_Mohon segera dikonfirmasi pengajuan Retur/Tukar IDH ini. Terima kasih._ 🙏');
  return lines.join('\n');
}

export function formatMultipleReturForWhatsApp(
  rows: ProcessedReturRow[],
  customTitle?: string,
  maxPreviewItems?: number
): string {
  if (rows.length === 0) return '';
  if (rows.length === 1) return formatSingleReturForWhatsApp(rows[0]);

  const sortedRows = sortReturRowsByDate(rows, 'asc');
  const totalCount = sortedRows.length;
  const listToFormat =
    maxPreviewItems && sortedRows.length > maxPreviewItems
      ? sortedRows.slice(0, maxPreviewItems)
      : sortedRows;

  const title =
    customTitle ||
    `🔄 *DAFTAR RETUR & TUKAR BARANG PELANGGAN IDH (${totalCount.toLocaleString('id-ID')} PENGAJUAN BELUM DIKONFIRMASI)*`;
  const lines: string[] = [];
  lines.push(title);
  lines.push(
    `🕒 Dicetak pada: ${getTodayWitaDMY()} | Total: ${totalCount.toLocaleString('id-ID')} Pengajuan`
  );
  lines.push('══════════════════════════════');

  listToFormat.forEach((row, idx) => {
    const statusLabel = row.statusKonfirmasi || row.statusRetur || 'Belum dikonfirmasi';
    lines.push(`*#${idx + 1}. No. ${row.idPengajuan}* | ${row.waktuPengajuan}`);
    lines.push(`• *Pelanggan:* ${row.namaPelanggan}`);
    lines.push(`• *Principal:* ${row.principal}`);
    lines.push(`• *ProdOk:* ${row.prodOk} | *Admint:* ${row.admint} | *Titik Kirim:* ${row.titikKirim}`);
    lines.push(`• *Σ Retur:* ${row.sumRetur} | *Σ Tukar:* ${row.sumTukar}`);
    lines.push(`• *Status Konfirmasi:* ⚡ ${statusLabel}`);
    if (row.statusDariPelanggan) {
      lines.push(`• *Status Pelanggan:* ${row.statusDariPelanggan}`);
    }
    if (Array.isArray(row.items) && row.items.length > 0) {
      const itemSummary = row.items
        .map((it) => `${it.namaProduk} (${it.kuantitas} ${it.satuan} - ${it.tipePengajuan})`)
        .join('; ');
      lines.push(`• *Produk:* ${itemSummary}`);
    }
    if (idx < listToFormat.length - 1) {
      lines.push('──────────────────────────────');
    }
  });

  lines.push('══════════════════════════════');
  lines.push('_Mohon segera dikonfirmasi pengajuan Retur & Tukar IDH di atas. Terima kasih._ 🙏');

  return lines.join('\n');
}

/**
 * Splits long WhatsApp messages cleanly into numbered parts (`Bagian 1/N`) respecting URL length
 * limits WITHOUT dropping or silently truncating any order/retur rows!
 */
export function splitWhatsAppMessageIntoParts(
  fullMessage: string,
  maxEncodedPartLength = 3500
): string[] {
  if (!fullMessage) return [];
  if (encodeURIComponent(fullMessage).length <= maxEncodedPartLength) {
    return [fullMessage];
  }

  const lines = fullMessage.split('\n');
  const rawParts: string[] = [];
  let currentLines: string[] = [];

  for (const line of lines) {
    const candidate = currentLines.length > 0 ? `${currentLines.join('\n')}\n${line}` : line;
    // Leave 180 encoded chars headroom for the "[Bagian X/Y]" header
    if (
      currentLines.length > 0 &&
      encodeURIComponent(candidate).length > Math.max(400, maxEncodedPartLength - 180)
    ) {
      rawParts.push(currentLines.join('\n'));
      currentLines = [line];
    } else {
      currentLines.push(line);
    }
  }
  if (currentLines.length > 0) {
    rawParts.push(currentLines.join('\n'));
  }

  if (rawParts.length <= 1) return rawParts;
  return rawParts.map(
    (body, idx) => `*[Bagian ${idx + 1}/${rawParts.length}]*\n${body}`
  );
}

/**
 * Safe CSV Blob generator with spreadsheet formula-injection neutralization on headers & free text.
 */
export function buildLargeOrdersCsvBlob(rows: ProcessedOrderRow[]): Blob {
  const headers = [
    'TGL PO',
    'Nomor PO',
    'Nama Outlet',
    'ProdOk',
    'Divisi',
    'Nama Principal',
    'Titik Kirim',
    'Nama Admint',
    'Status Produk',
  ];

  const blobParts: BlobPart[] = [
    '\uFEFF' + headers.map((h) => formatSafeCsvCell(h, { isHeader: true })).join(',') + '\n',
  ];
  const CHUNK = 5000;

  for (let i = 0; i < rows.length; i += CHUNK) {
    const slice = rows.slice(i, i + CHUNK);
    const lines: string[] = [];
    for (let j = 0; j < slice.length; j++) {
      const row = slice[j];
      lines.push(
        [
          formatSafeCsvCell(row.tglPoIdh),
          formatSafeCsvCell(row.noPoIdh),
          formatSafeCsvCell(row.namaPelanggan),
          formatSafeCsvCell(row.prodOk),
          formatSafeCsvCell(row.divisi || '-'),
          formatSafeCsvCell(row.principal),
          formatSafeCsvCell(row.titikKirim),
          formatSafeCsvCell(row.admint),
          formatSafeCsvCell(row.isStatusBlank ? 'OPEN' : row.statusProduk),
        ].join(',')
      );
    }
    blobParts.push(lines.join('\n') + '\n');
  }

  return new Blob(blobParts, { type: 'text/csv;charset=utf-8;' });
}

export function generateWhatsAppWebUrl(phone: string | undefined, text: string): string {
  const normalizedPhone = normalizePhoneNumberForWa(phone);
  const encodedText = encodeURIComponent(text);
  if (normalizedPhone) {
    return `https://wa.me/${normalizedPhone}?text=${encodedText}`;
  }
  return `https://wa.me/?text=${encodedText}`;
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // continue to fallback
  }

  try {
    const textArea = document.createElement('textarea');
    textArea.value = text;
    textArea.style.position = 'fixed';
    textArea.style.left = '-999999px';
    textArea.style.top = '-999999px';
    textArea.setAttribute('readonly', '');
    document.body.appendChild(textArea);
    textArea.select();
    const successful = document.execCommand('copy');
    document.body.removeChild(textArea);
    return successful;
  } catch {
    return false;
  }
}
