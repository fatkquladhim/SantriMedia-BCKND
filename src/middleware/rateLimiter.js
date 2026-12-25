import rateLimit, { ipKeyGenerator } from 'express-rate-limit';

// shortcut: MemoryStore is per-instance on serverless; upgrade to Redis/Upstash store when multi-instance abuse appears.
export const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 1500, // NAT-friendly for shared pesantren Wi-Fi
    standardHeaders: true,
    legacyHeaders: false,
    message: {
        success: false,
        message: 'Terlalu banyak request. Coba lagi dalam 15 menit.',
    },
});

// Stricter limiter for auth endpoints
export const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
        success: false,
        message: 'Terlalu banyak percobaan login. Coba lagi dalam 15 menit.',
    },
});

// AI endpoint limiter (runs after authGuard, so key per user to avoid NAT collisions)
export const aiLimiter = rateLimit({
    windowMs: 60 * 1000, // 1 minute
    max: 10,
    keyGenerator: (req) => req.user?.id || ipKeyGenerator(req.ip || ''),
    standardHeaders: true,
    legacyHeaders: false,
    message: {
        success: false,
        message: 'Terlalu banyak request AI. Coba lagi dalam 1 menit.',
    },
});

// Public portfolio anti-scraping limiter
export const portfolioLimiter = rateLimit({
    windowMs: 60 * 1000, // 1 minute
    max: 45,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
        success: false,
        message: 'Terlalu banyak permintaan portofolio. Coba lagi dalam 1 menit.',
    },
});
