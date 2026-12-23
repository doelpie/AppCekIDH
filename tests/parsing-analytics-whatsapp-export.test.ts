import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import {
  toIsoDateString,
  subtractMonthsIso,
} from '../src/utils/dateUtils';
import {
  classifyOrderStatus,
  parseNormalizedNumber,
} from '../src/utils/parsingUtils';
import {
  parseCsvFileWithSummary,
  parseReturCsvFileWithSummary,
} from '../src/utils/csvParser';
import {
  DEFAULT_MASTER_DEPO,
  DEFAULT_MASTER_DPS,
  DEFAULT_MASTER_PRINCIPAL_CATALOG,
} from '../src/data/masterPcpData';
import {
  reapplyPrincipalLookupToClosingDataset,
  decodeClosingLine,
  sanitizeClosingCell,
} from '../src/utils/closingParser';
import { computeClosingPeriodAnalytics } from '../src/utils/closingAnalytics';
import { getUniqueColumnValues } from '../src/utils/pivotEngine';
import {
  groupOrderRowsByRecipient,
  groupReturRowsByRecipient,
  splitWhatsAppMessageIntoParts,
} from '../src/utils/whatsappFormatter';
import { isCompletedFollowUpStatus } from '../src/utils/followUpUtils';
import {
  formatSafeCsvCell,
  neutralizeSpreadsheetFormula,
  toSafeExcelCellValue,
} from '../src/utils/exportSafety';
import type { ClosingDataset, ProcessedOrderRow, ProcessedReturRow } from '../src/types';

function encodeRow(cells: string[]): string {
  return cells.map((c) => sanitizeClosingCell(c)).join('\t');
}

