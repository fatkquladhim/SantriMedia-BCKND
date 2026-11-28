import crypto from 'node:crypto';
import { env } from '../../config/environment.js';
import { AppError } from '../../shared/errors.js';

function getKeyMaterial() {
    const rawSecret = env.googleDrive?.tokenSecret || env.supabase?.serviceRoleKey || 'dev-fallback-drive-secret';
    return crypto.createHash('sha256').update(rawSecret).digest();
}

export function encryptSecret(plaintext) {
    if (!plaintext) return null;
    const key = getKeyMaterial();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptSecret(payload) {
    if (!payload) return null;
    const parts = String(payload).split('.');
    if (parts.length !== 3) throw new AppError('Token Drive tersimpan rusak; silakan hubungkan ulang.', 401);
    const [ivB64, tagB64, dataB64] = parts;
    const key = getKeyMaterial();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
    const decrypted = Buffer.concat([
        decipher.update(Buffer.from(dataB64, 'base64url')),
        decipher.final(),
    ]);
    return decrypted.toString('utf8');
}

export function signOAuthState(payload, ttlMs = 10 * 60 * 1000) {
    const key = getKeyMaterial();
    const envelope = {
        ...payload,
        exp: Date.now() + ttlMs,
        nonce: crypto.randomBytes(8).toString('base64url'),
    };
    const encoded = Buffer.from(JSON.stringify(envelope), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', key).update(encoded).digest('base64url');
    return `${encoded}.${sig}`;
}

export function verifyOAuthState(stateStr) {
    if (!stateStr || !String(stateStr).includes('.')) {
        throw new AppError('State OAuth tidak valid.', 400);
    }
    const [encoded, sig] = String(stateStr).split('.');
    const key = getKeyMaterial();
    const expectedSig = crypto.createHmac('sha256', key).update(encoded).digest('base64url');
    const sigBuf = Buffer.from(sig || '', 'utf8');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
        throw new AppError('Tanda tangan OAuth state tidak valid.', 400);
    }
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!parsed.exp || Date.now() > parsed.exp || !parsed.userId) {
        throw new AppError('Sesi otorisasi Google Drive telah kedaluwarsa. Silakan ulangi.', 400);
    }
    return parsed;
}
