import crypto from 'node:crypto';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';

function getAuthTokenKey(req) {
    if (req.user?.id) return `u:${req.user.id}`;
    const auth = req.headers?.authorization;
    if (typeof auth === 'string' && auth.startsWith('Bearer ') && auth.length > 20) {
        const digest = crypto.createHash('sha256').update(auth.slice(7)).digest('hex').slice(0, 16);
        return `t:${digest}`;
    }
    return `ip:${ipKeyGenerator(req.ip || '')}`;
}

export function getAuthAttemptKey(req) {
    const ip = ipKeyGenerator(req.ip || '');
    const email = String(req.body?.email || '').trim().toLowerCase().slice(0, 120);
    return email ? `${ip}:${email}` : ip;
}

// shortcut: MemoryStore is per-instance on serverless; upgrade to Upstash Redis when multi-instance abuse appears.
export const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 1500, // Per-user/token key prevents Wi-Fi NAT collisions for 1,000+ pesantren users
    keyGenerator: getAuthTokenKey,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
        success: false,
        message: 'Terlalu banyak request. Coba lagi dalam 15 menit.',
    },
});

// Stricter limiter for auth endpoints, keyed by IP + email so shared pesantren NAT never locks out other santri
export const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 20,
    keyGenerator: getAuthAttemptKey,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
        success: false,
        message: 'Terlalu banyak percobaan login. Coba lagi dalam 15 menit.',
    },
});

// AI endpoint limiter (runs after authGuard, keyed per user)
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
