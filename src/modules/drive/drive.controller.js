import { env } from '../../config/environment.js';
import { ApiResponse } from '../../shared/apiResponse.js';
import { DriveService } from './drive.service.js';

const driveService = new DriveService();

function getFrontendOrigin() {
    return env.frontendOrigins?.[0] || 'http://localhost:3000';
}

function getCallbackUrlFromRequest(req) {
    // Prioritaskan origin frontend utama (/api/v1/drive/callback di-rewrite Next.js ke backend)
    // agar Redirect URI yang ditempel user di Google Cloud Console selalu stabil & seragam.
    const frontendOrigin = env.frontendOrigins?.[0]?.replace(/\/+$/, '');
    if (frontendOrigin && /^https?:\/\//i.test(frontendOrigin)) {
        return `${frontendOrigin}/api/v1/drive/callback`;
    }
    const proto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
    const host = req.headers['x-forwarded-host'] || req.get('host') || '';
    if (!host) return '';
    return `${String(proto).split(',')[0].trim()}://${String(host).split(',')[0].trim()}/api/v1/drive/callback`;
}

export const getStatus = async (req, res, next) => {
    try {
        const data = await driveService.getStatus(req.user.id, getCallbackUrlFromRequest(req));
        return ApiResponse.success(res, data);
    } catch (err) { next(err); }
};

export const saveConfig = async (req, res, next) => {
    try {
        const data = await driveService.saveUserConfig(req.user.id, {
            clientId: req.body.client_id,
            clientSecret: req.body.client_secret,
        });
        return ApiResponse.success(res, data, 'Konfigurasi Google Cloud OAuth Anda berhasil disimpan');
    } catch (err) { next(err); }
};

export const clearConfig = async (req, res, next) => {
    try {
        await driveService.clearUserConfig(req.user.id);
        return ApiResponse.success(res, null, 'Konfigurasi Google Cloud OAuth pribadi telah dihapus');
    } catch (err) { next(err); }
};

export const getAuthUrl = async (req, res, next) => {
    try {
        const url = await driveService.buildAuthUrl(
            req.user.id,
            req.query.return_to,
            getCallbackUrlFromRequest(req)
        );
        return ApiResponse.success(res, { url });
    } catch (err) { next(err); }
};

export const callback = async (req, res) => {
    const frontendOrigin = getFrontendOrigin();
    const { code, state, error } = req.query;
    if (error) {
        return res.redirect(`${frontendOrigin}/dashboard/profile?drive=error&reason=${encodeURIComponent(String(error))}`);
    }
    try {
        const result = await driveService.handleCallback(code, state, getCallbackUrlFromRequest(req));
        const safePath = result.returnTo.startsWith('/') ? result.returnTo : '/dashboard/profile';
        const sep = safePath.includes('?') ? '&' : '?';
        return res.redirect(`${frontendOrigin}${safePath}${sep}drive=connected`);
    } catch (err) {
        const msg = String(err?.message || '').toLowerCase();
        const reason = msg.includes('kedaluwarsa') ? 'state_expired'
            : msg.includes('tanda tangan') || msg.includes('state') ? 'invalid_state'
            : 'oauth_failed';
        return res.redirect(`${frontendOrigin}/dashboard/profile?drive=error&reason=${reason}`);
    }
};

export const listFiles = async (req, res, next) => {
    try {
        const data = await driveService.listFiles(req.user.id, {
            q: req.query.q,
            type: req.query.type,
            pageToken: req.query.page_token,
        });
        return ApiResponse.success(res, data);
    } catch (err) { next(err); }
};

export const disconnect = async (req, res, next) => {
    try {
        await driveService.disconnect(req.user.id);
        return ApiResponse.success(res, null, 'Koneksi Google Drive diputuskan');
    } catch (err) { next(err); }
};
