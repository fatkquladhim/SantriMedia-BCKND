import { supabaseAdmin } from '../../config/supabase.js';
import { sanitizePostgrestFilter } from '../../shared/sanitize.js';
import { hasTaskDivisionPermission } from '../tasks/taskAccess.js';

function scoreCandidate(text, q) {
    if (!text) return 0;
    const normalized = String(text).toLowerCase();
    if (normalized === q) return 100;
    if (normalized.startsWith(q)) return 80;
    if (normalized.includes(` ${q}`)) return 60;
    if (normalized.includes(q)) return 40;
    return 0;
}

function rankItems(items, query, getFields) {
    const q = query.trim().toLowerCase();
    return [...items].sort((a, b) => {
        const scoreA = Math.max(...getFields(a).map((f) => scoreCandidate(f, q)));
        const scoreB = Math.max(...getFields(b).map((f) => scoreCandidate(f, q)));
        return scoreB - scoreA;
    });
}

export class SearchService {
    async global(rawQuery, user) {
        const query = (rawQuery || '').trim();
        const safeQuery = sanitizePostgrestFilter(query);
        if (query.length < 2 || safeQuery.length < 2) {
            return {
                users: [],
                tasks: [],
                karya: [],
                agendas: [],
                izin: [],
                divisions: [],
                equipment: [],
            };
        }

        const isAdmin = user.base_role === 'admin';
        const perms = new Set(user.dynamic_permissions || []);
        const isKetua = Boolean(user.divisi_id && hasTaskDivisionPermission(user, user.divisi_id));
        const canSearchUsers = isAdmin || perms.has('sdm') || isKetua;
        const canSeeAllIzin = isAdmin || perms.has('staf_kantor');

        let usersPromise = Promise.resolve({ data: [] });
        if (canSearchUsers) {
            let uq = supabaseAdmin
                .from('profiles')
                .select('id, full_name, email, nomor_induk, avatar_url, divisi:divisi_id(nama)')
                .eq('status', 'active')
                .or(`full_name.ilike.%${safeQuery}%,email.ilike.%${safeQuery}%,nomor_induk.ilike.%${safeQuery}%`)
                .limit(8);
            if (!isAdmin && !perms.has('sdm') && user.divisi_id) {
                uq = uq.eq('divisi_id', user.divisi_id);
            }
            usersPromise = uq;
        }

        let tasksQuery = supabaseAdmin
            .from('tasks')
            .select('id, judul, status, priority, deadline, poin, divisi:divisi_id(nama), assigned_user:assigned_to(full_name)')
            .neq('status', 'done')
            .or(`judul.ilike.%${safeQuery}%,deskripsi.ilike.%${safeQuery}%`)
            .limit(10);

        if (!isAdmin) {
            if (isKetua) {
                tasksQuery = tasksQuery.eq('divisi_id', user.divisi_id);
            } else if (user.divisi_id) {
                tasksQuery = tasksQuery.or(`assigned_to.eq.${user.id},and(assigned_to.is.null,status.eq.todo,divisi_id.eq.${user.divisi_id})`);
            } else {
                tasksQuery = tasksQuery.eq('assigned_to', user.id);
            }
        }

        const karyaQuery = supabaseAdmin
            .from('tasks')
            .select('id, judul, evidence_type, evidence_note, completed_at, divisi:divisi_id(nama), assigned_user:assigned_to(full_name)')
            .eq('status', 'done')
            .not('evidence_url', 'is', null)
            .or(`judul.ilike.%${safeQuery}%,evidence_note.ilike.%${safeQuery}%,evidence_type.ilike.%${safeQuery}%`)
            .order('completed_at', { ascending: false, nullsFirst: false })
            .limit(8);

        let agendasQuery = supabaseAdmin
            .from('agendas')
            .select('id, judul, kategori, mulai_at, lokasi, divisi:divisi_id(nama)')
            .or(`judul.ilike.%${safeQuery}%,lokasi.ilike.%${safeQuery}%,deskripsi.ilike.%${safeQuery}%`)
            .order('mulai_at', { ascending: false })
            .limit(8);
        if (!isAdmin) {
            if (user.divisi_id) {
                agendasQuery = agendasQuery.or(`divisi_id.is.null,divisi_id.eq.${user.divisi_id}`);
            } else {
                agendasQuery = agendasQuery.is('divisi_id', null);
            }
        }

        let izinQuery = supabaseAdmin
            .from('izin_malam')
            .select('id, tujuan, alasan, status, jam_keluar, user:user_id(full_name)')
            .or(`tujuan.ilike.%${safeQuery}%,alasan.ilike.%${safeQuery}%`)
            .order('created_at', { ascending: false })
            .limit(8);
        if (!canSeeAllIzin) {
            izinQuery = izinQuery.eq('user_id', user.id);
        }

        const divisionsPromise = supabaseAdmin
            .from('divisi')
            .select('id, nama')
            .ilike('nama', `%${safeQuery}%`)
            .limit(5);

        const equipmentPromise = supabaseAdmin
            .from('inventaris_alat')
            .select('id, nama, kategori, serial_number, lokasi_penyimpanan, kondisi, jumlah, jumlah_tersedia, is_available')
            .or(`nama.ilike.%${safeQuery}%,kategori.ilike.%${safeQuery}%,serial_number.ilike.%${safeQuery}%,lokasi_penyimpanan.ilike.%${safeQuery}%`)
            .limit(8);

        const [usersRes, tasksRes, karyaRes, agendasRes, izinRes, divisionsRes, equipmentRes] = await Promise.all([
            usersPromise,
            tasksQuery,
            karyaQuery,
            agendasQuery,
            izinQuery,
            divisionsPromise,
            equipmentPromise,
        ]);

        return {
            users: rankItems(usersRes.data || [], query, (u) => [u.full_name, u.nomor_induk, u.email]).slice(0, 6),
            tasks: rankItems(tasksRes.data || [], query, (t) => [t.judul, t.divisi?.nama]).slice(0, 8),
            karya: rankItems(karyaRes.data || [], query, (k) => [k.judul, k.evidence_type, k.evidence_note]).slice(0, 6),
            agendas: rankItems(agendasRes.data || [], query, (a) => [a.judul, a.lokasi, a.kategori]).slice(0, 6),
            izin: rankItems(izinRes.data || [], query, (i) => [i.tujuan, i.alasan, i.user?.full_name]).slice(0, 6),
            divisions: rankItems(divisionsRes.data || [], query, (d) => [d.nama]).slice(0, 5),
            equipment: rankItems(
                equipmentRes.data || [],
                query,
                (e) => [e.nama, e.kategori, e.lokasi_penyimpanan, e.serial_number]
            ).slice(0, 6),
        };
    }
}
