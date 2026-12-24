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

function maskClientId(clientId) {
    const clean = String(clientId || '').trim();
    if (!clean) return null;
    if (clean.length <= 14) return `${clean.slice(0, 4)}...${clean.slice(-4)}`;
    return `${clean.slice(0, 8)}...${clean.slice(-10)}`;
}

export class DriveService {
    hasServerConfig() {
        return Boolean(env.googleDrive?.clientId && env.googleDrive?.clientSecret);
    }

    getRedirectUri(fallbackCallbackUrl = '') {
        return (env.googleDrive?.redirectUri || fallbackCallbackUrl || '').trim();
    }

    /**
     * Resolusi kredensial OAuth untuk user tertentu:
     * prioritas 1 -> kredensial Google Cloud Console pribadi user (BYO OAuth),
     * prioritas 2 -> kredensial default server (jika dikonfigurasi admin).
     */
    async _resolveOAuthConfig(userId, fallbackCallbackUrl = '') {
        const redirectUri = this.getRedirectUri(fallbackCallbackUrl);
        if (userId) {
            const { data: conn, error } = await supabaseAdmin
                .from('user_drive_connections')
                .select('custom_client_id, custom_client_secret_enc')
                .eq('user_id', userId)
                .maybeSingle();
            if (error) throw error;

            if (conn?.custom_client_id && conn?.custom_client_secret_enc) {
                if (!redirectUri) {
                    throw new AppError('Redirect URI callback Google Drive belum tersedia di server.', 503);
                }
                return {
                    clientId: conn.custom_client_id,
                    clientSecret: decryptSecret(conn.custom_client_secret_enc),
                    redirectUri,
                    source: 'user',
                };
            }
        }

        if (this.hasServerConfig() && redirectUri) {
            return {
                clientId: env.googleDrive.clientId,
                clientSecret: env.googleDrive.clientSecret,
                redirectUri,
                source: 'server',
            };
        }

        throw new AppError(
            'Kredensial Google Cloud OAuth belum diisi. Masukkan Client ID dan Client Secret milik Anda di halaman Profil, atau tempel link Google Drive langsung.',
            400
        );
    }

    async saveUserConfig(userId, { clientId, clientSecret }) {
        const cleanId = String(clientId || '').trim();
        const cleanSecret = String(clientSecret || '').trim();

        if (!cleanId || cleanId.length < 10 || !cleanId.includes('.apps.googleusercontent.com')) {
            throw new AppError('Format Google Client ID tidak valid (harus berakhiran .apps.googleusercontent.com).', 400);
        }
        if (!cleanSecret || cleanSecret.length < 8) {
            throw new AppError('Google Client Secret wajib diisi.', 400);
        }

        const { error } = await supabaseAdmin
            .from('user_drive_connections')
            .upsert({
                user_id: userId,
                custom_client_id: cleanId,
                custom_client_secret_enc: encryptSecret(cleanSecret),
                // Reset token lama karena Client ID/Secret berubah.
                access_token_enc: null,
                refresh_token_enc: null,
                token_expires_at: null,
                google_email: null,
                updated_at: new Date().toISOString(),
            }, { onConflict: 'user_id' });

        if (error) throw error;
        logger.info({ userId }, 'Saved custom user Google Drive OAuth config');
        return {
            has_custom_config: true,
            custom_client_id_masked: maskClientId(cleanId),
        };
    }

    async clearUserConfig(userId) {
        const { error } = await supabaseAdmin
            .from('user_drive_connections')
            .delete()
            .eq('user_id', userId);
        if (error) throw error;
        return true;
    }

    async buildAuthUrl(userId, returnTo = '/dashboard/profile', fallbackCallbackUrl = '') {
        const cfg = await this._resolveOAuthConfig(userId, fallbackCallbackUrl);
        const safeReturnTo = typeof returnTo === 'string' && returnTo.startsWith('/') && !returnTo.startsWith('//')
            ? returnTo
            : '/dashboard/profile';
        const state = signOAuthState({ userId, returnTo: safeReturnTo, redirectUri: cfg.redirectUri });
        const params = new URLSearchParams({
            client_id: cfg.clientId,
            redirect_uri: cfg.redirectUri,
            response_type: 'code',
            scope: DRIVE_SCOPES,
            access_type: 'offline',
            prompt: 'consent',
            include_granted_scopes: 'true',
            state,
        });
        return `${GOOGLE_AUTH_URL}?${params.toString()}`;
    }

