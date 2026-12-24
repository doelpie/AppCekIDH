import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  MasterDepoEntry,
  MasterPcpEntry,
  MasterPrincipalCatalogEntry,
} from '../src/types';
import {
  exportAllMasterToCsv,
  exportMasterPcpToCsv,
  exportMasterPrincipalCatalogToCsv,
  exportMasterDepoToCsv,
  parseAndDiffMasterCsv,
} from '../src/utils/masterCsvUtils';

const SAMPLE_DPS: MasterPcpEntry[] = [
  {
    id: 'pcp_001',
    titikKirim: 'DENPASAR',
    principal: 'PT ALPHA FIKTIF',
    prdOk: 'ALF',
    divisi: 'Local 1',
    admin: 'Rina Demo',
    nd: 'DSD',
    noHp: '+6281200001111',
  },
  {
    id: 'pcp_002',
    titikKirim: 'SINGARAJA',
    principal: 'Mondelez (Cadbury)',
    prdOk: 'CAD',
    divisi: 'Confectionery',
    admin: 'Budi Demo',
    nd: 'DPI',
    noHp: '6281300002222',
  },
];

const SAMPLE_CATALOG: MasterPrincipalCatalogEntry[] = [
  {
    id: 'cat_001',
    principal: 'PT ALPHA FIKTIF',
    prdOk: 'ALF',
    divisi: 'Local 1',
    nd: 'DSD',
  },
  {
    id: 'cat_002',
    principal: 'Mondelez (Cadbury)',
    prdOk: 'CAD',
    divisi: 'Confectionery',
    nd: 'DPI',
  },
];

const SAMPLE_DEPO: MasterDepoEntry[] = [
  {
    id: 'depo_dps',
    titikKirim: 'DENPASAR',
    area: 'DPS',
    alamat: 'Jl. Contoh Gudang No. 1, Denpasar',
    latLong: '-8.6345, 115.2065',
    admint: 'Admin DPS',
    noHp: '6281100003333',
  },
  {
    id: 'depo_sgr',
    titikKirim: 'SINGARAJA',
    area: 'SGR',
    alamat: 'Jl. Contoh Utara No. 2, Buleleng',
    latLong: '-8.1120, 115.0882',
    admint: '-',
    noHp: '',
  },
];

test('Export all master data to CSV includes unique IDs, all columns, and round-trips with 0 updates', () => {
  const csv = exportAllMasterToCsv({
    dpsList: SAMPLE_DPS,
    depoList: SAMPLE_DEPO,
    principalCatalog: SAMPLE_CATALOG,
  });

  // Verify UTF-8 BOM, headers, and unique IDs are exported
  assert.ok(csv.startsWith('\uFEFF'), 'CSV should include UTF-8 BOM');
  assert.ok(csv.includes('"tipe_master","id","titik_kirim","principal","produk_ok","divisi","admin","nd","no_hp","area","alamat","lat_long"'));
  assert.ok(csv.includes('"pcp_001"'));
  assert.ok(csv.includes('"cat_002"'));
  assert.ok(csv.includes('"depo_dps"'));

  // Re-importing unmodified export must detect every row as unchanged (including +62 phone & negative latLong)
  const diff = parseAndDiffMasterCsv({
    csvText: csv,
    fileName: 'master_all.csv',
    target: 'auto',
    existingDpsList: SAMPLE_DPS,
    existingDepoList: SAMPLE_DEPO,
    existingPrincipalCatalog: SAMPLE_CATALOG,
  });

  assert.equal(diff.totalRows, 6);
  assert.equal(diff.addedCount, 0);
  assert.equal(diff.updatedCount, 0);
  assert.equal(diff.invalidCount, 0);
  assert.equal(diff.unchangedCount, 6);
  assert.deepEqual(diff.mergedDpsList, SAMPLE_DPS);
  assert.deepEqual(diff.mergedPrincipalCatalog, SAMPLE_CATALOG);
});

