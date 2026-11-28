import { env } from '../../config/environment.js';
import { ApiResponse } from '../../shared/apiResponse.js';
import { DriveService } from './drive.service.js';

const driveService = new DriveService();

function getFrontendOrigin() {
    return env.frontendOrigins?.[0] || 'http://localhost:3000';
}

export const getStatus = async (req, res, next) => {
    try {
        const data = await driveService.getStatus(req.user.id);
        return ApiResponse.success(res, data);
    } catch (err) { next(err); }
};

export const getAuthUrl = async (req, res, next) => {
    try {
        const url = driveService.buildAuthUrl(req.user.id, req.query.return_to);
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
        const result = await driveService.handleCallback(code, state);
        const safePath = result.returnTo.startsWith('/') ? result.returnTo : '/dashboard/profile';
        const sep = safePath.includes('?') ? '&' : '?';
        return res.redirect(`${frontendOrigin}${safePath}${sep}drive=connected`);
    } catch (err) {
        return res.redirect(`${frontendOrigin}/dashboard/profile?drive=error&reason=${encodeURIComponent(err.message || 'oauth_failed')}`);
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
