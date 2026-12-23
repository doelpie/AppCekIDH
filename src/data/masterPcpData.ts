import {
  MasterPcpEntry,
  MasterDepoEntry,
  MasterPrincipalCatalogEntry,
} from '../types';

/**
 * FICTIONAL SYNTHETIC FIXTURES ONLY.
 * Real operational admin names and phone numbers are NEVER bundled in client source code;
 * real Master PCP / Depo / Principal data is loaded exclusively from authorized Firestore/API
 * after Firebase Authentication + active membership verification.
 *
 * These synthetic fixtures are used strictly for:
 *  - isolated Sample Mode ("Data Contoh") without touching live data, and
 *  - deterministic automated tests (preserving the Mondelez vs Mondelez (Cadbury) rule).
 */
export const SAMPLE_MASTER_DPS: MasterPcpEntry[] = [
  {
    id: 'sample_dps_1',
    titikKirim: 'DENPASAR',
    principal: 'Mondelez',
    prdOk: 'MDZ',
    divisi: 'Food',
    admin: 'Admin Contoh Alpha',
    nd: 'ND-CONTOH-01',
    noHp: '6280000000101',
  },
  {
    id: 'sample_dps_2',
    titikKirim: 'DENPASAR',
    principal: 'Mondelez (Cadbury)',
    prdOk: 'CDB',
    divisi: 'Confectionery',
    admin: 'Admin Contoh Beta',
    nd: 'ND-CONTOH-02',
    noHp: '6280000000102',
  },
  {
    id: 'sample_dps_3',
    titikKirim: 'SINGARAJA',
    principal: 'Mondelez',
    prdOk: 'MDZ',
    divisi: 'Food',
    admin: 'Admin Contoh Utara',
    nd: 'ND-CONTOH-01',
    noHp: '6280000000103',
  },
  {
    id: 'sample_dps_4',
    titikKirim: 'SINGARAJA',
    principal: 'Mondelez (Cadbury)',
    prdOk: 'CDB',
    divisi: 'Confectionery',
    admin: 'Admin Contoh Utara CDB',
    nd: 'ND-CONTOH-02',
    noHp: '6280000000104',
  },
  {
    id: 'sample_dps_5',
    titikKirim: 'DENPASAR',
    principal: 'PT Contoh Pangan Nusantara',
    prdOk: 'CPN',
    divisi: 'Local 1',
    admin: 'Admin Contoh Gamma',
    nd: 'ND-CONTOH-03',
    noHp: '6280000000105',
  },
  {
    id: 'sample_dps_6',
    titikKirim: 'KLUNGKUNG',
    principal: 'PT Contoh Pangan Nusantara',
    prdOk: 'CPN',
    divisi: 'Local 1',
    admin: 'Admin Contoh Timur',
    nd: 'ND-CONTOH-03',
    noHp: '6280000000106',
  },
  {
    id: 'sample_dps_7',
    titikKirim: 'DENPASAR',
    principal: 'PT Contoh Minuman Segar',
    prdOk: 'CMS',
    divisi: 'Beverage',
    admin: 'Admin Contoh Delta',
    nd: 'ND-CONTOH-04',
    noHp: '6280000000107',
  },
];

export const SAMPLE_MASTER_DEPO: MasterDepoEntry[] = [
  {
    id: 'sample_depo_dps',
    titikKirim: 'DENPASAR',
    area: 'DPS',
    alamat: 'Jl. Contoh Distribusi No. 1, Denpasar',
    latLong: '-8.6705, 115.2126',
    admint: 'Admin Depo Contoh DPS',
    noHp: '6280000000201',
  },
  {
    id: 'sample_depo_sgr',
    titikKirim: 'SINGARAJA',
    area: 'SGR',
    alamat: 'Jl. Contoh Utara No. 2, Singaraja',
    latLong: '-8.1120, 115.0882',
    admint: 'Admin Depo Contoh SGR',
    noHp: '6280000000202',
  },
  {
    id: 'sample_depo_klk',
    titikKirim: 'KLUNGKUNG',
    area: 'KLK',
    alamat: 'Jl. Contoh Timur No. 3, Klungkung',
    latLong: '-8.5349, 115.4024',
    admint: 'Admin Depo Contoh KLK',
    noHp: '6280000000203',
  },
  {
    id: 'sample_depo_ngr',
    titikKirim: 'NEGARA',
    area: 'NGR',
    alamat: 'Jl. Contoh Barat No. 4, Negara',
    latLong: '-8.3563, 114.6186',
    admint: 'Admin Depo Contoh NGR',
    noHp: '6280000000204',
  },
  {
    id: 'sample_depo_krs',
    titikKirim: 'KARANGASEM',
    area: 'KRS',
    alamat: 'Jl. Contoh Karangasem No. 5, Amlapura',
    latLong: '-8.4465, 115.6128',
    admint: 'Admin Depo Contoh KRS',
    noHp: '6280000000205',
  },
];

export const SAMPLE_MASTER_PRINCIPAL_CATALOG: MasterPrincipalCatalogEntry[] = [
  {
    id: 'sample_cat_1',
    principal: 'Mondelez',
    prdOk: 'MDZ',
    divisi: 'Food',
    nd: 'ND-CONTOH-01',
  },
  {
    id: 'sample_cat_2',
    principal: 'Mondelez (Cadbury)',
    prdOk: 'CDB',
    divisi: 'Confectionery',
    nd: 'ND-CONTOH-02',
  },
  {
    id: 'sample_cat_3',
    principal: 'PT Contoh Pangan Nusantara',
    prdOk: 'CPN',
    divisi: 'Local 1',
    nd: 'ND-CONTOH-03',
  },
  {
    id: 'sample_cat_4',
    principal: 'PT Contoh Minuman Segar',
    prdOk: 'CMS',
    divisi: 'Beverage',
    nd: 'ND-CONTOH-04',
  },
];

// Exported under legacy names ONLY as clearly fictional synthetic fixtures (zero real contacts)
export const DEFAULT_MASTER_DPS: MasterPcpEntry[] = SAMPLE_MASTER_DPS;
export const DEFAULT_MASTER_DEPO: MasterDepoEntry[] = SAMPLE_MASTER_DEPO;
export const DEFAULT_MASTER_PRINCIPAL_CATALOG: MasterPrincipalCatalogEntry[] =
  SAMPLE_MASTER_PRINCIPAL_CATALOG;
