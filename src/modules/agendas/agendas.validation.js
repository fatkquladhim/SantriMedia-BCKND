import { body, param } from 'express-validator';

const ALLOWED_CATEGORIES = ['rapat', 'liputan', 'kegiatan', 'workshop', 'lainnya'];

export const createAgendaValidation = [
    body('judul')
        .trim()
        .notEmpty().withMessage('Judul agenda wajib diisi')
        .isLength({ min: 2, max: 150 }).withMessage('Judul agenda 2 sampai 150 karakter'),
    body('kategori')
        .optional()
        .isIn(ALLOWED_CATEGORIES).withMessage('Kategori agenda tidak valid'),
    body('mulai_at')
        .notEmpty().withMessage('Waktu mulai agenda wajib diisi')
        .isISO8601().withMessage('Format waktu mulai tidak valid'),
    body('selesai_at')
        .optional({ values: 'null' })
        .isISO8601().withMessage('Format waktu selesai tidak valid'),
    body('lokasi')
        .optional({ values: 'null' })
        .isString()
        .isLength({ max: 150 }).withMessage('Lokasi maksimal 150 karakter'),
    body('deskripsi')
        .optional({ values: 'null' })
        .isString()
        .isLength({ max: 2000 }).withMessage('Deskripsi maksimal 2000 karakter'),
    body('divisi_id')
        .optional({ values: 'null' })
        .isUUID().withMessage('ID divisi tidak valid'),
    body('notify_members')
        .optional()
        .isBoolean().withMessage('notify_members harus berupa boolean'),
];

export const updateAgendaValidation = [
    param('id').isUUID().withMessage('ID agenda tidak valid'),
    body('judul')
        .optional()
        .trim()
        .isLength({ min: 2, max: 150 }).withMessage('Judul agenda 2 sampai 150 karakter'),
    body('kategori')
        .optional()
        .isIn(ALLOWED_CATEGORIES).withMessage('Kategori agenda tidak valid'),
    body('mulai_at')
        .optional()
        .isISO8601().withMessage('Format waktu mulai tidak valid'),
    body('selesai_at')
        .optional({ values: 'null' })
        .isISO8601().withMessage('Format waktu selesai tidak valid'),
    body('lokasi')
        .optional({ values: 'null' })
        .isString()
        .isLength({ max: 150 }).withMessage('Lokasi maksimal 150 karakter'),
    body('deskripsi')
        .optional({ values: 'null' })
        .isString()
        .isLength({ max: 2000 }).withMessage('Deskripsi maksimal 2000 karakter'),
    body('divisi_id')
        .optional({ values: 'null' })
        .isUUID().withMessage('ID divisi tidak valid'),
];
