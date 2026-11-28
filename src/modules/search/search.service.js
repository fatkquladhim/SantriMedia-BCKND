import { supabaseAdmin } from '../../config/supabase.js';

export class SearchService {
    async global(query, user) {
        if (!query || query.length < 2) return { users: [], tasks: [], divisions: [], equipment: [] };

        const usersQuery = user.base_role === 'admin'
            ? supabaseAdmin.from('profiles').select('id, full_name, email, avatar_url')
                .or(`full_name.ilike.%${query}%,email.ilike.%${query}%`).limit(5)
            : Promise.resolve({ data: [] });
        let tasksQuery = supabaseAdmin.from('tasks')
            .select('id, judul, status, divisi_id').ilike('judul', `%${query}%`).limit(10);
        if (user.base_role !== 'admin') {
            tasksQuery = user.divisi_id
                ? tasksQuery.eq('divisi_id', user.divisi_id)
                : tasksQuery.eq('assigned_to', user.id);
        }
        const [users, tasks, divisions, equipment] = await Promise.all([
            usersQuery,
            tasksQuery,
            supabaseAdmin.from('divisi').select('id, nama').ilike('nama', `%${query}%`).limit(5),
            supabaseAdmin.from('inventaris_alat').select('id, nama, kategori, serial_number, is_available')
                .or(`nama.ilike.%${query}%,serial_number.ilike.%${query}%`).limit(5),
        ]);
        for (const result of [users, tasks, divisions, equipment]) {
            if (result.error) throw result.error;
        }
        const results = {
            users: users.data || [], tasks: tasks.data || [],
            divisions: divisions.data || [], equipment: equipment.data || [],
        };

        return results;
    }
}
