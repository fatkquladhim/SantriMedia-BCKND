import { supabaseAdmin } from '../../config/supabase.js';
import { env } from '../../config/environment.js';
import { logger } from '../../shared/logger.js';
import { invalidateUserCache } from '../../middleware/authGuard.js';
import { sanitizePostgrestFilter } from '../../shared/sanitize.js';
import { ConflictError, NotFoundError } from '../../shared/errors.js';
import { auditAdmin } from '../../shared/audit.js';
import { scoreToGrade } from '../../shared/gradingUtils.js';

function resolveTimeframeRange(timeframe, customFrom, customTo) {
    const now = new Date();
    const tf = String(timeframe || 'all').toLowerCase();
    if (tf === 'week') {
        const from = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        return { timeframe: 'week', from: from.toISOString(), to: now.toISOString() };
    }
    if (tf === 'month') {
        const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0));
        return { timeframe: 'month', from: from.toISOString(), to: now.toISOString() };
    }
    if (tf === 'quarter') {
        const from = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
        return { timeframe: 'quarter', from: from.toISOString(), to: now.toISOString() };
    }
    if (tf === 'year') {
        const from = new Date(Date.UTC(now.getUTCFullYear(), 0, 1, 0, 0, 0));
        return { timeframe: 'year', from: from.toISOString(), to: now.toISOString() };
    }
    if (tf === 'custom' && customFrom) {
        const fromMs = Date.parse(String(customFrom));
        const toMs = customTo ? Date.parse(String(customTo)) : now.getTime();
        if (!Number.isNaN(fromMs)) {
            const endDate = Number.isNaN(toMs) ? now : new Date(toMs);
            // If YYYY-MM-DD date-only string, include full end day.
            if (typeof customTo === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(customTo.trim())) {
                endDate.setUTCHours(23, 59, 59, 999);
            }
            return { timeframe: 'custom', from: new Date(fromMs).toISOString(), to: endDate.toISOString() };
        }
    }
    return { timeframe: 'all', from: null, to: null };
}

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

    async getLeaderboard({ timeframe = 'all', from = null, to = null, divisiId = null, grade = null, search = null, page = 1, limit = 20, requesterId = null }) {
        const range = resolveTimeframeRange(timeframe, from, to);

        // Hanya anggota aktif (base_role='user'): admin tidak menggunakan sistem poin/leaderboard.
        const { data: members, error: memErr } = await supabaseAdmin
            .from('profiles')
            .select('id, full_name, nomor_induk, avatar_url, total_poin, divisi_id, divisi:divisi_id(id, nama)')
            .eq('status', 'active')
            .eq('base_role', 'user')
            .limit(1000);
        if (memErr) throw memErr;

        let taskQuery = supabaseAdmin
            .from('tasks')
            .select('assigned_to, poin, awarded_points, grade, completed_at')
            .eq('status', 'done')
            .not('assigned_to', 'is', null);

        if (range.from) taskQuery = taskQuery.gte('completed_at', range.from);
        if (range.to) taskQuery = taskQuery.lte('completed_at', range.to);

        const { data: doneTasks, error: taskErr } = await taskQuery.limit(10000);
        if (taskErr) throw taskErr;

        const aggByUser = new Map();
        for (const t of doneTasks || []) {
            const uid = t.assigned_to;
            const pts = Number(t.awarded_points ?? t.poin ?? 0);
            const cur = aggByUser.get(uid) || { points: 0, count: 0, scoreSum: 0 };
            cur.points += pts;
            cur.count += 1;
            cur.scoreSum += Math.min(100, Math.max(1, pts));
            aggByUser.set(uid, cur);
        }

        const rankedAll = (members || []).map((m) => {
            const agg = aggByUser.get(m.id) || { points: 0, count: 0, scoreSum: 0 };
            const points = range.timeframe === 'all'
                ? Math.max(Number(m.total_poin || 0), agg.points)
                : agg.points;
            const avgScore = agg.count > 0 ? Math.round(agg.scoreSum / agg.count) : null;
            const computedGrade = avgScore !== null ? scoreToGrade(avgScore) : null;
            return {
                id: m.id,
                full_name: m.full_name || 'Anggota',
                nomor_induk: m.nomor_induk || null,
                avatar_url: m.avatar_url || null,
                divisi_id: m.divisi_id || null,
                divisi_nama: m.divisi?.nama || 'Umum',
                points,
                all_time_points: Number(m.total_poin || 0),
                tasks_completed: agg.count,
                avg_score: avgScore,
                grade: computedGrade,
            };
        });

        rankedAll.sort((a, b) =>
            (b.points - a.points)
            || ((b.avg_score ?? -1) - (a.avg_score ?? -1))
            || (b.tasks_completed - a.tasks_completed)
            || a.full_name.localeCompare(b.full_name, 'id')
        );

        const withGlobalRank = rankedAll.map((item, idx) => ({ ...item, rank: idx + 1 }));
        const top3 = withGlobalRank.slice(0, 3);
        const myEntry = requesterId ? withGlobalRank.find((x) => x.id === requesterId) || null : null;
        const pointsToNext = myEntry && myEntry.rank > 1
            ? Math.max(0, withGlobalRank[myEntry.rank - 2].points - myEntry.points)
            : 0;

        let filtered = withGlobalRank;
        if (divisiId) {
            filtered = filtered.filter((x) => x.divisi_id === divisiId);
        }
        if (grade) {
            const g = String(grade).toUpperCase();
            filtered = filtered.filter((x) => x.grade === g);
        }
        if (search && String(search).trim()) {
            const q = String(search).trim().toLowerCase();
            filtered = filtered.filter((x) =>
                x.full_name.toLowerCase().includes(q)
                || (x.nomor_induk && x.nomor_induk.toLowerCase().includes(q))
                || x.divisi_nama.toLowerCase().includes(q)
            );
        }

        const total = filtered.length;
        const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
        const safePage = Math.max(Number(page) || 1, 1);
        const offset = (safePage - 1) * safeLimit;
        const items = filtered.slice(offset, offset + safeLimit);

        return {
            items,
            top3,
            my_rank: myEntry ? { ...myEntry, points_to_next: pointsToNext } : null,
            timeframe: range.timeframe,
            range: { from: range.from, to: range.to },
            pagination: {
                page: safePage,
                limit: safeLimit,
                total,
                totalPages: Math.max(1, Math.ceil(total / safeLimit)),
            },
        };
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
