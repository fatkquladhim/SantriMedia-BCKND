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
        const scoreA = Math.max(...getFields(a).map(f => scoreCandidate(f, q)));
        const scoreB = Math.max(...getFields(b).map(f => scoreCandidate(f, q)));
        return scoreB - scoreA;
    });
}

export class SearchService {
    async global(rawQuery, user) {
        const query = (rawQuery || '').trim();
        const safeQuery = sanitizePostgrestFilter(query);
        if (query.length < 2 || safeQuery.length < 2) {
            return { users: [], tasks: [], divisions: [], equipment: [] };
        }

        const usersPromise = user.base_role === 'admin'
            ? supabaseAdmin
                .from('profiles')
                .select('id, full_name, email, avatar_url')
                .eq('status', 'active')
                .or(`full_name.ilike.%${safeQuery}%,email.ilike.%${safeQuery}%`)
                .limit(6)
            : Promise.resolve({ data: [] });

        let tasksQuery = supabaseAdmin
            .from('tasks')
            .select('id, judul, status, divisi_id')
            .or(`judul.ilike.%${safeQuery}%,deskripsi.ilike.%${safeQuery}%`)
            .limit(8);

        if (user.base_role !== 'admin') {
            const isKetua = user.divisi_id && hasTaskDivisionPermission(user, user.divisi_id);
            if (isKetua) {
                tasksQuery = tasksQuery.eq('divisi_id', user.divisi_id);
            } else if (user.divisi_id) {
                tasksQuery = tasksQuery.or(`assigned_to.eq.${user.id},and(assigned_to.is.null,status.eq.todo,divisi_id.eq.${user.divisi_id})`);
            } else {
                tasksQuery = tasksQuery.eq('assigned_to', user.id);
            }
        }

        const divisionsPromise = supabaseAdmin
            .from('divisi')
            .select('id, nama')
            .ilike('nama', `%${safeQuery}%`)
            .limit(5);

        const equipmentPromise = supabaseAdmin
            .from('inventaris_alat')
            .select('id, nama, kategori, serial_number, lokasi_penyimpanan, is_available')
            .or(`nama.ilike.%${safeQuery}%,kategori.ilike.%${safeQuery}%,serial_number.ilike.%${safeQuery}%,lokasi_penyimpanan.ilike.%${safeQuery}%`)
            .limit(8);

        const [usersRes, tasksRes, divisionsRes, equipmentRes] = await Promise.all([
            usersPromise,
            tasksQuery,
            divisionsPromise,
            equipmentPromise,
        ]);

        return {
            users: rankItems(usersRes.data || [], query, u => [u.full_name, u.email]).slice(0, 5),
            tasks: rankItems(tasksRes.data || [], query, t => [t.judul]).slice(0, 6),
            divisions: rankItems(divisionsRes.data || [], query, d => [d.nama]).slice(0, 5),
            equipment: rankItems(
                equipmentRes.data || [],
                query,
                e => [e.nama, e.kategori, e.lokasi_penyimpanan, e.serial_number]
            ).slice(0, 6),
        };
    }
}
