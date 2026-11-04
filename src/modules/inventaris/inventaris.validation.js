import { body, param, query } from 'express-validator';
import { KONDISI_ALAT, PINJAM_STATUSES } from '../../config/constants.js';

export const createAlatValidation = [
    body('nama').trim().notEmpty().withMessage('Nama alat wajib diisi'),
    body('kategori').trim().notEmpty().withMessage('Kategori wajib diisi'),
    body('kondisi').optional().isIn(KONDISI_ALAT).withMessage('Kondisi tidak valid'),
    body('jumlah').optional().isInt({ min: 1 }).withMessage('jumlah harus angka >= 1'),
    body('is_enabled').optional().isBoolean().withMessage('is_enabled harus boolean'),
    body('is_available').optional().isBoolean().withMessage('is_available harus boolean'),
];

export const updateAlatValidation = [
    body('nama').optional().trim().notEmpty().withMessage('Nama alat wajib diisi'),
    body('kategori').optional().trim().notEmpty().withMessage('Kategori wajib diisi'),
    body('kondisi').optional().isIn(KONDISI_ALAT).withMessage('Kondisi tidak valid'),
    body('jumlah').optional().isInt({ min: 1 }).withMessage('jumlah harus angka >= 1'),
    body('is_enabled').optional().isBoolean().withMessage('is_enabled harus boolean'),
    body('is_available').optional().isBoolean().withMessage('is_available harus boolean'),
];

/** Estimasi kembali tidak boleh di masa lalu — pengajuan semacam itu tak bisa diselesaikan. */
const isFutureDate = (value) => {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) throw new Error('Estimasi kembali tidak valid');
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    if (date.getTime() < today.getTime()) throw new Error('Estimasi kembali tidak boleh sebelum hari ini');
    return true;
};

export const requestBorrowValidation = [
    body('alat_id').isUUID().withMessage('alat_id harus UUID'),
    body('estimasi_kembali').isISO8601().withMessage('Estimasi kembali harus format ISO 8601')
        .bail()
        .custom(isFutureDate),
    body('catatan').optional({ nullable: true }).isString().isLength({ max: 500 }).withMessage('Catatan maksimal 500 karakter'),
];

export const listPeminjamanValidation = [
    query('status').optional().custom((value) => {
        const allowed = value.split(',').map((s) => s.trim());
        if (!allowed.every((s) => PINJAM_STATUSES.includes(s))) {
            throw new Error(`Filter status tidak valid. Pilihan: ${PINJAM_STATUSES.join(', ')}`);
        }
        return true;
    }),
    query('user_id').optional().isUUID().withMessage('user_id harus UUID'),
];

export const borrowIdParamValidation = [
    param('id').isUUID().withMessage('ID peminjaman tidak valid'),
];

export const createKategoriValidation = [
    body('nama').trim().isLength({ min: 2, max: 60 }).withMessage('Nama kategori 2-60 karakter'),
    body('keterangan').optional({ nullable: true }).isString().isLength({ max: 300 }).withMessage('Keterangan maksimal 300 karakter'),
];

export const updateKategoriValidation = [
    param('id').isUUID().withMessage('ID kategori tidak valid'),
    body('nama').optional().trim().isLength({ min: 2, max: 60 }).withMessage('Nama kategori 2-60 karakter'),
    body('is_enabled').optional().isBoolean().withMessage('is_enabled harus boolean'),
    body('keterangan').optional({ nullable: true }).isString().isLength({ max: 300 }).withMessage('Keterangan maksimal 300 karakter'),
];

export const kategoriIdParamValidation = [
    param('id').isUUID().withMessage('ID kategori tidak valid'),
];
