import { env } from '../../config/environment.js';
import { supabaseAdmin } from '../../config/supabase.js';
import { AppError } from '../../shared/errors.js';
import { logger } from '../../shared/logger.js';
import { encryptSecret, decryptSecret, signOAuthState, verifyOAuthState } from './driveCrypto.js';

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_URL = 'https://www.googleapis.com/oauth2/v2/userinfo';
const GOOGLE_DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_SCOPES = [
    'https://www.googleapis.com/auth/drive',
    'https://www.googleapis.com/auth/userinfo.email',
].join(' ');

export function extractGoogleDriveFileId(rawUrl) {
    if (!rawUrl) return null;
    const url = String(rawUrl).trim();
    const fileMatch = url.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/i);
    if (fileMatch?.[1]) return fileMatch[1];

    const openMatch = url.match(/drive\.google\.com\/(?:open|uc)\?(?:[^#]*&)?id=([a-zA-Z0-9_-]+)/i);
    if (openMatch?.[1]) return openMatch[1];

    const docsMatch = url.match(/docs\.google\.com\/(?:document|spreadsheets|presentation)\/d\/([a-zA-Z0-9_-]+)/i);
    if (docsMatch?.[1]) return docsMatch[1];

    return null;
}

export class DriveService {
    isConfigured() {
        return Boolean(
            env.googleDrive?.clientId &&
            env.googleDrive?.clientSecret &&
            env.googleDrive?.redirectUri
        );
    }

    _assertConfigured() {
        if (!this.isConfigured()) {
            throw new AppError(
                'Integrasi Google Drive OAuth belum dikonfigurasi di server (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REDIRECT_URI). Anda tetap dapat menempelkan link Google Drive langsung.',
                503
            );
        }
    }

    buildAuthUrl(userId, returnTo = '/dashboard/profile') {
        this._assertConfigured();
        const safeReturnTo = typeof returnTo === 'string' && returnTo.startsWith('/') && !returnTo.startsWith('//')
            ? returnTo
            : '/dashboard/profile';
        const state = signOAuthState({ userId, returnTo: safeReturnTo });
        const params = new URLSearchParams({
            client_id: env.googleDrive.clientId,
            redirect_uri: env.googleDrive.redirectUri,
            response_type: 'code',
            scope: DRIVE_SCOPES,
            access_type: 'offline',
            prompt: 'consent',
            include_granted_scopes: 'true',
            state,
        });
        return `${GOOGLE_AUTH_URL}?${params.toString()}`;
    }

    async handleCallback(code, stateParam) {
        this._assertConfigured();
        if (!code) throw new AppError('Kode otorisasi Google tidak ditemukan.', 400);
        const { userId, returnTo } = verifyOAuthState(stateParam);

        const tokenRes = await fetch(GOOGLE_TOKEN_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
                code: String(code),
                client_id: env.googleDrive.clientId,
                client_secret: env.googleDrive.clientSecret,
                redirect_uri: env.googleDrive.redirectUri,
                grant_type: 'authorization_code',
            }),
        });
        const tokenData = await tokenRes.json().catch(() => ({}));
        if (!tokenRes.ok || !tokenData.access_token) {
            throw new AppError(`Gagal menukar token Google Drive: ${tokenData.error_description || tokenRes.statusText}`, 400);
        }

        const profileRes = await fetch(GOOGLE_USERINFO_URL, {
            headers: { Authorization: `Bearer ${tokenData.access_token}` },
        });
        const profileData = await profileRes.json().catch(() => ({}));
        const googleEmail = String(profileData.email || 'Akun Google Terhubung');

        const expiresAt = tokenData.expires_in
            ? new Date(Date.now() + Number(tokenData.expires_in) * 1000).toISOString()
            : null;

        const { data: existing } = await supabaseAdmin
            .from('user_drive_connections')
            .select('refresh_token_enc')
            .eq('user_id', userId)
            .maybeSingle();

        const refreshEnc = tokenData.refresh_token
            ? encryptSecret(tokenData.refresh_token)
            : existing?.refresh_token_enc || null;

        const { error } = await supabaseAdmin
            .from('user_drive_connections')
            .upsert({
                user_id: userId,
                google_email: googleEmail,
                access_token_enc: encryptSecret(tokenData.access_token),
                refresh_token_enc: refreshEnc,
                token_expires_at: expiresAt,
                scope: tokenData.scope || DRIVE_SCOPES,
                updated_at: new Date().toISOString(),
            });
        if (error) throw error;

        logger.info({ userId, googleEmail }, 'Google Drive connected');
        return { userId, googleEmail, returnTo: returnTo || '/dashboard/profile' };
    }

    async getStatus(userId) {
        const configured = this.isConfigured();
        const { data, error } = await supabaseAdmin
            .from('user_drive_connections')
            .select('google_email, connected_at')
            .eq('user_id', userId)
            .maybeSingle();
        if (error) throw error;
        return {
            configured,
            connected: Boolean(data),
            google_email: data?.google_email || null,
            connected_at: data?.connected_at || null,
        };
    }

    async disconnect(userId) {
        const { error } = await supabaseAdmin
            .from('user_drive_connections')
            .delete()
            .eq('user_id', userId);
        if (error) throw error;
        return true;
    }

    async _getValidAccessToken(userId) {
        this._assertConfigured();
        const { data: conn, error } = await supabaseAdmin
            .from('user_drive_connections')
            .select('*')
            .eq('user_id', userId)
            .maybeSingle();
        if (error) throw error;
        if (!conn) throw new AppError('Akun Google Drive Anda belum terhubung. Hubungkan terlebih dahulu di halaman Profil.', 400);

        const expiresMs = conn.token_expires_at ? Date.parse(conn.token_expires_at) : 0;
        const needsRefresh = !expiresMs || Date.now() > expiresMs - 60_000;
        if (!needsRefresh) {
            return decryptSecret(conn.access_token_enc);
        }

        const refreshToken = decryptSecret(conn.refresh_token_enc);
        if (!refreshToken) {
            throw new AppError('Sesi Google Drive habis; silakan hubungkan ulang di halaman Profil.', 401);
        }

        const refreshRes = await fetch(GOOGLE_TOKEN_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
                client_id: env.googleDrive.clientId,
                client_secret: env.googleDrive.clientSecret,
                refresh_token: refreshToken,
                grant_type: 'refresh_token',
            }),
        });
        const refreshData = await refreshRes.json().catch(() => ({}));
        if (!refreshRes.ok || !refreshData.access_token) {
            throw new AppError('Gagal memperbarui sesi Google Drive; silakan hubungkan ulang di halaman Profil.', 401);
        }

        const { error: updateErr } = await supabaseAdmin
            .from('user_drive_connections')
            .update({
                access_token_enc: encryptSecret(refreshData.access_token),
                token_expires_at: refreshData.expires_in
                    ? new Date(Date.now() + Number(refreshData.expires_in) * 1000).toISOString()
                    : null,
                updated_at: new Date().toISOString(),
            })
            .eq('user_id', userId);
        if (updateErr) {
            logger.warn({ userId, err: updateErr.message }, 'Failed to persist refreshed Google Drive token');
        }

        return refreshData.access_token;
    }

    async listFiles(userId, { q = '', type = 'all', pageToken = '' } = {}) {
        const accessToken = await this._getValidAccessToken(userId);
        const clauses = ['trashed = false', "mimeType != 'application/vnd.google-apps.folder'"];

        const safeSearch = String(q || '').trim().replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        if (safeSearch) clauses.push(`name contains '${safeSearch}'`);

        if (type === 'image') clauses.push("mimeType contains 'image/'");
        else if (type === 'video') clauses.push("mimeType contains 'video/'");
        else if (type === 'document') {
            clauses.push("(mimeType = 'application/pdf' or mimeType contains 'application/vnd.google-apps.' or mimeType contains 'text/' or mimeType contains 'officedocument')");
        }

        const params = new URLSearchParams({
            q: clauses.join(' and '),
            orderBy: 'modifiedTime desc',
            pageSize: '30',
            fields: 'nextPageToken,files(id,name,mimeType,size,modifiedTime,webViewLink,thumbnailLink,iconLink)',
        });
        if (pageToken) params.set('pageToken', String(pageToken));

        const res = await fetch(`${GOOGLE_DRIVE_API}/files?${params.toString()}`, {
            headers: { Authorization: `Bearer ${accessToken}` },
            signal: AbortSignal.timeout(15000),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            throw new AppError(`Gagal membaca file Google Drive: ${data?.error?.message || res.statusText}`, 502);
        }

        return {
            files: (data.files || []).map((f) => ({
                id: f.id,
                name: f.name,
                mimeType: f.mimeType,
                size: f.size ? Number(f.size) : null,
                modifiedTime: f.modifiedTime || null,
                webViewLink: f.webViewLink || `https://drive.google.com/file/d/${f.id}/view`,
                thumbnailLink: f.thumbnailLink || null,
                iconLink: f.iconLink || null,
            })),
            nextPageToken: data.nextPageToken || null,
        };
    }

    /**
     * Membuka izin baca publik (siapa saja yang memiliki link -> viewer) HANYA untuk 1 file
     * hasil tugas terpilih. Tidak pernah mengubah izin folder atau file pribadi lain.
     */
    async shareFilePublicly(userId, fileId) {
        if (!userId || !fileId || !this.isConfigured()) return false;
        try {
            const accessToken = await this._getValidAccessToken(userId);
            const res = await fetch(`${GOOGLE_DRIVE_API}/files/${encodeURIComponent(fileId)}/permissions`, {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ role: 'reader', type: 'anyone' }),
                signal: AbortSignal.timeout(10000),
            });
            return res.ok;
        } catch (err) {
            logger.warn({ err: err?.message, userId, fileId }, 'Could not auto-share Google Drive file');
            return false;
        }
    }
}
