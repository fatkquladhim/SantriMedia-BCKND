import { body } from 'express-validator';

export const createIzinValidation = [
    body('alasan')
        .trim()
        .notEmpty().withMessage('Alasan wajib diisi')
        .isLength({ max: 1000 }).withMessage('Alasan maksimal 1000 karakter'),
    body('tujuan')
        .trim()
        .notEmpty().withMessage('Tujuan wajib diisi')
        .isLength({ max: 200 }).withMessage('Tujuan maksimal 200 karakter'),
    body('jam_keluar').isISO8601().withMessage('Jam keluar harus format ISO 8601'),
    body('estimasi_kembali')
        .isISO8601().withMessage('Estimasi kembali harus format ISO 8601')
        .custom((value, { req }) => {
            const start = Date.parse(req.body.jam_keluar);
            const end = Date.parse(value);
            if (!Number.isNaN(start) && !Number.isNaN(end) && end <= start) {
                throw new Error('Estimasi kembali harus lebih akhir dari jam keluar');
            }
            return true;
        }),
];