    async handleCallback(code, stateParam, fallbackCallbackUrl = '') {
        if (!code) throw new AppError('Kode otorisasi Google tidak ditemukan.', 400);
        const { userId, returnTo, redirectUri: stateRedirectUri } = verifyOAuthState(stateParam);
        const cfg = await this._resolveOAuthConfig(userId, stateRedirectUri || fallbackCallbackUrl);

        const tokenRes = await fetch(GOOGLE_TOKEN_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
                code: String(code),
                client_id: cfg.clientId,
                client_secret: cfg.clientSecret,
                redirect_uri: stateRedirectUri || cfg.redirectUri,
                grant_type: 'authorization_code',
            }),
            signal: AbortSignal.timeout(15000),
        });
        const tokenData = await tokenRes.json().catch(() => ({}));
        if (!tokenRes.ok || !tokenData.access_token) {
            throw new AppError(`Gagal menukar token Google Drive: ${tokenData.error_description || tokenRes.statusText}`, 400);
        }

        const profileRes = await fetch(GOOGLE_USERINFO_URL, {
            headers: { Authorization: `Bearer ${tokenData.access_token}` },
            signal: AbortSignal.timeout(10000),
        });
        const profileData = await profileRes.json().catch(() => ({}));
        const googleEmail = String(profileData.email || 'Akun Google Terhubung');

        const expiresAt = tokenData.expires_in
            ? new Date(Date.now() + Number(tokenData.expires_in) * 1000).toISOString()
            : null;

        const { data: existing } = await supabaseAdmin
            .from('user_drive_connections')
            .select('refresh_token_enc, custom_client_id, custom_client_secret_enc')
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
                custom_client_id: existing?.custom_client_id || null,
                custom_client_secret_enc: existing?.custom_client_secret_enc || null,
                connected_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
            }, { onConflict: 'user_id' });
        if (error) throw error;

        logger.info({ userId, googleEmail, source: cfg.source }, 'Google Drive connected');
        return { userId, googleEmail, returnTo: returnTo || '/dashboard/profile' };
    }

    async getStatus(userId, fallbackCallbackUrl = '') {
        const hasServer = this.hasServerConfig();
        const redirectUri = this.getRedirectUri(fallbackCallbackUrl);
        const { data, error } = await supabaseAdmin
            .from('user_drive_connections')
            .select('google_email, connected_at, access_token_enc, custom_client_id, custom_client_secret_enc')
            .eq('user_id', userId)
            .maybeSingle();
        if (error) throw error;

        const hasCustom = Boolean(data?.custom_client_id && data?.custom_client_secret_enc);
        const isConnected = Boolean(data?.access_token_enc);
        return {
            configured: hasCustom || hasServer,
            has_server_config: hasServer,
            has_custom_config: hasCustom,
            custom_client_id_masked: maskClientId(data?.custom_client_id),
            redirect_uri: redirectUri || null,
            connected: isConnected,
            google_email: isConnected ? (data?.google_email || null) : null,
            connected_at: isConnected ? (data?.connected_at || null) : null,
        };
    }

    async disconnect(userId) {
        const { data: existing } = await supabaseAdmin
            .from('user_drive_connections')
            .select('custom_client_id, custom_client_secret_enc')
            .eq('user_id', userId)
            .maybeSingle();

        // Jika user menyimpan Client ID/Secret sendiri, putuskan sesi OAuth saja tanpa menghapus kredensial pribadinya.
        if (existing?.custom_client_id && existing?.custom_client_secret_enc) {
            const { error } = await supabaseAdmin
                .from('user_drive_connections')
                .update({
                    google_email: null,
                    access_token_enc: null,
                    refresh_token_enc: null,
                    token_expires_at: null,
                    updated_at: new Date().toISOString(),
                })
                .eq('user_id', userId);
            if (error) throw error;
            return true;
        }

        const { error } = await supabaseAdmin
            .from('user_drive_connections')
            .delete()
            .eq('user_id', userId);
        if (error) throw error;
        return true;
    }

    async _getValidAccessToken(userId) {
        const { data: conn, error } = await supabaseAdmin
            .from('user_drive_connections')
            .select('*')
            .eq('user_id', userId)
            .maybeSingle();
        if (error) throw error;
        if (!conn || !conn.access_token_enc) {
            throw new AppError('Akun Google Drive Anda belum terhubung. Hubungkan terlebih dahulu di halaman Profil.', 400);
        }

        const expiresMs = conn.token_expires_at ? Date.parse(conn.token_expires_at) : 0;
        const needsRefresh = !expiresMs || Date.now() > expiresMs - 60_000;
        if (!needsRefresh) {
            return decryptSecret(conn.access_token_enc);
        }

        const cfg = await this._resolveOAuthConfig(userId);
        const refreshToken = decryptSecret(conn.refresh_token_enc);
        if (!refreshToken) {
            throw new AppError('Sesi Google Drive habis; silakan hubungkan ulang di halaman Profil.', 401);
        }

        const refreshRes = await fetch(GOOGLE_TOKEN_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
                client_id: cfg.clientId,
                client_secret: cfg.clientSecret,
                refresh_token: refreshToken,
                grant_type: 'refresh_token',
            }),
            signal: AbortSignal.timeout(15000),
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
        if (!userId || !fileId) return false;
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
