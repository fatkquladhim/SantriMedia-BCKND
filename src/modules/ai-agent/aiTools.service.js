/**
 * AI Agent Role-Scoped Tool Registry & Action Executor
 * - Read tools: dijalankan otomatis oleh server agar AI selalu punya ID/data akurat.
 * - Write tools: SELALU melalui verifikasi RBAC di server + konfirmasi 1-klik user
 *   (`ai_pending_actions`) sebelum memanggil service domain asli.
 */
import { supabaseAdmin } from '../../config/supabase.js';
import { TasksService } from '../tasks/tasks.service.js';
import { AgendasService } from '../agendas/agendas.service.js';
import { IzinService } from '../izin/izin.service.js';
import { InventarisService } from '../inventaris/inventaris.service.js';
import { AppError, ConflictError, ForbiddenError, NotFoundError } from '../../shared/errors.js';

export function resolveKetuaDivisiIds(user) {
    if (!user) return [];
    const fromPerms = (user.permissions || [])
        .filter((p) => p.permission === 'ketua_divisi' && p.target_id)
        .map((p) => p.target_id);
    if (fromPerms.length > 0) return [...new Set(fromPerms)];
    return user.divisi_id ? [user.divisi_id] : [];
}
import { auditAI } from '../../shared/audit.js';
import { sanitizePostgrestFilter } from '../../shared/sanitize.js';
import { logger } from '../../shared/logger.js';

const tasksService = new TasksService();
const agendasService = new AgendasService();
const izinService = new IzinService();
const inventarisService = new InventarisService();

const PENDING_ACTION_TTL_MS = 15 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function hasRole(user, required) {
    if (!user) return false;
    if (required === 'any') return true;
    if (user.base_role === 'admin') return true;
    const perms = new Set(user.dynamic_permissions || []);
    return perms.has(required);
}

function assertUuid(val, fieldName) {
    const str = String(val || '').trim();
    if (!UUID_RE.test(str)) {
        throw new AppError(`Parameter ${fieldName} harus berupa UUID yang valid. Gunakan tool baca terlebih dahulu untuk mencari ID.`, 400);
    }
    return str;
}

function assertIsoDate(val, fieldName) {
    const ms = Date.parse(String(val || ''));
    if (Number.isNaN(ms)) {
        throw new AppError(`Format tanggal/waktu ${fieldName} tidak valid. Gunakan format ISO 8601 (contoh: 2026-12-28T19:00:00+07:00).`, 400);
    }
    return new Date(ms).toISOString();
}

