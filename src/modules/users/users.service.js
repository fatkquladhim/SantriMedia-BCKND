import { supabaseAdmin } from '../../config/supabase.js';
import { env } from '../../config/environment.js';
import { logger } from '../../shared/logger.js';
import { invalidateUserCache } from '../../middleware/authGuard.js';
import { sanitizePostgrestFilter } from '../../shared/sanitize.js';
import { ConflictError, NotFoundError } from '../../shared/errors.js';
import { auditAdmin } from '../../shared/audit.js';

export class UsersService {
    async list({ limit, offset, search, role, divisiId, status = 'active' }) {
        let query = supabaseAdmin
            .from('profiles')
            .select('*, divisi:divisi_id(id, nama), dynamic_permissions:user_permissions!user_permissions_user_id_fkey(permission)', { count: 'exact' });

        if (status && status !== 'all') {
            const statuses = String(status).split(',').map(s => s.trim()).filter(Boolean);
            if (statuses.length === 1) {
                query = query.eq('status', statuses[0]);
            } else if (statuses.length > 1) {
                query = query.in('status', statuses);
            }
        }

        if (search) {
            const safeSearch = sanitizePostgrestFilter(search);
            if (safeSearch) {
                query = query.or(`full_name.ilike.%${safeSearch}%,email.ilike.%${safeSearch}%,nomor_induk.ilike.%${safeSearch}%`);
            }
        }
        if (role) {
            query = query.eq('base_role', role);
        }
        if (divisiId) {
            query = query.eq('divisi_id', divisiId);
        }

        const { data, count, error } = await query
            .order('created_at', { ascending: false })
            .range(offset, offset + limit - 1);

        if (error) throw error;
        return { data, total: count };
    }

    async getById(id) {
        const { data: profile, error } = await supabaseAdmin
            .from('profiles')
            .select(`
        *,
        divisi:divisi_id ( id, nama )
      `)
            .eq('id', id)
            .single();

        if (error) throw error;

        const { data: permissions } = await supabaseAdmin
            .from('user_permissions')
            .select('permission, granted_by, granted_at')
            .eq('user_id', id);

        return { ...profile, dynamic_permissions: permissions || [] };
    }

    async create(userData, adminId = null) {
        const { email, password, full_name, base_role, divisi_id } = userData;

        // 1. Create User in Auth. Trigger trg_handle_new_user akan
        //    otomatis membuat baris profiles berstatus 'pending'.
        //
        //    Tidak ada lagi langkah whitelist: pada skema v2 pendaftaran
        //    terbuka dan yang menahan adalah approval admin, bukan
        //    tabel allowed_registrations (tabel itu sudah dibuang).
        const { data: authData, error: authError } = await supabaseAdmin.auth.admin.createUser({
            email,
            password,
            email_confirm: true,
            user_metadata: { 
                full_name, 
                fullName: full_name,
                email,
            }
        });
        if (authError) throw authError;

        // 2. Lengkapi profil yang dibuat trigger. Admin membuat staff
        //    yang langsung aktif, jadi status ditetapkan di sini.
        const { data: profile, error: profError } = await supabaseAdmin
            .from('profiles')
            .update({
                full_name,
                base_role: base_role || 'user',
                status: 'active',
                email_verified: true,
                divisi_id: divisi_id || null,
                is_profile_complete: true,
                approved_by: adminId,
                approved_at: adminId ? new Date().toISOString() : null,
            })
            .eq('id', authData.user.id)
            .select()
            .single();

        if (profError) throw profError;
        return profile;
    }

    async remove(id) {
        // shortcut: multi-table cleanup runs via REST calls instead of one SQL transaction; upgrade to a Postgres RPC when adding a migration.
        const nullifyResults = await Promise.all([
            supabaseAdmin.from('user_permissions').update({ granted_by: null }).eq('granted_by', id),
            supabaseAdmin.from('tasks').update({ assigned_to: null }).eq('assigned_to', id),
            supabaseAdmin.from('izin_malam').update({ approved_by: null }).eq('approved_by', id),
            supabaseAdmin.from('peminjaman_alat').update({ approved_by: null }).eq('approved_by', id),
            supabaseAdmin.from('sewa_alat').update({ updated_by: null }).eq('updated_by', id),
            supabaseAdmin.from('staff_alat_profil').update({ updated_by: null }).eq('updated_by', id),
            supabaseAdmin.from('profiles').update({ approved_by: null }).eq('approved_by', id),
        ]);
        const nullifyError = nullifyResults.find(r => r.error)?.error;
        if (nullifyError) throw nullifyError;

        const deleteResults = await Promise.all([
            supabaseAdmin.from('tasks').delete().eq('created_by', id),
            supabaseAdmin.from('izin_malam').delete().eq('user_id', id),
            supabaseAdmin.from('peminjaman_alat').delete().eq('user_id', id),
            supabaseAdmin.from('notifications').delete().eq('user_id', id),
            supabaseAdmin.from('grade_history').delete().eq('user_id', id),
        ]);
        const deleteError = deleteResults.find(r => r.error)?.error;
        if (deleteError) throw deleteError;

        const { error: profError } = await supabaseAdmin
            .from('profiles')
            .delete()
            .eq('id', id);
        if (profError) throw profError;

        const { error: authError } = await supabaseAdmin.auth.admin.deleteUser(id);
        if (authError) throw authError;

        invalidateUserCache(id);
        logger.info({ userId: id }, 'User deleted');
    }