test('Smart ID diff updates ONLY differing records, skips identical records, and adds new records', () => {
  const csv = [
    'tipe_master,id,titik_kirim,principal,produk_ok,divisi,admin,nd,no_hp,area,alamat,lat_long',
    // Identical to pcp_001 -> must be UNCHANGED
    'master_pcp,pcp_001,DENPASAR,PT ALPHA FIKTIF,ALF,Local 1,Rina Demo,DSD,+6281200001111,,,',
    // Modified pcp_002 (admin & no_hp changed) -> must be UPDATED
    'master_pcp,pcp_002,SINGARAJA,Mondelez (Cadbury),CAD,Confectionery,Sinta Baru,DPI,6281999998888,,,',
    // Brand new explicit ID -> must be ADDED
    'master_pcp,pcp_003,NEGARA,PT BETA FIKTIF,BTA,Local 2,Made Baru,DSD,6281777776666,,,',
    // Identical cat_001 -> must be UNCHANGED
    'master_principal_catalog,cat_001,,PT ALPHA FIKTIF,ALF,Local 1,,DSD,,,,',
    // Modified cat_002 (divisi changed) -> must be UPDATED
    'master_principal_catalog,cat_002,,Mondelez (Cadbury),CAD,Snacking,,DPI,,,,',
  ].join('\n');

  const diff = parseAndDiffMasterCsv({
    csvText: csv,
    fileName: 'partial_update.csv',
    target: 'auto',
    existingDpsList: SAMPLE_DPS,
    existingDepoList: SAMPLE_DEPO,
    existingPrincipalCatalog: SAMPLE_CATALOG,
  });

  assert.equal(diff.addedCount, 1);
  assert.equal(diff.updatedCount, 2);
  assert.equal(diff.unchangedCount, 2);
  assert.equal(diff.invalidCount, 0);

  // Verify ONLY pcp_002 changed in dpsList, pcp_001 untouched, pcp_003 appended
  assert.equal(diff.mergedDpsList.length, 3);
  assert.deepEqual(diff.mergedDpsList[0], SAMPLE_DPS[0]);
  assert.equal(diff.mergedDpsList[1].id, 'pcp_002');
  assert.equal(diff.mergedDpsList[1].admin, 'Sinta Baru');
  assert.equal(diff.mergedDpsList[1].noHp, '6281999998888');
  assert.equal(diff.mergedDpsList[2].id, 'pcp_003');
  assert.equal(diff.mergedDpsList[2].principal, 'PT BETA FIKTIF');

  // Verify diff metadata for updated pcp_002
  const updatedPcpItem = diff.items.find((i) => i.id === 'pcp_002');
  assert.ok(updatedPcpItem);
  assert.equal(updatedPcpItem.status, 'updated');
  assert.deepEqual(
    updatedPcpItem.changedFields.map((f) => f.field),
    ['admin', 'noHp']
  );

  // Verify ONLY cat_002 changed in principalCatalog
  assert.equal(diff.mergedPrincipalCatalog[0].divisi, 'Local 1');
  assert.equal(diff.mergedPrincipalCatalog[1].divisi, 'Snacking');

  // Existing depo records absent from CSV must remain preserved untouched
  assert.equal(diff.mergedDepoList.length, 2);
  assert.equal(diff.mergedDepoList[0].titikKirim, 'DENPASAR');
});

test('Indonesian standalone Principal/Admin/Divisi/Produk Ok/Nomor HP CSV auto-detects and generates safe IDs when blank', () => {
  const csv = [
    'ID Unik,Nama Principal,Produk Ok,Divisi,Nama Admin,Nomor HP',
    // Existing ID with no change (titik_kirim omitted -> inherits existing DENPASAR)
    'pcp_001,PT ALPHA FIKTIF,ALF,Local 1,Rina Demo,+6281200001111',
    // Blank ID -> generates Firestore-safe unique ID and adds new record
    ',PT GAMMA FIKTIF,GMA,Farmasi,Dewa Admin,6281555554444',
  ].join('\n');

  const diff = parseAndDiffMasterCsv({
    csvText: csv,
    fileName: 'import_principal_admin.csv',
    target: 'auto',
    existingDpsList: SAMPLE_DPS,
    existingDepoList: SAMPLE_DEPO,
    existingPrincipalCatalog: SAMPLE_CATALOG,
  });

  // Omitted optional columns (titik_kirim, nd) preserve existing values -> pcp_001 is strictly unchanged!
  assert.equal(diff.detectedTarget, 'master_pcp');
  assert.equal(diff.unchangedCount, 1);
  assert.equal(diff.updatedCount, 0);
  assert.equal(diff.addedCount, 1);
  assert.equal(diff.mergedDpsList[0].nd, 'DSD');
  const addedRow = diff.items.find((i) => i.status === 'added');
  assert.ok(addedRow);
  assert.match(addedRow.id, /^[a-zA-Z0-9_-]{1,128}$/);
  assert.equal(diff.mergedDpsList.length, 3);
  assert.equal(diff.mergedDpsList[2].titikKirim, 'DENPASAR');
  assert.equal(diff.mergedDpsList[2].noHp, '6281555554444');
});

test('Per-table CSV exports neutralize formula injection payloads', () => {
  const dangerousPcp: MasterPcpEntry[] = [
    {
      id: 'pcp_sec',
      titikKirim: 'DENPASAR',
      principal: '=CMD|\'/C calc\'!A0',
      prdOk: 'SEC',
      divisi: 'Local 1',
      admin: '@SUM(A1:A5)',
      noHp: '+628123456789',
    },
  ];
  const pcpCsv = exportMasterPcpToCsv(dangerousPcp);
  assert.ok(pcpCsv.includes(`"'=CMD|'/C calc'!A0"`));
  assert.ok(pcpCsv.includes(`"'@SUM(A1:A5)"`));
  assert.ok(pcpCsv.includes(`"'+628123456789"`));

  const catCsv = exportMasterPrincipalCatalogToCsv(SAMPLE_CATALOG);
  assert.ok(catCsv.includes('"id","principal","produk_ok","divisi","nd"'));

  const depoCsv = exportMasterDepoToCsv(SAMPLE_DEPO);
  assert.ok(depoCsv.includes('"id","titik_kirim","area","alamat","lat_long","admin","no_hp"'));
  assert.ok(depoCsv.includes(`"'-8.6345, 115.2065"`));
});
