import crypto from 'node:crypto';
import { supabaseAdmin, createAnonClient } from '../../config/supabase.js';
import { logger } from '../../shared/logger.js';
import { auditAuth, auditData } from '../../shared/audit.js';
import { ConflictError, UnauthorizedError, ValidationError } from '../../shared/errors.js';
import { buildVerificationNotice } from '../../shared/email.service.js';
import { invalidateUserCache } from '../../middleware/authGuard.js';

export class AuthService {
    /**
     * Pendaftaran akun baru.
     *
     * Alur v2:
     *   1. Validasi email belum terdaftar
     *   2. Buat user di Supabase Auth dengan email_confirm: false
     *      -> Supabase mengirim email verifikasi
     *   3. Trigger handle_new_user membuat profil berstatus 'pending'
     *
     * Tidak ada whitelist lagi: siapa pun boleh mendaftar, yang
     * menahan adalah persetujuan admin.
     */
    async checkLeakedPassword(password) {
        try {
            const sha1 = crypto.createHash('sha1').update(String(password)).digest('hex').toUpperCase();
            const prefix = sha1.slice(0, 5);
            const suffix = sha1.slice(5);
            const res = await fetch(`https://api.pwnedpasswords.com/range/${prefix}`, {
                headers: { 'Add-Padding': 'true', 'User-Agent': 'SantriMedia-SecurityCheck' },
                signal: AbortSignal.timeout(2500),
            });
            if (!res.ok) return;
            const text = await res.text();
            for (const line of text.split(/\r?\n/)) {
                const [hashSuffix, countStr] = line.split(':');
                if (hashSuffix?.trim() === suffix && Number(countStr) > 0) {
                    throw new ValidationError([{
                        field: 'password',
                        message: 'Kata sandi ini pernah bocor di internet. Gunakan kombinasi kata sandi lain yang lebih unik.',
                    }]);
                }
            }
        } catch (err) {
            if (err instanceof ValidationError) throw err;
            logger.warn({ msg: err?.message }, 'HIBP leaked password check skipped (network/timeout)');
        }
    }

    async register({ email, password }) {
        await this.checkLeakedPassword(password);

        const { data: existing } = await supabaseAdmin
            .from('profiles')
            .select('id, status')
            .eq('email', email)
            .maybeSingle();

        if (existing) {
            throw new ConflictError('Email ini sudah terdaftar. Silakan masuk atau hubungi admin.');
        }

        const { data, error } = await supabaseAdmin.auth.admin.createUser({
            email,
            password,
            email_confirm: false, // menunggu klik verifikasi di email
        });

        if (error) {
            //OTP9/email sudah ada tapi tidak terkonfirmasi
            if (/already been registered|already exists/i.test(error.message || '')) {
                throw new ConflictError('Email ini sudah terdaftar. Silakan masuk atau hubungi admin.');
            }
            logger.error({ email, msg: error.message }, 'Gagal membuat user');
            throw error;
        }

        // Profil dibuat otomatis oleh trigger handle_new_user.
        const { data: profile } = await supabaseAdmin
            .from('profiles')
            .select('id, email, status, email_verified, created_at')
            .eq('id', data.user.id)
            .single();

        await auditData.create(
            data.user.id,
            'user',
            'profile',
            profile?.id,
            { email, status: profile?.status }
        );

        logger.info({ userId: data.user.id }, 'Pendaftaran baru menunggu persetujuan');

        return {
            email,
            status: profile?.status || 'pending',
            notice: buildVerificationNotice(),
        };
    }

    /**
     * Login.
     *
     * Login TIDAK diblokir oleh status akun: pengguna yang masih
     * pending tetap boleh masuk dan melihat layar "menunggu
     * persetujuan". Pembatasan akses aplikasi dilakukan di
     * middleware accountActive.
     */
    async login({ email, password, metadata }) {
        // Pakai ephemeral anon client agar singleton supabaseAdmin tidak pernah tertimpa JWT user.
        const authClient = createAnonClient();
        const { data, error } = await authClient.auth.signInWithPassword({
            email,
            password,
        });

        if (error) {
            await auditAuth.failed_login(email, { msg: error.message, ...metadata });
            throw new UnauthorizedError('Email atau kata sandi salah.');
        }

        const { data: profile } = await supabaseAdmin
            .from('profiles')
            .select('id, base_role, status, rejection_reason, status_reason')
            .eq('id', data.user.id)
            .single();

        if (!profile) {
            throw new UnauthorizedError('Profil akun tidak ditemukan. Hubungi admin.');
        }

        await auditAuth.login(data.user.id, profile.base_role, metadata);

        return {
            user: data.user,
            session: data.session,
            account: {
                status: profile.status,
                base_role: profile.base_role,
                rejection_reason: profile.rejection_reason,
                status_reason: profile.status_reason,
            },
        };
    }