    async update(id, updateData) {
        if (!updateData || Object.keys(updateData).length === 0) {
            return this.getById(id);
        }

        const { data, error } = await supabaseAdmin
            .from('profiles')
            .update({ ...updateData, updated_at: new Date().toISOString() })
            .eq('id', id)
            .select('*')
            .single();

        if (error) throw error;

        // Sinkronkan is_profile_complete ke auth metadata agar JWT ikut berubah.
        if (updateData.is_profile_complete) {
            const { error: metaError } = await supabaseAdmin.auth.admin.updateUserById(id, {
                user_metadata: { is_profile_complete: true },
            });
            if (metaError) {
                logger.warn({ id, msg: metaError.message }, 'Gagal sinkronkan user_metadata');
            }
        }

        invalidateUserCache(id);
        logger.info({ userId: id }, 'Profile updated');
        return data;
    }

    async generatePasswordResetLink(userId, adminId) {
        const { data: profile, error } = await supabaseAdmin
            .from('profiles')
            .select('id, email, full_name')
            .eq('id', userId)
            .maybeSingle();
        if (error) throw error;
        if (!profile?.email) throw new NotFoundError('Pengguna');

        const redirectTo = `${env.authCallbackUrl}?next=/reset-password`;
        const { data: linkData, error: linkErr } = await supabaseAdmin.auth.admin.generateLink({
            type: 'recovery',
            email: profile.email,
            options: { redirectTo },
        });
        if (linkErr) throw linkErr;

        await auditAdmin.action(
            adminId,
            'user.generate_password_reset_link',
            { targetUserId: userId, email: profile.email },
            'warning'
        );

        const hashedToken = linkData?.properties?.hashed_token;
        const actionLink = hashedToken
            ? `${env.authCallbackUrl}?token_hash=${encodeURIComponent(hashedToken)}&type=recovery&next=/reset-password`
            : (linkData?.properties?.action_link || null);

        return {
            email: profile.email,
            full_name: profile.full_name,
            action_link: actionLink,
        };
    }

    async updateStatus(userId, { status, reason = null }, adminId) {
        if (userId === adminId && status !== 'active') {
            throw new ConflictError('Anda tidak dapat menonaktifkan atau memblokir akun Anda sendiri.');
        }

        const { data: existing, error: fetchErr } = await supabaseAdmin
            .from('profiles')
            .select('id, email, full_name, status')
            .eq('id', userId)
            .maybeSingle();
        if (fetchErr) throw fetchErr;
        if (!existing) throw new NotFoundError('Pengguna');

        const cleanReason = status === 'active' ? null : (typeof reason === 'string' && reason.trim() ? reason.trim() : null);

        const { data: updated, error: updateErr } = await supabaseAdmin
            .from('profiles')
            .update({
                status,
                status_reason: cleanReason,
                updated_at: new Date().toISOString(),
            })
            .eq('id', userId)
            .select('*, divisi:divisi_id(id, nama)')
            .single();
        if (updateErr) throw updateErr;

        // Blokir sesi login langsung di Supabase Auth saat status 'banned'; buka kembali saat 'active'/'inactive'.
        const { error: authErr } = await supabaseAdmin.auth.admin.updateUserById(userId, {
            ban_duration: status === 'banned' ? '876000h' : 'none',
        });
        if (authErr) {
            logger.warn({ userId, status, msg: authErr.message }, 'Gagal sinkronkan ban_duration Auth');
        }

        invalidateUserCache(userId);
        await auditAdmin.action(
            adminId,
            'user.update_status',
            { targetUserId: userId, email: existing.email, oldStatus: existing.status, newStatus: status, reason: cleanReason },
            status === 'banned' ? 'critical' : 'warning'
        );

        return updated;
    }
}