const TOOL_CATALOG = [
    // ===================== READ TOOLS (AUTO-EXECUTE) =====================
    {
        name: 'list_my_tasks',
        kind: 'read',
        permission: 'any',
        description: 'Melihat daftar tugas milik pengguna saat ini beserta ID UUID, judul, status, priority, deadline, dan poin.',
        parameters: {
            type: 'object',
            properties: {
                status: { type: 'string', description: 'Filter opsional: todo, in_progress, review, done' },
            },
        },
        async execute(user, args) {
            let q = supabaseAdmin
                .from('tasks')
                .select('id, judul, status, priority, deadline, poin, divisi:divisi_id(nama)')
                .eq('assigned_to', user.id)
                .order('deadline', { ascending: true, nullsFirst: false })
                .limit(20);
            if (args?.status) q = q.eq('status', String(args.status));
            const { data, error } = await q;
            if (error) throw error;
            return { tasks: data || [] };
        },
    },
    {
        name: 'list_agendas',
        kind: 'read',
        permission: 'any',
        description: 'Melihat daftar agenda kalender terdekat beserta ID UUID, judul, kategori, mulai_at, dan lokasi.',
        parameters: {
            type: 'object',
            properties: {
                days_ahead: { type: 'integer', description: 'Rentang hari ke depan (default 30, maks 90)' },
            },
        },
        async execute(user, args) {
            const days = Math.min(Math.max(Number(args?.days_ahead) || 30, 1), 90);
            const from = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
            const to = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
            const res = await agendasService.list({
                from,
                to,
                divisiId: user.divisi_id,
                isAdmin: user.base_role === 'admin',
            });
            return {
                agendas: (res.data || []).slice(0, 25).map((a) => ({
                    id: a.id,
                    judul: a.judul,
                    kategori: a.kategori,
                    mulai_at: a.mulai_at,
                    selesai_at: a.selesai_at,
                    lokasi: a.lokasi,
                    divisi: a.divisi?.nama || 'Semua Divisi',
                })),
            };
        },
    },
    {
        name: 'search_inventaris',
        kind: 'read',
        permission: 'any',
        description: 'Mencari daftar alat inventaris multimedia beserta ID UUID, nama, kategori, kondisi, dan stok tersedia.',
        parameters: {
            type: 'object',
            properties: {
                query: { type: 'string', description: 'Kata kunci nama alat (opsional)' },
            },
        },
        async execute(_user, args) {
            let q = supabaseAdmin
                .from('inventaris_alat')
                .select('id, nama, kategori, kondisi, jumlah, jumlah_tersedia, is_enabled')
                .eq('is_enabled', true)
                .order('nama', { ascending: true })
                .limit(25);
            const clean = sanitizePostgrestFilter(args?.query || '');
            if (clean) q = q.ilike('nama', `%${clean}%`);
            const { data, error } = await q;
            if (error) throw error;
            return { alat: data || [] };
        },
    },
    {
        name: 'search_team_members',
        kind: 'read',
        permission: 'ketua_divisi',
        description: 'Mencari daftar anggota aktif di divisi (atau seluruh divisi untuk Admin) beserta ID UUID untuk delegasi tugas.',
        parameters: {
            type: 'object',
            properties: {
                query: { type: 'string', description: 'Nama anggota yang dicari (opsional)' },
            },
        },
        async execute(user, args) {
            let q = supabaseAdmin
                .from('profiles')
                .select('id, full_name, nomor_induk, divisi_id, divisi:divisi_id(nama)')
                .eq('status', 'active')
                .eq('base_role', 'user')
                .order('full_name', { ascending: true })
                .limit(30);
            if (user.base_role !== 'admin') {
                const divIds = resolveKetuaDivisiIds(user);
                if (divIds.length === 0) return { members: [] };
                q = q.in('divisi_id', divIds);
            }
            const clean = sanitizePostgrestFilter(args?.query || '');
            if (clean) q = q.ilike('full_name', `%${clean}%`);
            const { data, error } = await q;
            if (error) throw error;
            return { members: data || [] };
        },
    },
    {
        name: 'list_divisi_tasks',
        kind: 'read',
        permission: 'ketua_divisi',
        description: 'Melihat daftar tugas tim di divisi (beserta ID UUID, penerima, status, deadline) untuk review/ACC/revisi.',
        parameters: {
            type: 'object',
            properties: {
                status: { type: 'string', description: 'Filter opsional: todo, in_progress, review, done' },
            },
        },
        async execute(user, args) {
            let q = supabaseAdmin
                .from('tasks')
                .select('id, judul, status, priority, deadline, poin, divisi_id, assigned_user:assigned_to(id, full_name)')
                .order('updated_at', { ascending: false })
                .limit(25);
            if (user.base_role !== 'admin') {
                const divIds = resolveKetuaDivisiIds(user);
                if (divIds.length === 0) return { tasks: [] };
                q = q.in('divisi_id', divIds);
            }
            if (args?.status) q = q.eq('status', String(args.status));
            else q = q.in('status', ['todo', 'in_progress', 'review']);
            const { data, error } = await q;
            if (error) throw error;
            return { tasks: data || [] };
        },
    },
    {
        name: 'list_pending_izin',
        kind: 'read',
        permission: 'staf_kantor',
        description: 'Melihat daftar pengajuan izin malam berstatus menunggu (pending) beserta ID UUID dan nama santri.',
        parameters: { type: 'object', properties: {} },
        async execute() {
            const { data, error } = await supabaseAdmin
                .from('izin_malam')
                .select('id, alasan, tujuan, jam_keluar, estimasi_kembali, status, user:user_id(id, full_name)')
                .eq('status', 'pending')
                .order('created_at', { ascending: false })
                .limit(20);
            if (error) throw error;
            return { izin_pending: data || [] };
        },
    },
    {
        name: 'list_pending_peminjaman',
        kind: 'read',
        permission: 'staf_alat',
        description: 'Melihat daftar peminjaman alat berstatus pending, approved, atau terlambat beserta ID UUID.',
        parameters: { type: 'object', properties: {} },
        async execute() {
            const { data, error } = await supabaseAdmin
                .from('peminjaman_alat')
                .select('id, status, estimasi_kembali, catatan, alat:alat_id(id, nama), user:user_id(id, full_name)')
                .in('status', ['pending', 'approved', 'terlambat'])
                .order('created_at', { ascending: false })
                .limit(25);
            if (error) throw error;
            return { peminjaman: data || [] };
        },
    },
    {
        name: 'list_sosmed_queue',
        kind: 'read',
        permission: 'staf_sosmed',
        description: 'Melihat antrean karya selesai (ACC) yang siap dijadwalkan atau dipublikasikan ke media sosial beserta ID UUID.',
        parameters: { type: 'object', properties: {} },
        async execute() {
            const { data, error } = await supabaseAdmin
                .from('tasks')
                .select('id, judul, evidence_type, social_media_status, social_media_platform, social_media_scheduled_at, assigned_user:assigned_to(full_name)')
                .eq('status', 'done')
                .in('social_media_status', ['belum_tayang', 'terjadwal'])
                .order('completed_at', { ascending: false })
                .limit(20);
            if (error) throw error;
            return { antrean: data || [] };
        },
    },

    // ===================== WRITE TOOLS (REQUIRE 1-CLICK CONFIRMATION) =====================
    {
        name: 'update_my_task_status',
        kind: 'write',
        permission: 'any',
        description: 'Mengubah status tugas milik pengguna sendiri menjadi in_progress atau review (opsional menyertakan link Google Drive hasil karya).',
        parameters: {
            type: 'object',
            required: ['task_id', 'status'],
            properties: {
                task_id: { type: 'string', description: 'UUID tugas milik sendiri' },
                status: { type: 'string', enum: ['in_progress', 'review'], description: 'Status baru: in_progress atau review' },
                evidence_url: { type: 'string', description: 'URL hasil karya (opsional, disarankan saat status=review)' },
                evidence_note: { type: 'string', description: 'Catatan penyetoran hasil (opsional)' },
            },
        },
        summarize(args) {
            return `Ubah status tugas Anda ke "${args.status}"${args.evidence_url ? ' dengan melampirkan link hasil karya' : ''}.`;
        },
        async execute(user, args) {
            const taskId = assertUuid(args.task_id, 'task_id');
            const status = String(args.status || '');
            if (!['in_progress', 'review'].includes(status)) {
                throw new AppError('Anggota hanya dapat mengubah status tugas ke in_progress atau review.', 400);
            }
            const task = await tasksService.getById(taskId);
            if (task.assigned_to !== user.id) {
                throw new ForbiddenError('Anda hanya boleh mengubah status tugas milik sendiri.');
            }
            if (task.status === 'done' || task.status === 'cancelled') {
                throw new ConflictError(`Tugas "${task.judul}" sudah berstatus "${task.status}" dan tidak dapat diubah lagi.`);
            }
            if (status === 'in_progress' && task.status !== 'todo') {
                throw new ConflictError(`Tugas "${task.judul}" hanya dapat dimulai dari status "todo" (saat ini: "${task.status}").`);
            }
            if (status === 'review' && task.status !== 'in_progress') {
                throw new ConflictError(`Tugas "${task.judul}" harus berstatus "in_progress" sebelum dikirim untuk review (saat ini: "${task.status}").`);
            }
            if (task.scheduled_at && new Date(task.scheduled_at).getTime() > Date.now()) {
                throw new ConflictError('Tugas ini dijadwalkan di masa mendatang dan belum dapat dikerjakan.');
            }
            if (status === 'review' && args.evidence_url) {
                const rawUrl = String(args.evidence_url).trim();
                let parsedUrl;
                try { parsedUrl = new URL(rawUrl); } catch { parsedUrl = null; }
                if (!parsedUrl || parsedUrl.protocol !== 'https:') {
                    throw new AppError('URL hasil karya harus menggunakan HTTPS yang valid.', 400);
                }
                const updated = await tasksService.submitEvidence(taskId, user.id, {
                    evidenceUrl: rawUrl,
                    evidenceNote: args.evidence_note ? String(args.evidence_note).trim() : null,
                    currentTask: task,
                });
                return { message: `Tugas "${task.judul}" berhasil dikirim untuk review.`, task_id: updated.id, status: updated.status };
            }
            const updated = await tasksService.updateStatus(taskId, status, user.id);
            return { message: `Status tugas "${task.judul}" diperbarui ke ${updated.status}.`, task_id: updated.id, status: updated.status };
        },
    },
    {
        name: 'create_izin_malam',
        kind: 'write',
        permission: 'any',
        description: 'Mengajukan permohonan izin malam baru untuk pengguna yang sedang login.',
        parameters: {
            type: 'object',
            required: ['alasan', 'tujuan', 'jam_keluar', 'estimasi_kembali'],
            properties: {
                alasan: { type: 'string', description: 'Alasan lembur/izin malam' },
                tujuan: { type: 'string', description: 'Lokasi/tujuan kegiatan' },
                jam_keluar: { type: 'string', description: 'Waktu mulai keluar dalam format ISO 8601 (contoh 2026-12-27T21:00:00+07:00)' },
                estimasi_kembali: { type: 'string', description: 'Estimasi waktu kembali dalam format ISO 8601' },
            },
        },
        summarize(args) {
            return `Ajukan izin malam ke "${args.tujuan}" (${args.alasan}) mulai ${args.jam_keluar} s/d ${args.estimasi_kembali}.`;
        },
        async execute(user, args) {
            const jamKeluar = assertIsoDate(args.jam_keluar, 'jam_keluar');
            const estKembali = assertIsoDate(args.estimasi_kembali, 'estimasi_kembali');
            if (new Date(estKembali) <= new Date(jamKeluar)) {
                throw new AppError('Estimasi kembali harus lebih akhir dari jam keluar.', 400);
            }
            const created = await izinService.create({
                user_id: user.id,
                alasan: String(args.alasan || '').trim().slice(0, 500),
                tujuan: String(args.tujuan || '').trim().slice(0, 200),
                jam_keluar: jamKeluar,
                estimasi_kembali: estKembali,
            });
            return { message: `Pengajuan izin malam berhasil dibuat (menunggu persetujuan Staf Kantor).`, izin_id: created.id };
        },
    },
    {
        name: 'request_peminjaman_alat',
        kind: 'write',
        permission: 'any',
        description: 'Mengajukan peminjaman alat inventaris multimedia untuk pengguna yang sedang login.',
        parameters: {
            type: 'object',
            required: ['alat_id', 'estimasi_kembali'],
            properties: {
                alat_id: { type: 'string', description: 'UUID alat dari hasil search_inventaris' },
                estimasi_kembali: { type: 'string', description: 'Estimasi tanggal & jam kembali dalam ISO 8601' },
                catatan: { type: 'string', description: 'Keperluan peminjaman (opsional)' },
            },
        },
        summarize(args) {
            return `Ajukan peminjaman alat (ID ${String(args.alat_id || '').slice(0, 8)}...) dengan estimasi kembali ${args.estimasi_kembali}${args.catatan ? `, catatan: ${args.catatan}` : ''}.`;
        },
        async execute(user, args) {
            const alatId = assertUuid(args.alat_id, 'alat_id');
            const estKembali = assertIsoDate(args.estimasi_kembali, 'estimasi_kembali');
            const created = await inventarisService.requestBorrow({
                alat_id: alatId,
                user_id: user.id,
                estimasi_kembali: estKembali,
                catatan: String(args.catatan || '').trim().slice(0, 400) || null,
            });
            return { message: `Permohonan pinjam "${created.alat?.nama || 'alat'}" berhasil diajukan.`, peminjaman_id: created.id };
        },
    },
    {
        name: 'update_my_profile',
        kind: 'write',
        permission: 'any',
        description: 'Memperbarui bio, nomor HP, atau alamat pada profil pengguna sendiri.',
        parameters: {
            type: 'object',
            properties: {
                bio: { type: 'string', description: 'Bio singkat baru (opsional)' },
                no_hp: { type: 'string', description: 'Nomor HP baru (opsional)' },
                alamat: { type: 'string', description: 'Alamat baru (opsional)' },
            },
        },
        summarize(args) {
            const fields = Object.keys(args || {}).filter((k) => ['bio', 'no_hp', 'alamat'].includes(k) && args[k] !== undefined);
            return `Perbarui profil Anda (${fields.join(', ') || 'data profil'}).`;
        },
        async execute(user, args) {
            const updates = { updated_at: new Date().toISOString() };
            if (args.bio !== undefined) updates.bio = String(args.bio).trim().slice(0, 300);
            if (args.no_hp !== undefined) updates.no_hp = String(args.no_hp).trim().slice(0, 30);
            if (args.alamat !== undefined) updates.alamat = String(args.alamat).trim().slice(0, 300);
            if (Object.keys(updates).length <= 1) {
                throw new AppError('Tidak ada kolom profil yang diubah.', 400);
            }
            const { error } = await supabaseAdmin.from('profiles').update(updates).eq('id', user.id);
            if (error) throw error;
            return { message: 'Profil Anda berhasil diperbarui.' };
        },
    },
    {
        name: 'create_task',
        kind: 'write',
        permission: 'ketua_divisi',
        description: 'Membuat dan mendelegasikan tugas baru ke anggota divisi.',
        parameters: {
            type: 'object',
            required: ['judul', 'assigned_to'],
            properties: {
                judul: { type: 'string', description: 'Judul tugas' },
                deskripsi: { type: 'string', description: 'Detail brief tugas' },
                assigned_to: { type: 'string', description: 'UUID anggota penerima tugas' },
                deadline: { type: 'string', description: 'Deadline ISO 8601 (opsional)' },
                priority: { type: 'string', enum: ['low', 'medium', 'high'], description: 'Prioritas tugas' },
                poin: { type: 'integer', description: 'Poin tugas (10, 25, 50, atau 100)' },
            },
        },
        summarize(args) {
            return `Buat tugas baru "${args.judul}" (poin ${args.poin || 25}${args.deadline ? `, deadline ${args.deadline}` : ''}).`;
        },
        async execute(user, args) {
            const assigneeId = assertUuid(args.assigned_to, 'assigned_to');
            const assignee = await tasksService.getAssignee(assigneeId);
            const allowedDivIds = user.base_role === 'admin' ? null : resolveKetuaDivisiIds(user);
            const targetDivisiId = assignee.divisi_id || (allowedDivIds ? allowedDivIds[0] : user.divisi_id);
            if (allowedDivIds && (!targetDivisiId || !allowedDivIds.includes(targetDivisiId))) {
                throw new ForbiddenError('Anda hanya dapat mendelegasikan tugas ke anggota di divisi Anda.');
            }
            const poinVal = Math.min(Math.max(Number(args.poin) || 25, 5), 200);
            const priority = ['low', 'medium', 'high'].includes(args.priority) ? args.priority : 'medium';
            const created = await tasksService.create({
                judul: String(args.judul || '').trim().slice(0, 200),
                deskripsi: String(args.deskripsi || '').trim().slice(0, 2000) || null,
                assigned_to: assigneeId,
                divisi_id: targetDivisiId || null,
                created_by: user.id,
                deadline: args.deadline ? assertIsoDate(args.deadline, 'deadline') : null,
                priority,
                poin: poinVal,
                status: 'todo',
            });
            return { message: `Tugas "${created.judul}" berhasil dibuat dan notifikasi dikirim ke penerima.`, task_id: created.id };
        },
    },
    {
        name: 'review_task',
        kind: 'write',
        permission: 'ketua_divisi',
        description: 'Menyetujui (ACC -> done + kredit poin) atau meminta revisi (in_progress + catatan) untuk tugas yang berstatus review.',
        parameters: {
            type: 'object',
            required: ['task_id', 'decision'],
            properties: {
                task_id: { type: 'string', description: 'UUID tugas yang sedang review' },
                decision: { type: 'string', enum: ['approve', 'revise'], description: 'approve untuk ACC, revise untuk minta revisi' },
                revision_note: { type: 'string', description: 'Catatan revisi jika decision=revise' },
            },
        },
        summarize(args) {
            return args.decision === 'approve'
                ? `ACC (Setujui & kredit poin) tugas ID ${String(args.task_id || '').slice(0, 8)}...`
                : `Minta revisi tugas ID ${String(args.task_id || '').slice(0, 8)}... dengan catatan: "${args.revision_note || '-'}"`;
        },
        async execute(user, args) {
            const taskId = assertUuid(args.task_id, 'task_id');
            const task = await tasksService.getById(taskId);
            if (user.base_role !== 'admin') {
                if (task.assigned_to === user.id) {
                    throw new ForbiddenError('Anda tidak dapat menyetujui atau merevisi tugas milik sendiri; tunggu verifikasi Admin.');
                }
                const allowedDivIds = resolveKetuaDivisiIds(user);
                if (!task.divisi_id || !allowedDivIds.includes(task.divisi_id)) {
                    throw new ForbiddenError('Anda hanya dapat mereview tugas di divisi Anda.');
                }
            }
            if (task.status !== 'review') {
                throw new ConflictError(`Tugas "${task.judul}" saat ini berstatus "${task.status}", bukan "review".`);
            }
            if (args.decision === 'approve') {
                const done = await tasksService.updateStatus(taskId, 'done', user.id);
                return { message: `Tugas "${done.judul}" resmi di-ACC (+${done.poin} poin).`, task_id: done.id };
            }
            const revised = await tasksService.updateStatus(taskId, 'in_progress', user.id, args.revision_note || 'Mohon diperbaiki sesuai arahan.');
            return { message: `Tugas "${revised.judul}" dikembalikan untuk revisi.`, task_id: revised.id };
        },
    },
    {
        name: 'create_agenda',
        kind: 'write',
        permission: 'ketua_divisi',
        description: 'Menambahkan agenda kegiatan baru ke Kalender Agenda Bulanan.',
        parameters: {
            type: 'object',
            required: ['judul', 'mulai_at'],
            properties: {
                judul: { type: 'string', description: 'Judul agenda' },
                kategori: { type: 'string', enum: ['kegiatan', 'rapat', 'liputan', 'deadline', 'lainnya'], description: 'Kategori agenda' },
                mulai_at: { type: 'string', description: 'Waktu mulai ISO 8601' },
                selesai_at: { type: 'string', description: 'Waktu selesai ISO 8601 (opsional)' },
                lokasi: { type: 'string', description: 'Lokasi kegiatan (opsional)' },
                deskripsi: { type: 'string', description: 'Keterangan agenda (opsional)' },
            },
        },
        summarize(args) {
            return `Tambah agenda "${args.judul}" pada ${args.mulai_at}${args.lokasi ? ` di ${args.lokasi}` : ''}.`;
        },
        async execute(user, args) {
            const allowedDivIds = user.base_role === 'admin' ? null : resolveKetuaDivisiIds(user);
            const created = await agendasService.create({
                judul: String(args.judul || '').trim().slice(0, 160),
                kategori: ['kegiatan', 'rapat', 'liputan', 'deadline', 'lainnya'].includes(args.kategori) ? args.kategori : 'kegiatan',
                mulai_at: assertIsoDate(args.mulai_at, 'mulai_at'),
                selesai_at: args.selesai_at ? assertIsoDate(args.selesai_at, 'selesai_at') : null,
                lokasi: args.lokasi ? String(args.lokasi).trim().slice(0, 160) : null,
                deskripsi: args.deskripsi ? String(args.deskripsi).trim().slice(0, 1000) : null,
                divisi_id: user.base_role === 'admin' ? null : (allowedDivIds?.[0] || user.divisi_id || null),
            }, user, { notifyMembers: true });
            return { message: `Agenda "${created.judul}" berhasil ditambahkan ke Kalender.`, agenda_id: created.id };
        },
    },
    {
        name: 'delete_agenda',
        kind: 'write',
        permission: 'ketua_divisi',
        description: 'Menghapus agenda dari Kalender Agenda Bulanan.',
        parameters: {
            type: 'object',
            required: ['agenda_id'],
            properties: {
                agenda_id: { type: 'string', description: 'UUID agenda dari hasil list_agendas' },
            },
        },
        summarize(args) {
            return `Hapus agenda kalender ID ${String(args.agenda_id || '').slice(0, 8)}...`;
        },
        async execute(user, args) {
            const agendaId = assertUuid(args.agenda_id, 'agenda_id');
            const existing = await agendasService.getById(agendaId);
            if (user.base_role !== 'admin') {
                const allowedDivIds = resolveKetuaDivisiIds(user);
                if (existing.created_by !== user.id && (!existing.divisi_id || !allowedDivIds.includes(existing.divisi_id))) {
                    throw new ForbiddenError('Anda hanya dapat menghapus agenda milik divisi Anda sendiri.');
                }
            }
            await agendasService.remove(agendaId);
            return { message: `Agenda "${existing.judul}" berhasil dihapus.` };
        },
    },
    {
        name: 'process_izin_malam',
        kind: 'write',
        permission: 'staf_kantor',
        description: 'Menyetujui atau menolak pengajuan izin malam santri yang masih pending.',
        parameters: {
            type: 'object',
            required: ['izin_id', 'decision'],
            properties: {
                izin_id: { type: 'string', description: 'UUID izin malam dari hasil list_pending_izin' },
                decision: { type: 'string', enum: ['approve', 'reject'], description: 'approve untuk setujui, reject untuk tolak' },
                catatan: { type: 'string', description: 'Catatan persetujuan/penolakan' },
            },
        },
        summarize(args) {
            return `${args.decision === 'approve' ? 'Setujui' : 'Tolak'} izin malam ID ${String(args.izin_id || '').slice(0, 8)}...${args.catatan ? ` (catatan: ${args.catatan})` : ''}.`;
        },
        async execute(user, args) {
            const izinId = assertUuid(args.izin_id, 'izin_id');
            const note = String(args.catatan || '').trim().slice(0, 400) || null;
            if (args.decision === 'approve') {
                const res = await izinService.approve(izinId, user, note);
                return { message: `Izin malam milik ${res.user?.full_name || 'santri'} berhasil disetujui.`, izin_id: res.id };
            }
            const res = await izinService.reject(izinId, user, note || 'Ditolak oleh Staf Kantor');
            return { message: `Izin malam milik ${res.user?.full_name || 'santri'} telah ditolak.`, izin_id: res.id };
        },
    },
    {
        name: 'process_peminjaman_alat',
        kind: 'write',
        permission: 'staf_alat',
        description: 'Menyetujui, menolak, atau menandai pengembalian peminjaman alat inventaris.',
        parameters: {
            type: 'object',
            required: ['peminjaman_id', 'action'],
            properties: {
                peminjaman_id: { type: 'string', description: 'UUID peminjaman dari hasil list_pending_peminjaman' },
                action: { type: 'string', enum: ['approve', 'reject', 'return'], description: 'approve, reject, atau return' },
                catatan: { type: 'string', description: 'Catatan (opsional, dipakai saat reject)' },
            },
        },
        summarize(args) {
            const label = args.action === 'approve' ? 'Setujui peminjaman' : args.action === 'reject' ? 'Tolak peminjaman' : 'Tandai alat sudah kembali';
            return `${label} (ID ${String(args.peminjaman_id || '').slice(0, 8)}...).`;
        },
        async execute(user, args) {
            const id = assertUuid(args.peminjaman_id, 'peminjaman_id');
            if (args.action === 'approve') {
                await inventarisService.approveBorrow(id, user.id);
                return { message: 'Peminjaman alat berhasil disetujui dan stok diperbarui.' };
            }
            if (args.action === 'reject') {
                await inventarisService.rejectBorrow(id, user.id, String(args.catatan || '').trim() || null);
                return { message: 'Pengajuan peminjaman alat ditolak.' };
            }
            await inventarisService.returnItem(id, user.id);
            return { message: 'Pengembalian alat berhasil dicatat dan stok dikembalikan.' };
        },
    },
    {
        name: 'update_alat_kondisi',
        kind: 'write',
        permission: 'staf_alat',
        description: 'Memperbarui kondisi fisik atau keterangan alat inventaris.',
        parameters: {
            type: 'object',
            required: ['alat_id', 'kondisi'],
            properties: {
                alat_id: { type: 'string', description: 'UUID alat dari hasil search_inventaris' },
                kondisi: { type: 'string', enum: ['baik', 'rusak_ringan', 'rusak_berat'], description: 'Kondisi alat terbaru' },
                keterangan: { type: 'string', description: 'Catatan tambahan kondisi/maintenance (opsional)' },
            },
        },
        summarize(args) {
            return `Ubah kondisi alat (ID ${String(args.alat_id || '').slice(0, 8)}...) menjadi "${args.kondisi}"${args.keterangan ? ` (${args.keterangan})` : ''}.`;
        },
        async execute(_user, args) {
            const alatId = assertUuid(args.alat_id, 'alat_id');
            if (!['baik', 'rusak_ringan', 'rusak_berat'].includes(args.kondisi)) {
                throw new AppError('Kondisi alat harus baik, rusak_ringan, atau rusak_berat.', 400);
            }
            const updated = await inventarisService.updateAlat(alatId, {
                kondisi: args.kondisi,
                ...(args.keterangan !== undefined ? { keterangan: String(args.keterangan).trim().slice(0, 500) } : {}),
            });
            return { message: `Kondisi alat "${updated.nama}" diperbarui menjadi ${args.kondisi}.` };
        },
    },
    {
        name: 'update_sosmed_publication',
        kind: 'write',
        permission: 'staf_sosmed',
        description: 'Menjadwalkan atau menandai tayang karya selesai pada modul Publikasi Sosmed.',
        parameters: {
            type: 'object',
            required: ['task_id', 'status'],
            properties: {
                task_id: { type: 'string', description: 'UUID tugas dari hasil list_sosmed_queue' },
                status: { type: 'string', enum: ['belum_tayang', 'terjadwal', 'sudah_tayang'] },
                platform: { type: 'string', description: 'Platform: Instagram, TikTok, YouTube, Web' },
                url: { type: 'string', description: 'URL postingan sosmed (opsional)' },
                scheduled_at: { type: 'string', description: 'Jadwal tayang ISO 8601 (opsional)' },
            },
        },
        summarize(args) {
            return `Perbarui status sosmed karya (ID ${String(args.task_id || '').slice(0, 8)}...) menjadi "${args.status}"${args.platform ? ` di ${args.platform}` : ''}.`;
        },
        async execute(user, args) {
            const taskId = assertUuid(args.task_id, 'task_id');
            if (!['belum_tayang', 'terjadwal', 'sudah_tayang'].includes(args.status)) {
                throw new AppError('Status sosmed tidak valid.', 400);
            }
            const updated = await tasksService.updateSocialMedia(taskId, {
                status: args.status,
                platform: args.platform ? String(args.platform).trim().slice(0, 50) : null,
                url: args.url ? String(args.url).trim().slice(0, 500) : null,
                scheduledAt: args.scheduled_at ? assertIsoDate(args.scheduled_at, 'scheduled_at') : null,
            }, user.id);
            return { message: `Status publikasi "${updated.judul}" diperbarui ke ${updated.social_media_status}.` };
        },
    },
];

