import { logger } from '../shared/logger.js';
import { AppError } from '../shared/errors.js';

/**
 * Global Express error handler. Must be the last middleware registered.
 */
export const errorHandler = (err, req, res, _next) => {
    // Log the error
    logger.error({
        err,
        method: req.method,
        url: req.originalUrl,
        user: req.user?.id,
    }, err.message);

    // Operational errors (thrown intentionally)
    if (err instanceof AppError) {
        return res.status(err.statusCode).json({
            success: false,
            message: err.message,
            errors: err.errors,
            timestamp: new Date().toISOString(),
        });
    }

    // Supabase / PostgreSQL errors — detail constraint/kolom hanya boleh dilihat di dev,
    // jangan sampai bocor ke klien produksi, dan invalid UUID (22P02) harus 400 bukan 500.
    if (err.code && err.message && (err.details !== undefined || err.hint !== undefined || /^[0-9A-Z]{5}$/.test(String(err.code)))) {
        const expose = process.env.NODE_ENV !== 'production';
        const code = String(err.code);
        let status = 400;
        let prodMessage = 'Permintaan tidak dapat diproses.';
        if (code === '22P02') {
            prodMessage = 'Format ID atau parameter tidak valid.';
        } else if (code === '23505') {
            status = 409;
            prodMessage = 'Data sudah terdaftar atau duplikat.';
        } else if (code === '23503') {
            prodMessage = 'Referensi data terkait tidak ditemukan.';
        }
        return res.status(status).json({
            success: false,
            message: expose ? err.message : prodMessage,
            errors: expose && err.details ? err.details : undefined,
            timestamp: new Date().toISOString(),
        });
    }

    // Unknown errors
    return res.status(500).json({
        success: false,
        message: process.env.NODE_ENV === 'production'
            ? 'Internal server error'
            : err.message,
        timestamp: new Date().toISOString(),
    });
};
