import { supabaseAdmin } from '../../config/supabase.js';
import { NotFoundError } from '../../shared/errors.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class PortfolioService {
    async getPublicPortfolio(identifier) {
        const key = String(identifier || '').trim();
        if (!key) throw new NotFoundError('Portofolio');

        const profileSelect = 'id, full_name, nomor_induk, avatar_url, bio, total_poin, status, divisi:divisi_id(id, nama)';
        let profile = null;

        // Portofolio publik tetap tersimpan untuk alumni (inactive), tetapi disembunyikan untuk akun banned/pending/rejected.
        const byNis = await supabaseAdmin
            .from('profiles')
            .select(profileSelect)
            .eq('nomor_induk', key)
            .in('status', ['active', 'inactive'])
            .maybeSingle();
        if (byNis.error) throw byNis.error;
        profile = byNis.data;

        if (!profile && UUID_REGEX.test(key)) {
            const byId = await supabaseAdmin
                .from('profiles')
                .select(profileSelect)
                .eq('id', key)
                .in('status', ['active', 'inactive'])
                .maybeSingle();
            if (byId.error) throw byId.error;
            profile = byId.data;
        }

        if (!profile) throw new NotFoundError('Portofolio santri');

        const { data: items, error: itemsErr } = await supabaseAdmin
            .from('tasks')
            .select('id, judul, deskripsi, poin, awarded_points, grade, evidence_url, evidence_file_id, evidence_mime_type, evidence_note, evidence_type, completed_at, updated_at, divisi:divisi_id(id, nama)')
            .eq('assigned_to', profile.id)
            .eq('status', 'done')
            .eq('show_in_portfolio', true)
            .order('completed_at', { ascending: false, nullsFirst: false })
            .limit(100);
        if (itemsErr) throw itemsErr;

        return {
            profile: {
                id: profile.id,
                full_name: profile.full_name,
                nomor_induk: profile.nomor_induk,
                avatar_url: profile.avatar_url,
                bio: profile.bio,
                total_poin: profile.total_poin,
                divisi: profile.divisi || null,
            },
            stats: {
                total_poin: profile.total_poin || 0,
                total_karya: (items || []).length,
            },
            items: items || [],
        };
    }
}