const TOOL_MAP = new Map(TOOL_CATALOG.map((t) => [t.name, t]));

export function getAllowedToolsForUser(user) {
    return TOOL_CATALOG.filter((t) => hasRole(user, t.permission));
}

export function buildOpenAiToolSchemas(user) {
    return getAllowedToolsForUser(user).map((t) => ({
        type: 'function',
        function: {
            name: t.name,
            description: `${t.kind === 'write' ? '[UBAH DATA - butuh konfirmasi user] ' : '[BACA DATA] '}${t.description}`,
            parameters: t.parameters,
        },
    }));
}

export function getToolDefinition(toolName) {
    return TOOL_MAP.get(toolName) || null;
}

export class AiToolsService {
    async executeReadTool(user, toolName, rawArgs) {
        const tool = TOOL_MAP.get(toolName);
        if (!tool || tool.kind !== 'read') {
            return { error: `Tool baca "${toolName}" tidak tersedia.` };
        }
        if (!hasRole(user, tool.permission)) {
            return { error: 'Akses ditolak sesuai izin peran pengguna.' };
        }
        try {
            return await tool.execute(user, rawArgs || {});
        } catch (err) {
            return { error: err?.message || 'Gagal membaca data.' };
        }
    }

    async createPendingAction(user, conversationId, toolName, rawArgs) {
        const tool = TOOL_MAP.get(toolName);
        if (!tool || tool.kind !== 'write') {
            throw new AppError(`Tool aksi "${toolName}" tidak dikenal.`, 400);
        }
        if (!hasRole(user, tool.permission)) {
            throw new ForbiddenError('Anda tidak memiliki izin untuk menjalankan aksi ini.');
        }

        const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
        const summary = typeof tool.summarize === 'function'
            ? String(tool.summarize(args)).slice(0, 320)
            : `Jalankan aksi ${toolName}`;

        const now = Date.now();
        const { data, error } = await supabaseAdmin
            .from('ai_pending_actions')
            .insert({
                user_id: user.id,
                conversation_id: conversationId || null,
                tool_name: toolName,
                summary,
                arguments: args,
                status: 'pending',
                expires_at: new Date(now + PENDING_ACTION_TTL_MS).toISOString(),
                created_at: new Date(now).toISOString(),
            })
            .select('id, tool_name, summary, arguments, status, expires_at, created_at')
            .single();
        if (error) throw error;
        return data;
    }

