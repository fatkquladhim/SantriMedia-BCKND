import { supabaseAdmin } from '../config/supabase.js';
import { logger } from '../shared/logger.js';
import { verifyJWT } from '../shared/jwtVerify.js';

// shortcut: in-memory cache is per-instance on serverless; 15s TTL limits revocation lag until a shared cache is added.
const userCache = new Map();
const USER_CACHE_TTL_MS = 15 * 1000;

function getCachedUser(userId) {
    const entry = userCache.get(userId);
    if (!entry) return null;
    if (Date.now() - entry.cachedAt > USER_CACHE_TTL_MS) {
        userCache.delete(userId);
        return null;
    }
    return entry.user;
}

function setCachedUser(userId, user) {
    if (userCache.size > 1000) userCache.clear();
    userCache.set(userId, { user, cachedAt: Date.now() });
}

export function invalidateUserCache(userId) {
    if (userId) userCache.delete(userId);
    else userCache.clear();
}

/**
 * Layer 1: verifikasi JWT lalu attaching user ke request.
 *  1. JWT diverifikasi lokal via JWKS (tanpa panggilan jaringan ke Auth)
 *  2. Profil + permission diambil dalam satu query
 *  3. Hasil di-cache 60 detik
 */
export const authGuard = async (req, res, next) => {
    try {
        if (req.user) return next();

        const authHeader = req.headers.authorization;
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            return res.status(401).json({ success: false, message: 'Token tidak ditemukan' });
        }

        const token = authHeader.replace('Bearer ', '');

        let payload;
        try {
            payload = await verifyJWT(token);
        } catch (err) {
            logger.warn({ err: err.message }, 'JWT verification failed');
            return res.status(401).json({ success: false, message: 'Token tidak valid atau sudah expired' });
        }

        const userId = payload.sub;

        const cached = getCachedUser(userId);
        if (cached) {
            req.user = cached;
            return next();
        }

        // Proyeksi HARUS memuat seluruh kolom yang dipakai di bawah,
        // termasuk kolom yang akan ditambahkan ke req.user.
        const { data: profile, error } = await supabaseAdmin
            .from('profiles')
            .select(`
                id, email, full_name, base_role, status, email_verified,
                is_profile_complete, nomor_induk, rejection_reason, status_reason,
                total_poin, avatar_url, bio, alamat, no_hp,
                divisi_id, divisi:divisi_id ( id, nama )
            `)
            .eq('id', userId)
            .single();

        if (error || !profile) {
            logger.warn({ userId, code: error?.code }, 'Profile not found');
            return res.status(401).json({ success: false, message: 'User profile not found' });
        }

        const { data: permissions, error: permError } = await supabaseAdmin
            .from('user_permissions')
            .select('permission, target_id')
            .eq('user_id', userId);

        if (permError) {
            logger.error({ userId, code: permError.code }, 'Gagal memuat permission');
            return res.status(503).json({ success: false, message: 'Gagal memuat hak akses pengguna. Silakan coba lagi.' });
        }

        const perms = permissions || [];

        const user = {
            id: profile.id,
            email: profile.email,
            full_name: profile.full_name,
            base_role: profile.base_role,
            status: profile.status,
            email_verified: profile.email_verified,
            rejection_reason: profile.rejection_reason,
            status_reason: profile.status_reason,
            is_profile_complete: profile.is_profile_complete,
            nomor_induk: profile.nomor_induk,
            total_poin: profile.total_poin ?? 0,
            avatar_url: profile.avatar_url,
            bio: profile.bio,
            alamat: profile.alamat,
            no_hp: profile.no_hp,
            divisi_id: profile.divisi_id || null,
            divisi: profile.divisi || null,
            dynamic_permissions: perms.map(p => p.permission),
            permissions: perms.map(p => ({ permission: p.permission, target_id: p.target_id })),
        };

        setCachedUser(userId, user);
        req.user = user;
        return next();
    } catch (err) {
        logger.error({ err }, 'Auth guard error');
        return res.status(500).json({ success: false, message: 'Authentication error' });
    }
};
