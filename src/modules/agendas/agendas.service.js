import { supabaseAdmin } from '../../config/supabase.js';
import { logger } from '../../shared/logger.js';
import { AppError, NotFoundError } from '../../shared/errors.js';

const AGENDA_SELECT = '*, divisi:divisi_id(id, nama), creator:created_by(id, full_name, avatar_url)';

export class AgendasService {
    async list({ from, to, divisiId, divisiIds, isAdmin }) {
        let query = supabaseAdmin
            .from('agendas')
            .select(AGENDA_SELECT, { count: 'exact' });

        const fromMs = from ? Date.parse(String(from)) : NaN;
        const toMs = to ? Date.parse(String(to)) : NaN;
        const fromIso = !Number.isNaN(fromMs) ? new Date(fromMs).toISOString() : null;
        const toIso = !Number.isNaN(toMs) ? new Date(toMs).toISOString() : null;

        // Mendukung agenda multi-hari (mis. Harlah 3 hari 3 malam): tampilkan jika mulai atau masih berlangsung pada rentang tanggal.
        if (fromIso && toIso) {
            query = query
                .lte('mulai_at', toIso)
                .or(`mulai_at.gte.${fromIso},selesai_at.gte.${fromIso}`);
        } else if (fromIso) {
            query = query.or(`mulai_at.gte.${fromIso},selesai_at.gte.${fromIso}`);
        } else if (toIso) {
            query = query.lte('mulai_at', toIso);
        }

        if (!isAdmin) {
            const scopedIds = Array.isArray(divisiIds) && divisiIds.length > 0
                ? divisiIds
                : (divisiId ? [divisiId] : []);
            if (scopedIds.length === 1) {
                query = query.or(`divisi_id.is.null,divisi_id.eq.${scopedIds[0]}`);
            } else if (scopedIds.length > 1) {
                query = query.or(`divisi_id.is.null,divisi_id.in.(${scopedIds.join(',')})`);
            } else {
                query = query.is('divisi_id', null);
            }
        }

        const { data, count, error } = await query.order('mulai_at', { ascending: true }).limit(200);
        if (error) throw error;
        return { data: data || [], total: count || 0 };
    }

    async getById(id) {
        const { data, error } = await supabaseAdmin
            .from('agendas')
            .select(AGENDA_SELECT)
            .eq('id', id)
            .maybeSingle();

        if (error) throw error;
        if (!data) throw new NotFoundError('Agenda tidak ditemukan.');
        return data;
    }

    async create(payload, creator, { notifyMembers = false } = {}) {
        if (payload.selesai_at && new Date(payload.selesai_at) < new Date(payload.mulai_at)) {
            throw new AppError('Waktu selesai tidak boleh lebih awal dari waktu mulai.', 400);
        }

        const { data, error } = await supabaseAdmin
            .from('agendas')
            .insert({
                judul: payload.judul.trim(),
                kategori: payload.kategori || 'kegiatan',
                deskripsi: payload.deskripsi?.trim() || null,
                lokasi: payload.lokasi?.trim() || null,
                mulai_at: new Date(payload.mulai_at).toISOString(),
                selesai_at: payload.selesai_at ? new Date(payload.selesai_at).toISOString() : null,
                divisi_id: payload.divisi_id || null,
                created_by: creator.id,
            })
            .select(AGENDA_SELECT)
            .single();

        if (error) throw error;

        if (notifyMembers) {
            await this._notifyTargetMembers(data, creator.id);
        }

        return data;
    }

    async update(id, payload) {
        const existing = await this.getById(id);
        const nextMulai = payload.mulai_at !== undefined ? new Date(payload.mulai_at).toISOString() : existing.mulai_at;
        const nextSelesai = payload.selesai_at !== undefined
            ? (payload.selesai_at ? new Date(payload.selesai_at).toISOString() : null)
            : existing.selesai_at;

        if (nextSelesai && new Date(nextSelesai) < new Date(nextMulai)) {
            throw new AppError('Waktu selesai tidak boleh lebih awal dari waktu mulai.', 400);
        }

        const updates = {
            updated_at: new Date().toISOString(),
            mulai_at: nextMulai,
            selesai_at: nextSelesai,
        };
        if (payload.judul !== undefined) updates.judul = payload.judul.trim();
        if (payload.kategori !== undefined) updates.kategori = payload.kategori;
        if (payload.deskripsi !== undefined) updates.deskripsi = payload.deskripsi?.trim() || null;
        if (payload.lokasi !== undefined) updates.lokasi = payload.lokasi?.trim() || null;
        if (payload.divisi_id !== undefined) updates.divisi_id = payload.divisi_id || null;

        const { data, error } = await supabaseAdmin
            .from('agendas')
            .update(updates)
            .eq('id', id)
            .select(AGENDA_SELECT)
            .single();

        if (error) throw error;
        return data;
    }

    async remove(id) {
        const { error } = await supabaseAdmin
            .from('agendas')
            .delete()
            .eq('id', id);

        if (error) throw error;
        return true;
    }

    async _notifyTargetMembers(agenda, creatorId) {
        try {
            let recipientsQuery = supabaseAdmin
                .from('profiles')
                .select('id')
                .eq('status', 'active')
                .neq('id', creatorId);

            if (agenda.divisi_id) {
                recipientsQuery = recipientsQuery.eq('divisi_id', agenda.divisi_id);
            }

            const { data: recipients, error: recErr } = await recipientsQuery;
            if (recErr || !recipients || recipients.length === 0) return;

            const tanggal = new Intl.DateTimeFormat('id-ID', {
                day: '2-digit',
                month: 'short',
                hour: '2-digit',
                minute: '2-digit',
                timeZone: 'Asia/Jakarta',
            }).format(new Date(agenda.mulai_at));

            const nowIso = new Date().toISOString();
            const rows = recipients.map((r) => ({
                user_id: r.id,
                title: `Agenda Baru: ${agenda.judul}`,
                message: `${tanggal} WIB${agenda.lokasi ? ` di ${agenda.lokasi}` : ''}. Lihat detail di Kalender Agenda.`,
                type: 'info',
                link: '/dashboard/kalender',
                is_read: false,
                created_at: nowIso,
            }));

            await supabaseAdmin.from('notifications').insert(rows);
        } catch (err) {
            logger.error({ err, agendaId: agenda.id }, 'Failed to broadcast agenda notifications');
        }
    }
}
