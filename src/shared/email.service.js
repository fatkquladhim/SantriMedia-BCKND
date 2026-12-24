import { createAnonClient } from '../config/supabase.js';
import { env } from '../config/environment.js';
import { logger } from './logger.js';

/**
 * Kirim magic link memakai email bawaan Supabase.
 *
 * Email bawaan Supabase HANYA bisa mengirim template yang sudah
 * ditentukan (konfirmasi, pemulihan, magic link, undangan). Kita
 * memakainya lewat jalur magic link, lalu NIS ditampilkan di aplikasi
 * pada halaman profil.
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
 * Kirim email verifikasi saat pendaftaran.
 * Memakai email konfirmasi bawaan Supabase, jadi cukup
 * mendaftarkan user dengan email_confirm: false.
 */
export function buildVerificationNotice() {
    return 'Pendaftaran berhasil. Silakan buka email Anda dan verifikasi terlebih dahulu sebelum menunggu persetujuan admin.';
}
