import { supabaseAdmin } from '../../config/supabase.js';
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
    async register({ email, password }) {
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
        const { data, error } = await supabaseAdmin.auth.signInWithPassword({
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
                is_profile_complete, nomor_induk, rejection_reason, status_reason,
                total_poin, avatar_url, bio, alamat, no_hp,
                divisi_id, divisi:divisi_id ( id, nama )
            `)
            .eq('id', userId)
            .single();

        if (error) throw error;

        const { data: permissions } = await supabaseAdmin
            .from('user_permissions')
            .select('permission, target_id')
            .eq('user_id', userId);

        return {
            ...profile,
            dynamic_permissions: (permissions || []).map(p => p.permission),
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
            .select('base_role, status')
            .eq('id', userId)
            .single();

        if (currentError || !current) {
            throw new ValidationError([{ field: 'id', message: 'Profil tidak ditemukan' }]);
        }

        if (current.status !== 'active') {
            throw new UnauthorizedError('Akun belum disetujui admin.');
        }

        const { data, error } = await supabaseAdmin
            .from('profiles')
            .update({
                full_name,
                divisi_id: divisi_id || null,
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
}
