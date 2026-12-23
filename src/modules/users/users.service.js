import { supabaseAdmin } from '../../config/supabase.js';
import { logger } from '../../shared/logger.js';
import { invalidateUserCache } from '../../middleware/authGuard.js';
import { sanitizePostgrestFilter } from '../../shared/sanitize.js';

export class UsersService {
    async list({ limit, offset, search, role, divisiId, status = 'active' }) {
        let query = supabaseAdmin
            .from('profiles')
            .select('*, divisi:divisi_id(id, nama), dynamic_permissions:user_permissions!user_permissions_user_id_fkey(permission)', { count: 'exact' });

        if (status && status !== 'all') {
            query = query.eq('status', status);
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
}
