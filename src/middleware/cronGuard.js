// src/middleware/cronGuard.js
import crypto from 'node:crypto';

/**
 * Vercel Cron mengirim GET dengan header `Authorization: Bearer <CRON_SECRET>`
 * otomatis selama variabel itu ada di project-nya. Tanpa secret, tidak ada
 * pemanggil yang boleh lewat.
 */
export function cronGuard(req, res, next) {
    const secret = process.env.CRON_SECRET;
    const provided = req.get('authorization') || '';
    const expected = secret ? `Bearer ${secret}` : '';

    const providedBuf = Buffer.from(provided, 'utf8');
    const expectedBuf = Buffer.from(expected, 'utf8');
    const isMatch = Boolean(secret)
        && providedBuf.length === expectedBuf.length
        && crypto.timingSafeEqual(providedBuf, expectedBuf);

    if (!isMatch) {
        return res.status(401).json({
            success: false,
            code: 'CRON_UNAUTHORIZED',
            message: 'Hanya penjadwal internal yang boleh memanggil rute ini.',
        });
    }

    return next();
}
