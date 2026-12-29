export const BASE_ROLES = ['admin', 'user'];

/**
 * Dynamic permissions. `ketua_platform` dihapus karena konsep
 * platform tidak lagi dipakai (tabel platform juga dibuang).
 */
export const DYNAMIC_PERMISSIONS = [
    'ketua_divisi',
    'staf_kantor',
    'staf_alat',
    'sdm',
    'staf_sosmed',
];

/** Status lifecycle akun, dikelola oleh admin. */
export const ACCOUNT_STATUSES = ['pending', 'active', 'rejected', 'inactive', 'banned'];
export const SOCIAL_MEDIA_STATUSES = ['belum_tayang', 'terjadwal', 'sudah_tayang'];

export const TASK_STATUSES = ['todo', 'in_progress', 'review', 'done', 'cancelled'];
export const TASK_PRIORITIES = ['low', 'medium', 'high', 'urgent'];
export const IZIN_STATUSES = ['pending', 'approved', 'rejected'];
/** 'terlambat' = approved yang melewati estimasi_kembali (ditulis cron mark_overdue_peminjaman). */
export const PINJAM_STATUSES = ['pending', 'approved', 'terlambat', 'rejected', 'dikembalikan'];
/** Status yang membuat satu peminjaman dianggap masih berjalan. */
export const PINJAM_ACTIVE_STATUSES = ['pending', 'approved', 'terlambat'];
/** Batas peminjaman berjalan per member agar gudang tidak dikuasai satu orang. */
export const MAX_AKTIF_PINJAMAN_PER_USER = 3;
export const KONDISI_ALAT = ['baik', 'rusak_ringan', 'rusak_berat', 'maintenance', 'hilang'];
export const GRADE_LEVELS = ['A', 'B', 'C', 'D', 'E'];
export const TASK_POINT_MIN = 1;
export const TASK_POINT_MAX = 100;

export const PAGINATION = {
    DEFAULT_PAGE: 1,
    DEFAULT_LIMIT: 20,
    MAX_LIMIT: 100,
};
