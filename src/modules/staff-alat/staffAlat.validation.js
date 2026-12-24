import { body, param, query } from 'express-validator';

export const SEWA_JENIS = ['Penyewaan', 'Peminjaman'];
export const SEWA_KATEGORI = ['Umum', 'Paket Santri'];
export const SEWA_STATUS = ['Lunas', 'Belum Lunas', 'Terlambat'];
export const RETURN_STATUS = ['Belum Mengembalikan', 'Sudah Mengembalikan'];

const isDateString = (value) => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        throw new Error('Tanggal harus format YYYY-MM-DD');
    }
    const d = new Date(`${value}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) throw new Error('Tanggal tidak valid');
    return true;
};

export const KAS_SUMBER = ['sewa', 'penyesuaian', 'rekonsiliasi'];

/**
 * 'Peminjaman' adalah pinjaman internal: tidak ada tagihan. Aturan ini juga
 * ditegakkan sebagai CHECK di database (20261024090300), validator cuma
 * mengubahnya jadi pesan 422 yang bisa dibaca.
 */
const hargaHarusNolUntukPeminjaman = (value, { req }) => {
    if (req.body?.jenis === 'Peminjaman' && Number(value || 0) !== 0) {
        throw new Error('Transaksi jenis Peminjaman tidak boleh punya harga sewa');
    }
    return true;
};

export const createSewaValidation = [
    body('nama_penyewa').trim().notEmpty().withMessage('Nama penyewa wajib diisi'),
    body('jenis').optional().isIn(SEWA_JENIS).withMessage('Jenis transaksi tidak valid'),
    body('kategori').optional().isIn(SEWA_KATEGORI).withMessage('Kategori sewa tidak valid'),
    body('tanggal_penyewaan').custom(isDateString).withMessage('Tanggal penyewaan tidak valid'),
    body('tanggal_pengembalian').custom(isDateString).withMessage('Tanggal pengembalian tidak valid'),
    body('harga_sewa').optional().isInt({ min: 0 }).withMessage('Harga sewa harus angka >= 0')
        .bail().custom(hargaHarusNolUntukPeminjaman),
    body('status').optional().isIn(SEWA_STATUS).withMessage('Status pembayaran tidak valid'),
    body('status_pengembalian').optional().isIn(RETURN_STATUS).withMessage('Status pengembalian tidak valid'),
    body('catatan').optional({ nullable: true }).isString(),
    body('jaminan').optional({ nullable: true }).isString(),
    body('items').isArray({ min: 1 }).withMessage('Minimal satu alat harus dipilih'),
    body('items.*.alat_id').isUUID().withMessage('alat_id harus UUID'),
    body('items.*.jumlah').isInt({ min: 1 }).withMessage('Jumlah item harus angka >= 1'),
    body('items.*.harga_satuan').optional().isInt({ min: 0 }).withMessage('Harga satuan harus angka >= 0')
        .bail().custom(hargaHarusNolUntukPeminjaman),
];

export const updateSewaValidation = [
    param('id').isUUID().withMessage('ID transaksi tidak valid'),
    body('nama_penyewa').optional().trim().notEmpty().withMessage('Nama penyewa wajib diisi'),
    body('jenis').optional().isIn(SEWA_JENIS).withMessage('Jenis transaksi tidak valid'),
    body('kategori').optional().isIn(SEWA_KATEGORI).withMessage('Kategori sewa tidak valid'),
    body('tanggal_penyewaan').optional().custom(isDateString).withMessage('Tanggal penyewaan tidak valid'),
    body('tanggal_pengembalian').optional().custom(isDateString).withMessage('Tanggal pengembalian tidak valid'),
    body('harga_sewa').optional().isInt({ min: 0 }).withMessage('Harga sewa harus angka >= 0')
        .bail().custom(hargaHarusNolUntukPeminjaman),
    body('status').optional().isIn(SEWA_STATUS).withMessage('Status pembayaran tidak valid'),
    body('status_pengembalian').optional().isIn(RETURN_STATUS).withMessage('Status pengembalian tidak valid'),
    body('catatan').optional({ nullable: true }).isString(),
    body('jaminan').optional({ nullable: true }).isString(),
    body('items').optional().isArray({ min: 1 }).withMessage('Minimal satu alat harus dipilih'),
    body('items.*.alat_id').isUUID().withMessage('alat_id harus UUID'),
    body('items.*.jumlah').isInt({ min: 1 }).withMessage('Jumlah item harus angka >= 1'),
    body('items.*.harga_satuan').optional().isInt({ min: 0 }).withMessage('Harga satuan harus angka >= 0')
        .bail().custom(hargaHarusNolUntukPeminjaman),
];

export const sewaIdParamValidation = [
    param('id').isUUID().withMessage('ID transaksi tidak valid'),
];

export const statusValidation = [
    param('id').isUUID().withMessage('ID transaksi tidak valid'),
    body('status').isIn(SEWA_STATUS).withMessage('Status pembayaran tidak valid'),
];

export const returnStatusValidation = [
    param('id').isUUID().withMessage('ID transaksi tidak valid'),
    body('status_pengembalian').isIn(RETURN_STATUS).withMessage('Status pengembalian tidak valid'),
];

export const createHargaValidation = [
    body('nama_alat').trim().notEmpty().withMessage('Nama alat wajib diisi'),
    body('kategori').optional().isIn(SEWA_KATEGORI).withMessage('Kategori tarif tidak valid'),
    body('jumlah').optional().isInt({ min: 1 }).withMessage('Jumlah harus angka >= 1'),
    body('harga').isInt({ min: 0 }).withMessage('Harga harus angka >= 0'),
    body('alat_id').optional({ nullable: true }).isUUID().withMessage('alat_id harus UUID'),
];

export const updateHargaValidation = [
    param('id').isUUID().withMessage('ID tarif tidak valid'),
    body('nama_alat').optional().trim().notEmpty().withMessage('Nama alat wajib diisi'),
    body('kategori').optional().isIn(SEWA_KATEGORI).withMessage('Kategori tarif tidak valid'),
    body('jumlah').optional().isInt({ min: 1 }).withMessage('Jumlah harus angka >= 1'),
    body('harga').optional().isInt({ min: 0 }).withMessage('Harga harus angka >= 0'),
    body('alat_id').optional({ nullable: true }).isUUID().withMessage('alat_id harus UUID'),
];

export const profilUpdateValidation = [
    body('nama_staff').optional().trim().notEmpty().withMessage('Nama staff wajib diisi'),
    body('sejak').optional().isString(),
    body('logo_url').optional({ nullable: true }).isString(),
    // Saldo diturunkan dari ledger; perubahan kas harus lewat POST /staff-alat/kas supaya ada jejaknya.
    body('uang_alat').custom((_value, { req }) => {
        if (req.body && Object.prototype.hasOwnProperty.call(req.body, 'uang_alat')) {
            throw new Error('Saldo kas tidak bisa ditulis langsung, catat mutasi lewat /staff-alat/kas');
        }
        return true;
    }),
];

export const listKasValidation = [
    query('sumber').optional().isIn(KAS_SUMBER).withMessage('Filter sumber kas tidak valid'),
    query('sewa_id').optional().isUUID().withMessage('sewa_id harus UUID'),
];

export const kasAdjustValidation = [
    body('amount').isInt().withMessage('Amount harus angka bulat')
        .bail()
        .custom((value) => {
            if (Number(value) === 0) throw new Error('Amount tidak boleh 0 (positif = masuk, negatif = keluar)');
            return true;
        }),
    body('keterangan').trim().isLength({ min: 3 }).withMessage('Keterangan wajib diisi (minimal 3 karakter)'),
    body('occurred_at').optional({ nullable: true }).isISO8601().withMessage('occurred_at harus ISO 8601'),
];

export const sewaPaymentValidation = [
    param('id').isUUID().withMessage('ID transaksi tidak valid'),
    body('amount').isInt({ gt: 0 }).withMessage('Nilai pembayaran harus angka > 0'),
    body('keterangan').optional({ values: 'falsy' }).trim().isLength({ min: 3 }).withMessage('Keterangan minimal 3 karakter'),
];

export const listSewaValidation = [
    query('status').optional().isIn(SEWA_STATUS).withMessage('Filter status tidak valid'),
    query('status_pengembalian').optional().isIn(RETURN_STATUS).withMessage('Filter status pengembalian tidak valid'),
    query('jenis').optional().isIn(SEWA_JENIS).withMessage('Filter jenis tidak valid'),
];
