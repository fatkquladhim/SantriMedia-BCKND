import { supabaseAdmin } from '../../config/supabase.js';
import { logger } from '../../shared/logger.js';
import { NotFoundError, ConflictError } from '../../shared/errors.js';
import { sendApprovalMagicLink, sendSignupVerificationEmail } from '../../shared/email.service.js';
import { invalidateUserCache } from '../../middleware/authGuard.js';
import { auditAdmin } from '../../shared/audit.js';
import { sanitizePostgrestFilter } from '../../shared/sanitize.js';
import { UsersService } from '../users/users.service.js';

const usersService = new UsersService();

const PROFILE_SELECT = `
    id, email, full_name, avatar_url, status, email_verified, base_role,
    nomor_induk, rejection_reason, created_at, approved_at
`;

export class RegistrationsService {
    /**
     * Daftar pendaftaran untuk antrean approval admin.
     * `email_verified` menentukan bisa/tidaknya disetujui.
     */
    async list({ status, emailVerified, search, offset, limit }) {
        let query = supabaseAdmin
            .from('profiles')
            .select(PROFILE_SELECT, { count: 'exact' });

        if (status) query = query.eq('status', status);
        if (emailVerified !== undefined) query = query.eq('email_verified', emailVerified);
        if (search) {
            const safeSearch = sanitizePostgrestFilter(search);
            if (safeSearch) query = query.ilike('email', `%${safeSearch}%`);
        }

        const { data, count, error } = await query
            .order('created_at', { ascending: false })
            .range(offset, offset + limit - 1);

        if (error) throw error;
        return { data, total: count };
    }

    async getById(userId) {
        const { data, error } = await supabaseAdmin
            .from('profiles')
            .select(PROFILE_SELECT)
            .eq('id', userId)
            .single();

        if (error || !data) throw new NotFoundError('Pendaftaran');
        return data;
    }

    /**
     * Setujui pendaftaran.
     *
     * Urutan penting:
     *   1. pastikan email sudah diverifikasi
     *   2. panggil fungsi DB (menghasilkan NIS + mengaktifkan akun,
     *      idempoten dan aman terhadap pemanggilan bersamaan)
     *   3. samakan user_metadata agar frontend melihat status baru
     *   4. kirim magic link (kegagalan tidak membatalkan persetujuan)
     */
    async approve(userId, adminId) {
        const registration = await this.getById(userId);

        if (registration.status !== 'pending') {
            throw new ConflictError(
                `Pendaftaran ini sudah berstatus "${registration.status}" dan tidak bisa disetujui lagi.`
            );
        }

        // Jika email belum terverifikasi (misal email terhambat/limit mailer), admin aktif bisa langsung memverifikasi sekaligus menyetujui.
        const verifiedByAdmin = !registration.email_verified;
        if (verifiedByAdmin) {
            const { error: confirmErr } = await supabaseAdmin.auth.admin.updateUserById(userId, {
                email_confirm: true,
            });
            if (confirmErr) {
                logger.error({ userId, msg: confirmErr.message }, 'Gagal memverifikasi email pendaftar secara manual');
                throw confirmErr;
            }
        }

        const { data, error } = await supabaseAdmin.rpc('approve_registration', {
            p_user_id: userId,
            p_admin_id: adminId,
        });

        if (error) {
            logger.error({ userId, code: error.code, msg: error.message }, 'approve_registration gagal');
            throw error;
        }

        const result = Array.isArray(data) ? data[0] : data;

        // Sinkronkan ke auth metadata supaya sesi yang sedang berjalan
        // ikut melihat status baru tanpa perlu login ulang.
        const { error: metaError } = await supabaseAdmin.auth.admin.updateUserById(userId, {
            user_metadata: {
                account_status: 'active',
                nomor_induk: result.nomor_induk,
            },
        });
        if (metaError) {
            logger.warn({ userId, msg: metaError.message }, 'Gagal sinkronkan user_metadata');
        }

        invalidateUserCache(userId);

        const email = await sendApprovalMagicLink(result.email);

        await auditAdmin.action(
            adminId,
            'registration.approve',
            { userId, nomor_induk: result.nomor_induk, emailSent: email.sent, verifiedByAdmin },
            'warning'
        );

        return {
            ...result,
            verified_by_admin: verifiedByAdmin,
            email_sent: email.sent,
            email_note: email.sent
                ? null
                : 'Akun sudah aktif, tetapi email tidak terkirim. Anggota tetap bisa login dengan email dan password.',
        };
    }

