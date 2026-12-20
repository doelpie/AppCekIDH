export interface MasterPcpEntry {
  id: string;
  titikKirim: string; // DENPASAR, SINGARAJA, NEGARA, KLUNGKUNG, KARANGASEM, dll
  principal: string;
  prdOk: string;
  divisi?: string;
  admin: string;
  nd?: string;
  noHp?: string;
}

export interface MasterDepoEntry {
  id?: string;
  titikKirim: string; // Nama Titik Kirim
  area: string;
  alamat?: string; // Alamat Lengkap Titik Kirim
  latLong?: string; // Koordinat Long Lat Titik Kirim
  admint: string;
  noHp?: string;
}

export interface MasterPrincipalCatalogEntry {
  id: string;
  principal: string; // Nama Principal
  prdOk: string; // Nama Produk Ok
  divisi: string; // Nama Divisi
  nd?: string;
}

export interface RawCsvRow {
  Tanggal?: string;
  'IDH #PO'?: string;
  'Status Order'?: string;
  'Status Produk'?: string;
  'ID di distributor'?: string;
  'IDH ID'?: string;
  'Nama Pelanggan'?: string;
  'Alamat Pelanggan'?: string;
  'HP Pelanggan'?: string;
  'HP Ter-Verifikasi'?: string;
  Principal?: string;
  'Titik Kirim'?: string;
  [key: string]: string | undefined;
}

export interface ProcessedOrderRow {
  rowId: string;
  tglPoIdh: string; // tanpa jam
  noPoIdh: string;
  prodOk: string;
  divisi?: string;
  principal: string;
  namaProduk?: string;
  namaPelanggan: string;
  idPelanggan?: string;
  hpPelanggan?: string;
  alamatPelanggan?: string;
  titikKirim: string;
  admint: string;
  hpAdmin?: string; // Nomor HP Admin dari Master PCP & Depo
  adminDps?: string;
  adminDepo?: string;
  statusProduk: string; // 'OPEN' when blank/empty or original status
  isStatusBlank: boolean; // True if OPEN / blank / belum konfirmasi
}

export interface RawReturCsvRow {
  'ID Pengajuan'?: string;
  'Waktu Pengajuan'?: string;
  'ID Pelanggan'?: string;
  'ID di distributor'?: string;
  'ID di principal'?: string;
  'Semua ID'?: string;
  'No. nasional'?: string;
  'IDH ID Pelanggan'?: string;
  'Nama Pelanggan'?: string;
  'Alamat Pelanggan'?: string;
  'Kelurahan Pelanggan'?: string;
  'Kecamatan Pelanggan'?: string;
  'Kota/Kab Pelanggan'?: string;
  'Propinsi Pelanggan'?: string;
  'HP Pelanggan'?: string;
  'HP Ter-Verifikasi'?: string;
  'Email Pelanggan'?: string;
  'Status Retur'?: string;
  'Waktu Status Retur'?: string;
  'Status Permintaan'?: string;
  'Status Pengambilan'?: string;
  'Waktu Status Produk'?: string;
  'ID Produk'?: string;
  'Nama Produk'?: string;
  'Nama Principal'?: string;
  Kuantitas?: string;
  Satuan?: string;
  'Tipe Pengajuan'?: string; // 'return' | 'exchange'
  'Kondisi Produk'?: string;
  'Catatan Pelanggan'?: string;
  'Catatan Admin'?: string;
  [key: string]: string | undefined;
}

export interface ReturItemDetail {
  idProduk: string;
  namaProduk: string;
  kuantitas: number;
  satuan: string;
  tipePengajuan: string; // 'Retur' | 'Tukar'
  kondisiProduk: string;
  statusPermintaan: string;
  statusPengambilan: string;
  catatanPelanggan: string;
  catatanAdmin: string;
}

export interface ProcessedReturRow {
  idPengajuan: string;
  waktuPengajuan: string;
  tglPengajuan: string; // DD-MM-YYYY tanpa jam
  idPelanggan: string;
  namaPelanggan: string;
  alamatPelanggan: string;
  kotaKab: string;
  hpPelanggan: string;
  principal: string;
  prodOk: string;
  divisi?: string;
  titikKirim: string;
  admint: string;
  hpAdmin?: string; // Nomor HP Admin dari Master PCP & Depo
  sumRetur: number; // Σ RETUR (count of return items)
  sumTukar: number; // Σ TUKAR (count of exchange items)
  totalQtyRetur: number;
  totalQtyTukar: number;
  statusKonfirmasi: string; // e.g. 'Belum dikonfirmasi'
  statusRetur?: string; // alias of statusKonfirmasi for safety
  statusDariPelanggan: string;
  catatanPelanggan: string;
  items: ReturItemDetail[];
}

export type AdminResolutionMode = 'auto' | 'dps_first' | 'depo_first';

export type FollowUpFilterMode = 'all' | 'followed' | 'unfollowed';

export interface FilterState {
  statusFilter: 'all' | 'blank_only' | 'confirmed' | 'canceled';
  followUpFilter?: FollowUpFilterMode;
  principal: string;
  titikKirim: string;
  admint: string;
  searchQuery: string;
  dateFilter: string;
  startDate?: string; // YYYY-MM-DD
  endDate?: string; // YYYY-MM-DD
  sortOrder?: 'asc' | 'desc'; // 'asc' = Tanggal Terlama -> Terbaru
  selectedDates?: string[];
}

export type ClosingRow = Record<string, string>;

export interface ClosingUploadBatchMeta {
  uploadId: string;
  fileName: string;
  uploadedAt: string;
  rowCount: number;
  columnCount: number;
}

export interface ClosingDataset {
  headers: string[];
  compactLines: string[];
  batches: ClosingUploadBatchMeta[];
}

export type PivotAggregation = 'sum' | 'count' | 'count_distinct' | 'avg';

export interface PivotValueConfig {
  id: string;
  field: string;
  agg: PivotAggregation;
}

export interface PivotConfig {
  filterFields: string[];
  filterSelections: Record<string, string[]>; // empty array / missing key = All selected
  rowFields: string[];
  colFields: string[];
  valueFields: PivotValueConfig[];
}

export type UserRole = 'super_admin' | 'admin' | 'operator' | 'viewer';

export type MenuPermissionKey =
  | 'dashboard'
  | 'transaksi'
  | 'retur'
  | 'closing'
  | 'followup'
  | 'master'
  | 'users';

export type MainTabKey =
  | 'dashboard'
  | 'transaksi'
  | 'retur'
  | 'closing'
  | 'followup'
  | 'master'
  | 'users';

export interface AppUserRecord {
  id: string;
  username: string;
  fullName: string;
  email?: string;
  role: UserRole;
  passwordHash: string;
  passwordSalt: string;
  isActive: boolean;
  allowedMenus: MenuPermissionKey[];
  createdAt: string;
  updatedAt: string;
  lastLoginAt?: string;
}

export interface AppUserSession {
  id: string;
  username: string;
  fullName: string;
  email?: string;
  role: UserRole;
  isActive: boolean;
  allowedMenus: MenuPermissionKey[];
  lastLoginAt?: string;
}