    /**
     * Profil pengguna yang sedang login, termasuk permission dan
     * field yang dibutuhkan frontend (status, NIS, kelengkapan).
     */
    async getMe(userId) {
        const { data: profile, error } = await supabaseAdmin
            .from('profiles')
            .select(`
                id, email, full_name, base_role, status, email_verified,
                is_profile_complete, has_seen_tour, nomor_induk, rejection_reason, status_reason,
                total_poin, avatar_url, bio, alamat, no_hp, last_seen_at,
                divisi_id, divisi:divisi_id ( id, nama ),
                user_permissions:user_permissions!user_permissions_user_id_fkey ( permission )
            `)
            .eq('id', userId)
            .single();

        if (error) throw error;

        const { user_permissions: perms, ...rest } = profile;
        return {
            ...rest,
            dynamic_permissions: Array.isArray(perms) ? perms.map(p => p.permission) : [],
        };
    }

    /**
     * Melengkapi profil setelah login.
     * Field wajib: nama lengkap, divisi, nomor HP, alamat.
     * NIS TIDAK diisi di sini — sudah dibuat saat admin menyetujui.
     */
    async completeProfile(userId, { full_name, divisi_id, no_hp, alamat }) {
        const { data: current, error: currentError } = await supabaseAdmin
            .from('profiles')
            .select('base_role, status, is_profile_complete, divisi_id')
            .eq('id', userId)
            .single();

        if (currentError || !current) {
            throw new ValidationError([{ field: 'id', message: 'Profil tidak ditemukan' }]);
        }

        if (current.status !== 'active') {
            throw new UnauthorizedError('Akun belum disetujui admin.');
        }

        // Kunci divisi setelah onboarding selesai agar user non-admin tidak bisa pindah divisi sendiri.
        const resolvedDivisiId = current.base_role === 'admin' || !current.is_profile_complete
            ? (divisi_id || null)
            : (current.divisi_id || null);

        const { data, error } = await supabaseAdmin
            .from('profiles')
            .update({
                full_name,
                divisi_id: resolvedDivisiId,
                no_hp: no_hp || null,
                alamat: alamat || null,
                is_profile_complete: true,
                updated_at: new Date().toISOString(),
            })
            .eq('id', userId)
            .select(`
                id, email, full_name, base_role, status, is_profile_complete,
                nomor_induk, avatar_url, bio, alamat, no_hp,
                divisi_id, divisi:divisi_id ( id, nama )
            `)
            .single();

        if (error) throw error;

        // Sinkronkan ke metadata supaya JWT ikut memuat status terbaru.
        const { error: metaError } = await supabaseAdmin.auth.admin.updateUserById(userId, {
            user_metadata: { is_profile_complete: true },
        });
        if (metaError) {
            logger.warn({ userId, msg: metaError.message }, 'Gagal sinkronkan user_metadata');
        }

        // Cache authGuard masih menyimpan is_profile_complete = false,
        // tanpa ini user terkunci 403 sampai cache kedaluwarsa.
        invalidateUserCache(userId);

        logger.info({ userId }, 'Profil dilengkapi');
        return data;
    }

    /** Data referensi untuk form pelengkap profil. */
    async getOnboardingData() {
        const { data: divisi, error: divisiError } =
            await supabaseAdmin.from('divisi').select('id, nama').order('nama');

        if (divisiError) throw divisiError;

        return { divisi };
    }

    async recordHeartbeat(userId) {
        const now = Date.now();
        const lastWrite = heartbeatMemory.get(userId) || 0;
        if (now - lastWrite < HEARTBEAT_MIN_INTERVAL_MS) {
            return { throttled: true, last_seen_at: new Date(lastWrite).toISOString() };
        }
        if (heartbeatMemory.size > 2000) heartbeatMemory.clear();
        const iso = new Date(now).toISOString();
        heartbeatMemory.set(userId, now);

        const { error } = await supabaseAdmin
            .from('profiles')
            .update({ last_seen_at: iso })
            .eq('id', userId);
        if (error) {
            heartbeatMemory.delete(userId);
            throw error;
        }
        return { throttled: false, last_seen_at: iso };
    }
}

const HEARTBEAT_MIN_INTERVAL_MS = 150 * 1000;
const heartbeatMemory = new Map();