    async confirmAction(user, actionId) {
        const cleanId = assertUuid(actionId, 'actionId');
        const nowIso = new Date().toISOString();

        // Klaim atomik 'pending' -> 'executing' sebelum menjalankan tool.execute() untuk mencegah TOCTOU eksekusi ganda.
        const { data: claimed, error: claimErr } = await supabaseAdmin
            .from('ai_pending_actions')
            .update({ status: 'executing' })
            .eq('id', cleanId)
            .eq('user_id', user.id)
            .eq('status', 'pending')
            .gt('expires_at', nowIso)
            .select('*')
            .maybeSingle();
        if (claimErr) throw claimErr;

        if (!claimed) {
            const { data: existing, error: findErr } = await supabaseAdmin
                .from('ai_pending_actions')
                .select('id, status, expires_at')
                .eq('id', cleanId)
                .eq('user_id', user.id)
                .maybeSingle();
            if (findErr) throw findErr;
            if (!existing) throw new NotFoundError('Aksi konfirmasi AI');
            if (existing.status === 'pending' && Date.parse(existing.expires_at) <= Date.now()) {
                await supabaseAdmin
                    .from('ai_pending_actions')
                    .update({ status: 'expired', resolved_at: nowIso })
                    .eq('id', cleanId)
                    .eq('status', 'pending');
                throw new ConflictError('Konfirmasi aksi sudah kedaluwarsa (melebihi 15 menit). Minta AI mengusulkan ulang.');
            }
            throw new ConflictError(`Aksi ini sudah berstatus "${existing.status}".`);
        }

        const tool = TOOL_MAP.get(claimed.tool_name);
        if (!tool || tool.kind !== 'write' || !hasRole(user, tool.permission)) {
            await supabaseAdmin
                .from('ai_pending_actions')
                .update({ status: 'failed', result: { error: 'Izin peran tidak mencukupi' }, resolved_at: nowIso })
                .eq('id', cleanId)
                .eq('status', 'executing');
            throw new ForbiddenError('Izin peran Anda tidak lagi mencukupi untuk menjalankan aksi ini.');
        }

        try {
            const result = await tool.execute(user, claimed.arguments || {});
            const { data: updated, error: updErr } = await supabaseAdmin
                .from('ai_pending_actions')
                .update({
                    status: 'executed',
                    result,
                    resolved_at: new Date().toISOString(),
                })
                .eq('id', cleanId)
                .eq('status', 'executing')
                .select('*')
                .single();
            if (updErr) throw updErr;

            await auditAI.recommendation(user.id, `action_executed:${claimed.tool_name}`, {
                actionId: cleanId,
                via_ai: true,
            }).catch((err) => logger.warn({ msg: err?.message }, 'Audit AI action failed'));

            return updated;
        } catch (err) {
            await supabaseAdmin
                .from('ai_pending_actions')
                .update({
                    status: 'failed',
                    result: { error: err?.message || 'Eksekusi gagal' },
                    resolved_at: new Date().toISOString(),
                })
                .eq('id', cleanId)
                .eq('status', 'executing');
            throw err;
        }
    }

    async cancelAction(user, actionId) {
        const cleanId = assertUuid(actionId, 'actionId');
        const { data, error } = await supabaseAdmin
            .from('ai_pending_actions')
            .update({
                status: 'cancelled',
                resolved_at: new Date().toISOString(),
            })
            .eq('id', cleanId)
            .eq('user_id', user.id)
            .eq('status', 'pending')
            .select('*')
            .maybeSingle();
        if (error) throw error;
        if (!data) throw new NotFoundError('Aksi konfirmasi AI yang aktif');
        return data;
    }
}
