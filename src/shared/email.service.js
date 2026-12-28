import { createAnonClient } from '../config/supabase.js';
import { env } from '../config/environment.js';
import { logger } from './logger.js';

/**
 * Kirim magic link memakai email bawaan Supabase.
 *
 * Kegagalan pengiriman tidak boleh membatalkan persetujuan admin,
 * karena akun sudah aktif dan pengguna tetap bisa login dengan
 * email + password seperti biasa.
 */
export async function sendApprovalMagicLink(email) {
    const redirectTo = env.authCallbackUrl;
    const authClient = createAnonClient();

    const { error } = await authClient.auth.signInWithOtp({
        email,
        options: { emailRedirectTo: redirectTo },
    });

    if (error) {
        logger.error({ email, msg: error.message }, 'Gagal mengirim magic link');
        return { sent: false, reason: error.message };
    }

    logger.info({ email }, 'Magic link persetujuan terkirim');
    return { sent: true };
}

/**
 * Kirim ulang email verifikasi signup melalui Supabase Auth.
 */
export async function sendSignupVerificationEmail(email) {
    const redirectTo = env.authCallbackUrl;
    const authClient = createAnonClient();

    const { error } = await authClient.auth.resend({
        type: 'signup',
        email,
        options: { emailRedirectTo: redirectTo },
    });

    if (error) {
        logger.warn({ email, msg: error.message }, 'Gagal mengirim ulang email verifikasi');
        return { sent: false, reason: error.message };
    }

    logger.info({ email }, 'Email verifikasi pendaftaran terkirim ulang');
    return { sent: true };
}

export function buildVerificationNotice(emailSent = true) {
    if (!emailSent) {
        return 'Pendaftaran berhasil dan masuk antrean admin. Pengiriman email verifikasi sedang terkendala batas kirim, silakan klik Kirim Ulang atau minta Admin memverifikasi langsung.';
    }
    return 'Permintaan pendaftaran diterima. Jika email belum terdaftar, silakan buka email Anda (cek juga folder Spam) dan klik tautan verifikasi sebelum menunggu persetujuan admin. Jika akun sudah ada, silakan langsung masuk.';
}
