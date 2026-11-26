// src/middleware/cronGuard.js

/**
 * Vercel Cron mengirim GET dengan header `Authorization: Bearer <CRON_SECRET>`
 * otomatis selama variabel itu ada di project-nya. Tanpa secret, tidak ada
 * pemanggil yang boleh lewat — termasuk saat CRON_SECRET lupa diisi.
 */
export function cronGuard(req, res, next) {
    const secret = process.env.CRON_SECRET;

    if (!secret || req.get('authorization') !== `Bearer ${secret}`) {
        return res.status(401).json({
            success: false,
            code: 'CRON_UNAUTHORIZED',
            message: 'Hanya penjadwal internal yang boleh memanggil rute ini.',
        });
    }

    return next();
}