describe('Parsing Accuracy, Date/Number/Status Rules, Mondelez+Cadbury, Pivot Cache, WhatsApp Safety & Exports', () => {
  it('parses Indonesian & international numbers consistently (Rp 25.000, 1,5, negatives, zero)', () => {
    assert.equal(parseNormalizedNumber('Rp 25.000'), 25000);
    assert.equal(parseNormalizedNumber('1,5'), 1.5);
    assert.equal(parseNormalizedNumber('-12.500,75'), -12500.75);
    assert.equal(parseNormalizedNumber('0'), 0);
    assert.equal(parseNormalizedNumber('1,250.50'), 1250.5);
  });

  it('rejects impossible calendar dates (31 Feb) and clamps month-end lookbacks accurately', () => {
    assert.equal(toIsoDateString('2026-02-31'), '');
    assert.equal(toIsoDateString('31/02/2026'), '');
    assert.equal(toIsoDateString('29/02/2026'), '');
    assert.equal(toIsoDateString('29/02/2024'), '2024-02-29');
    assert.equal(toIsoDateString('31/05/2026'), '2026-05-31');

    // Month-end clamping: May 31 minus 3 months -> Feb 28 (non-leap) and Feb 29 (leap)
    assert.equal(subtractMonthsIso('2026-05-31', 3), '2026-02-28');
    assert.equal(subtractMonthsIso('2024-05-31', 3), '2024-02-29');
  });

  it('flags unknown statuses explicitly instead of misclassifying as OPEN and preserves TGL PO when only date column', async () => {
    assert.equal(classifyOrderStatus('Menunggu Approval Gudang'), 'unknown');
    assert.equal(classifyOrderStatus(''), 'open');
    assert.equal(classifyOrderStatus('Confirmed'), 'confirmed');
    assert.equal(classifyOrderStatus('Canceled'), 'canceled');

    const csv = [
      'TGL PO,IDH #PO,Nama Pelanggan,Principal,Nama Produk,Titik Kirim,Status Produk',
      '15/05/2026,000123,TOKO HARAPAN,Mondelez,Cadbury Dairy Milk 62g,DENPASAR,Pending Gudang',
      '15/05/2026,000124,TOKO HARAPAN,Mondelez,Oreo Original 120g,DENPASAR,',
    ].join('\n');

    const { rows } = await parseCsvFileWithSummary(
      csv,
      DEFAULT_MASTER_DPS,
      DEFAULT_MASTER_DEPO,
      'auto',
      undefined,
      { mode: 'raw_all', isRawCsvText: true }
    );
    assert.equal(rows.length, 2);

    // Preserved TGL PO (short DMY format)
    assert.equal(rows[0].tglPoIdh, '15-05-2026');
    // Unknown status NOT misclassified as OPEN
    assert.equal(rows[0].statusKind, 'unknown');
    assert.equal(rows[0].isStatusBlank, false);
    assert.equal(rows[0].needsStatusReview, true);

    // Mondelez + Cadbury -> Mondelez (Cadbury); Mondelez + Oreo stays Mondelez!
    assert.equal(rows[0].principal, 'Mondelez (Cadbury)');
    assert.equal(rows[0].prodOk, 'CDB');
    assert.equal(rows[0].divisi, 'Confectionery');
    assert.equal(rows[1].principal, 'Mondelez');
    assert.equal(rows[1].prodOk, 'MDZ');
    assert.equal(rows[1].statusKind, 'open');
    assert.equal(rows[1].isStatusBlank, true);
  });

  it('applies Mondelez+Cadbury rule consistently in Retur and Closing enrichment', async () => {
    const returCsv = [
      'ID Pengajuan,Waktu Pengajuan,Nama Pelanggan,Nama Principal,Nama Produk,Kota/Kab Pelanggan,Tipe Pengajuan,Kuantitas,Satuan,Status Retur',
      'RET-01,2026-05-10,TOKO A,Mondelez,Cadbury Cashew Nut,Denpasar,return,2,PCS,Belum dikonfirmasi',
      'RET-02,2026-05-10,TOKO B,Mondelez,Kraft Cheddar,Denpasar,return,3,PCS,Belum dikonfirmasi',
    ].join('\n');

    const { rows: returs } = await parseReturCsvFileWithSummary(
      returCsv,
      DEFAULT_MASTER_DPS,
      DEFAULT_MASTER_DEPO,
      'auto',
      true
    );
    assert.equal(returs.length, 2);
    assert.equal(returs[0].principal, 'Mondelez (Cadbury)');
    assert.equal(returs[0].prodOk, 'CDB');
    assert.equal(returs[1].principal, 'Mondelez');
    assert.equal(returs[1].prodOk, 'MDZ');

    const headers = ['TGL PO', 'Principal', 'Nama Produk', 'Nama Pelanggan', 'Titik Kirim', 'IDH #PO', 'Status Produk'];
    const lines = [
      encodeRow(['10/05/2026', 'Mondelez', 'Cadbury 30g', 'TOKO SAMA', 'DENPASAR', 'PO-1', 'Confirmed']),
      encodeRow(['10/05/2026', 'Mondelez', 'Oreo Vanila', 'TOKO SAMA', 'SINGARAJA', '', 'Confirmed']),
    ];
    const baseDs: ClosingDataset = {
      headers,
      compactLines: lines,
      batches: [],
      revision: 1,
    };
    const enriched = reapplyPrincipalLookupToClosingDataset(
      baseDs,
      DEFAULT_MASTER_PRINCIPAL_CATALOG,
      DEFAULT_MASTER_DPS,
      DEFAULT_MASTER_DEPO,
      'auto'
    );
    const pIdx = enriched.headers.indexOf('Principal');
    assert.equal(decodeClosingLine(enriched.compactLines[0])[pIdx], 'Mondelez (Cadbury)');
    assert.equal(decodeClosingLine(enriched.compactLines[1])[pIdx], 'Mondelez');

    // Distinct outlet keys (same outlet name in DENPASAR vs SINGARAJA) & blank PO separation
    const analytics = computeClosingPeriodAnalytics(enriched, '3m');
    assert.equal(analytics.outlets.length, 2, 'Identical outlet names in different depots must remain distinct');
    assert.notEqual(analytics.outlets[0].outletKey, analytics.outlets[1].outletKey);
    assert.equal(analytics.uniquePoCount, 1);
    assert.equal(analytics.missingPoRowCount, 1);
  });

  it('invalidates Pivot unique-value cache on equal-size dataset revision change', () => {
    const headers = ['Divisi', 'Status'];
    const linesRev1 = [encodeRow(['DIV_A', 'OPEN']), encodeRow(['DIV_B', 'OPEN'])];
    const linesRev2 = [encodeRow(['DIV_X', 'OPEN']), encodeRow(['DIV_Y', 'OPEN'])];

    const u1 = getUniqueColumnValues(headers, linesRev1, 'Divisi', 1);
    assert.deepEqual(u1, ['DIV_A', 'DIV_B']);

    // Same row count (2 rows) and even same mutated array reference with bumped revision
    const sameRef = [...linesRev1];
    getUniqueColumnValues(headers, sameRef, 'Divisi', 1);
    sameRef[0] = linesRev2[0];
    sameRef[1] = linesRev2[1];
    const u2 = getUniqueColumnValues(headers, sameRef, 'Divisi', 2);
    assert.deepEqual(u2, ['DIV_X', 'DIV_Y']);
  });

  it('splits WhatsApp batches by recipient, numbers long multi-part messages without dropping rows, and excludes pending/canceled from completed counts', () => {
    const orders: ProcessedOrderRow[] = [
      {
        rowId: 'o1',
        tglPoIdh: '01-05-2026',
        noPoIdh: 'PO1',
        namaPelanggan: 'TOKO 1',
        prodOk: 'P1',
        principal: 'PR1',
        titikKirim: 'DENPASAR',
        admint: 'Admin Alpha',
        hpAdmin: '08000001111',
        statusProduk: 'OPEN',
        isStatusBlank: true,
      },
      {
        rowId: 'o2',
        tglPoIdh: '01-05-2026',
        noPoIdh: 'PO2',
        namaPelanggan: 'TOKO 2',
        prodOk: 'P2',
        principal: 'PR2',
        titikKirim: 'SINGARAJA',
        admint: 'Admin Beta',
        hpAdmin: '08000002222',
        statusProduk: 'OPEN',
        isStatusBlank: true,
      },
    ];

    const groups = groupOrderRowsByRecipient(orders);
    assert.equal(groups.length, 2, 'Mixed selection must split into separate per-recipient groups');
    assert.equal(groups.some((g) => g.admint === 'Admin Alpha' && g.rows.length === 1), true);
    assert.equal(groups.some((g) => g.admint === 'Admin Beta' && g.rows.length === 1), true);

    const returs: ProcessedReturRow[] = [
      {
        rowId: 'r1',
        idPengajuan: 'R1',
        waktuPengajuan: '2026-05-01',
        tglPengajuan: '01-05-2026',
        idPelanggan: 'C1',
        namaPelanggan: 'T1',
        alamatPelanggan: 'Jl. Contoh 1',
        kotaKab: 'Denpasar',
        hpPelanggan: '08000000001',
        principal: 'PR1',
        prodOk: 'P1',
        titikKirim: 'DENPASAR',
        admint: 'Admin Alpha',
        hpAdmin: '08000001111',
        sumRetur: 1,
        sumTukar: 0,
        totalQtyRetur: 2,
        totalQtyTukar: 0,
        statusRetur: 'Belum dikonfirmasi',
        statusKonfirmasi: 'Belum dikonfirmasi',
        statusDariPelanggan: '',
        catatanPelanggan: '',
        items: [],
      },
      {
        rowId: 'r2',
        idPengajuan: 'R2',
        waktuPengajuan: '2026-05-01',
        tglPengajuan: '01-05-2026',
        idPelanggan: 'C2',
        namaPelanggan: 'T2',
        alamatPelanggan: 'Jl. Contoh 2',
        kotaKab: 'Tabanan',
        hpPelanggan: '08000000002',
        principal: 'PR2',
        prodOk: 'P2',
        titikKirim: 'TABANAN',
        admint: 'Admin Beta',
        hpAdmin: '',
        sumRetur: 1,
        sumTukar: 0,
        totalQtyRetur: 1,
        totalQtyTukar: 0,
        statusRetur: 'Belum dikonfirmasi',
        statusKonfirmasi: 'Belum dikonfirmasi',
        statusDariPelanggan: '',
        catatanPelanggan: '',
        items: [],
      },
    ];
    const returGroups = groupReturRowsByRecipient(returs);
    assert.equal(returGroups.length, 2);
    const missingPhoneGroup = returGroups.find((g) => g.admint === 'Admin Beta');
    assert.equal(missingPhoneGroup?.hasValidRecipientPhone, false);
    assert.ok((missingPhoneGroup?.warnings.length || 0) > 0);

    // Multi-part splitting keeps all lines and adds [Bagian X/Y]
    const longMsg = Array.from({ length: 40 }, (_, i) => `Baris Order #${i + 1}: Item Uji Lengkap`).join('\n');
    const parts = splitWhatsAppMessageIntoParts(longMsg, 500);
    assert.ok(parts.length >= 2);
    assert.ok(parts[0].includes('[Bagian 1/'));
    const combined = parts.join('\n');
    assert.ok(combined.includes('Baris Order #1:'));
    assert.ok(combined.includes('Baris Order #40:'));

    // Completed follow-up status check
    assert.equal(isCompletedFollowUpStatus('wa_sent'), true);
    assert.equal(isCompletedFollowUpStatus('confirmed'), true);
    assert.equal(isCompletedFollowUpStatus('pending'), false);
    assert.equal(isCompletedFollowUpStatus('canceled'), false);
  });

  it('neutralizes CSV formula injection and preserves safe text, numeric types, and leading-zero IDs in exceljs XLSX', async () => {
    const payloads = ['=CMD|"/C calc"!A0', '+SUM(1,2)', '-2+3', '@HYPERLINK("x")', '\t=1+1', '\r=1+1'];
    for (const p of payloads) {
      const neutralized = neutralizeSpreadsheetFormula(p);
      assert.ok(neutralized.startsWith("'"), `Expected formula neutralization for ${JSON.stringify(p)}`);
      const csvCell = formatSafeCsvCell(p);
      assert.ok(csvCell.startsWith('"\''), `Expected formula-safe quoted CSV cell for ${JSON.stringify(p)}`);
    }

    // Build an exceljs workbook using toSafeExcelCellValue and verify round-trip types & safety
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Export');
    ws.addRow([
      toSafeExcelCellValue('=1+1'),
      toSafeExcelCellValue('001234', { forceText: true }),
      toSafeExcelCellValue(parseNormalizedNumber('Rp 25.000')),
    ]);

    const buf = await wb.xlsx.writeBuffer();
    const wbRead = new ExcelJS.Workbook();
    await wbRead.xlsx.load(buf);
    const row1 = wbRead.getWorksheet('Export')!.getRow(1);

    assert.equal(row1.getCell(1).value, "'=1+1");
    assert.equal(row1.getCell(2).value, '001234');
    assert.equal(typeof row1.getCell(2).value, 'string');
    assert.equal(row1.getCell(3).value, 25000);
    assert.equal(typeof row1.getCell(3).value, 'number');
  });
});