    async resendVerification(userId, adminId) {
        const registration = await this.getById(userId);
        if (registration.status !== 'pending') {
            throw new ConflictError(`Pendaftaran ini sudah berstatus "${registration.status}".`);
        }
        if (registration.email_verified) {
            throw new ConflictError('Email pendaftar ini sudah terverifikasi.');
        }

        const res = await sendSignupVerificationEmail(registration.email);

        await auditAdmin.action(
            adminId,
            'registration.resend_verification',
            { userId, email: registration.email, sent: res.sent },
            'info'
        );

        return {
            id: userId,
            email: registration.email,
            sent: res.sent,
            reason: res.sent ? null : res.reason,
        };
    }

    async reject(userId, adminId, reason) {
        const registration = await this.getById(userId);

        if (registration.status !== 'pending') {
            throw new ConflictError(
                `Pendaftaran ini sudah berstatus "${registration.status}".`
            );
        }

        const { error } = await supabaseAdmin.rpc('reject_registration', {
            p_user_id: userId,
            p_admin_id: adminId,
            p_reason: reason || null,
        });

        if (error) {
            logger.error({ userId, code: error.code, msg: error.message }, 'reject_registration gagal');
            throw error;
        }

        const { error: metaError } = await supabaseAdmin.auth.admin.updateUserById(userId, {
            user_metadata: { account_status: 'rejected' },
        });
        if (metaError) {
            logger.warn({ userId, msg: metaError.message }, 'Gagal sinkronkan user_metadata');
        }

        invalidateUserCache(userId);

        await auditAdmin.action(
            adminId,
            'registration.reject',
            { userId, reason: reason || null },
            'warning'
        );

        return { id: userId, status: 'rejected' };
    }

    /**
     * Batalkan penolakan sehingga anggota bisa menunggu lagi.
     */
    async reinstate(userId, adminId) {
        const registration = await this.getById(userId);

        if (registration.status !== 'rejected') {
            throw new ConflictError('Hanya pendaftaran yang ditolak yang bisa dikembalikan.');
        }

        const { data, error } = await supabaseAdmin
            .from('profiles')
            .update({
                status: 'pending',
                rejection_reason: null,
                approved_by: null,
                approved_at: null,
                updated_at: new Date().toISOString(),
            })
            .eq('id', userId)
            .select(PROFILE_SELECT)
            .single();

        if (error) throw error;

        const { error: metaError } = await supabaseAdmin.auth.admin.updateUserById(userId, {
            user_metadata: { account_status: 'pending' },
        });
        if (metaError) {
            logger.warn({ userId, msg: metaError.message }, 'Gagal sinkronkan user_metadata');
        }

        await auditAdmin.action(
            adminId,
            'registration.reinstate',
            { userId },
            'info'
        );

        invalidateUserCache(userId);
        return data;
    }

    /**
     * Hapus permanen pendaftaran yang sudah ditolak (membersihkan profil & akun Auth).
     */
    async removeRejected(userId, adminId) {
        const registration = await this.getById(userId);

        if (registration.status !== 'rejected') {
            throw new ConflictError('Hanya pendaftaran berstatus ditolak yang dapat dihapus permanen dari antrean ini.');
        }

        await usersService.remove(userId);

        await auditAdmin.action(
            adminId,
            'registration.delete_rejected',
            { userId, email: registration.email },
            'warning'
        );

        return { id: userId, deleted: true };
    }
}
