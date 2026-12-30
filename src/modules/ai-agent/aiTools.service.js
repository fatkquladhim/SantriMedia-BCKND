/**
 * AI Agent Role-Scoped Tool Registry & Action Executor
 * - Read tools: dijalankan otomatis oleh server agar AI selalu punya ID/data akurat.
 * - Write tools: SELALU melalui verifikasi RBAC di server + konfirmasi 1-klik user
 *   (`ai_pending_actions`) sebelum memanggil service domain asli.
 * - Cakupan penuh lintas 7 peran: Anggota, Ketua Divisi, Staf Kantor, Staf Alat,
 *   Staf Sosmed, SDM, dan Admin.
 */
import { supabaseAdmin } from '../../config/supabase.js';
import { DYNAMIC_PERMISSIONS } from '../../config/constants.js';
import { clampTaskPoints, scoreToGrade } from '../../shared/gradingUtils.js';
import { TasksService } from '../tasks/tasks.service.js';
import { AgendasService } from '../agendas/agendas.service.js';
import { IzinService } from '../izin/izin.service.js';
import { InventarisService } from '../inventaris/inventaris.service.js';
import { StaffAlatService } from '../staff-alat/staffAlat.service.js';
import { GradingService } from '../grading/grading.service.js';
import { UsersService } from '../users/users.service.js';
import { DivisiService } from '../divisi/divisi.service.js';
import { RegistrationsService } from '../admin-registrations/registrations.service.js';
import { RbacService } from '../rbac/rbac.service.js';
import { AppError, ConflictError, ForbiddenError, NotFoundError } from '../../shared/errors.js';
import { auditAI } from '../../shared/audit.js';
import { sanitizePostgrestFilter } from '../../shared/sanitize.js';
import { logger } from '../../shared/logger.js';

export function resolveKetuaDivisiIds(user) {
    if (!user) return [];
    const fromPerms = (user.permissions || [])
        .filter((p) => p.permission === 'ketua_divisi' && p.target_id)
        .map((p) => p.target_id);
    if (fromPerms.length > 0) return [...new Set(fromPerms)];
    return user.divisi_id ? [user.divisi_id] : [];
}

const tasksService = new TasksService();
const agendasService = new AgendasService();
const izinService = new IzinService();
const inventarisService = new InventarisService();
const staffAlatService = new StaffAlatService();
const gradingService = new GradingService();
const usersService = new UsersService();
const divisiService = new DivisiService();
const registrationsService = new RegistrationsService();
const rbacService = new RbacService();

const PENDING_ACTION_TTL_MS = 15 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function hasRole(user, required) {
    if (!user) return false;
    if (required === 'any') return true;
    if (user.base_role === 'admin') return true;
    if (required === 'admin') return false;
    const perms = new Set(user.dynamic_permissions || []);
    if (Array.isArray(required)) {
        return required.some((r) => perms.has(r));
    }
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
        description: 'Melihat daftar tugas milik pengguna saat ini beserta ID UUID, judul, status, priority, deadline, poin, dan grade.',
        parameters: {
            type: 'object',
            properties: {
                status: { type: 'string', description: 'Filter opsional: todo, in_progress, review, done' },
            },
        },
        async execute(user, args) {
            let q = supabaseAdmin
                .from('tasks')
                .select('id, judul, status, priority, deadline, poin, awarded_points, grade, divisi:divisi_id(nama)')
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
        name: 'list_my_izin',
        kind: 'read',
        permission: 'any',
        description: 'Melihat riwayat pengajuan izin malam milik pengguna saat ini beserta statusnya.',
        parameters: { type: 'object', properties: {} },
        async execute(user) {
            const { data, error } = await supabaseAdmin
                .from('izin_malam')
                .select('id, alasan, tujuan, jam_keluar, estimasi_kembali, status, catatan_approval, created_at')
                .eq('user_id', user.id)
                .order('created_at', { ascending: false })
                .limit(15);
            if (error) throw error;
            return { izin: data || [] };
        },
    },
    {
        name: 'list_my_peminjaman',
        kind: 'read',
        permission: 'any',
        description: 'Melihat daftar peminjaman alat milik pengguna saat ini.',
        parameters: { type: 'object', properties: {} },
        async execute(user) {
            const { data, error } = await supabaseAdmin
                .from('peminjaman_alat')
                .select('id, status, estimasi_kembali, catatan, alat:alat_id(id, nama, kategori)')
                .eq('user_id', user.id)
                .order('created_at', { ascending: false })
                .limit(15);
            if (error) throw error;
            return { peminjaman: data || [] };
        },
    },
    {
        name: 'list_my_grades',
        kind: 'read',
        permission: 'any',
        description: 'Melihat riwayat nilai evaluasi bulanan (SDM) milik pengguna yang sudah dipublish.',
        parameters: { type: 'object', properties: {} },
        async execute(user) {
            const grades = await gradingService.getByUser(user.id, null, { onlyPublished: true });
            return { grades: (grades || []).slice(0, 12) };
        },
    },
    {
        name: 'list_leaderboard',
        kind: 'read',
        permission: 'any',
        description: 'Melihat peringkat leaderboard anggota berdasarkan poin, dengan filter timeframe (week, month, quarter, year, all), divisi, atau grade (A-E).',
        parameters: {
            type: 'object',
            properties: {
                timeframe: { type: 'string', enum: ['week', 'month', 'quarter', 'year', 'all'], description: 'Rentang waktu (default month)' },
                grade: { type: 'string', enum: ['A', 'B', 'C', 'D', 'E'], description: 'Filter grade opsional' },
                search: { type: 'string', description: 'Cari nama/NIS anggota (opsional)' },
            },
        },
        async execute(user, args) {
            const res = await usersService.getLeaderboard({
                timeframe: args?.timeframe || 'month',
                grade: args?.grade || null,
                search: args?.search || null,
                page: 1,
                limit: 15,
                requesterId: user.base_role === 'admin' ? null : user.id,
            });
            return {
                timeframe: res.timeframe,
                my_rank: res.my_rank,
                top_members: res.items.map((x) => ({
                    rank: x.rank,
                    nama: x.full_name,
                    divisi: x.divisi_nama,
                    points: x.points,
                    tasks_completed: x.tasks_completed,
                    avg_score: x.avg_score,
                    grade: x.grade,
                })),
            };
        },
    },
    {
        name: 'list_gallery',
        kind: 'read',
        permission: 'any',
        description: 'Melihat daftar karya terbaru yang sudah selesai (ACC) di Galeri Karya Internal.',
        parameters: {
            type: 'object',
            properties: {
                search: { type: 'string', description: 'Kata kunci judul karya (opsional)' },
            },
        },
        async execute(_user, args) {
            const res = await tasksService.listCompletedGallery({
                offset: 0,
                limit: 15,
                search: args?.search || null,
            });
            return {
                karya: (res.data || []).map((k) => ({
                    id: k.id,
                    judul: k.judul,
                    kreator: k.assigned_user?.full_name || k.assigned_name,
                    divisi: k.divisi?.nama || '-',
                    poin: k.awarded_points ?? k.poin,
                    grade: k.grade || null,
                    sosmed: k.social_media_status,
                })),
            };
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
        description: 'Mencari daftar anggota aktif di divisi (atau seluruh divisi untuk Admin) beserta ID UUID dan total poin untuk delegasi tugas.',
        parameters: {
            type: 'object',
            properties: {
                query: { type: 'string', description: 'Nama anggota yang dicari (opsional)' },
            },
        },
        async execute(user, args) {
            let q = supabaseAdmin
                .from('profiles')
                .select('id, full_name, nomor_induk, total_poin, divisi_id, divisi:divisi_id(nama)')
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
        description: 'Melihat daftar tugas tim di divisi (beserta ID UUID, penerima, status, deadline, poin, grade) untuk review/edit/ACC.',
        parameters: {
            type: 'object',
            properties: {
                status: { type: 'string', description: 'Filter opsional: todo, in_progress, review, done' },
            },
        },
        async execute(user, args) {
            let q = supabaseAdmin
                .from('tasks')
                .select('id, judul, status, priority, deadline, poin, awarded_points, grade, divisi_id, assigned_user:assigned_to(id, full_name)')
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
        description: 'Melihat daftar pengajuan izin malam (default pending; bisa filter approved/rejected/all) beserta ID UUID dan nama santri.',
        parameters: {
            type: 'object',
            properties: {
                status: { type: 'string', enum: ['pending', 'approved', 'rejected', 'all'], description: 'Status izin (default pending)' },
            },
        },
        async execute(_user, args) {
            let q = supabaseAdmin
                .from('izin_malam')
                .select('id, alasan, tujuan, jam_keluar, estimasi_kembali, status, catatan_approval, user:user_id(id, full_name)')
                .order('created_at', { ascending: false })
                .limit(25);
            const st = args?.status || 'pending';
            if (st !== 'all') q = q.eq('status', st);
            const { data, error } = await q;
            if (error) throw error;
            return { izin_list: data || [] };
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
        name: 'list_sewa_alat',
        kind: 'read',
        permission: 'staf_alat',
        description: 'Melihat daftar transaksi penyewaan eksternal Staf Alat beserta ID UUID, penyewa, total harga, dan status bayar/kembali.',
        parameters: {
            type: 'object',
            properties: {
                status: { type: 'string', description: 'Filter status pembayaran opsional (Belum Lunas, DP, Lunas)' },
                search: { type: 'string', description: 'Cari nama penyewa (opsional)' },
            },
        },
        async execute(_user, args) {
            const res = await staffAlatService.listSewa({
                offset: 0,
                limit: 20,
                status: args?.status || null,
                search: args?.search || null,
            });
            return {
                sewa: (res.data || []).map((s) => ({
                    id: s.id,
                    nama_penyewa: s.nama_penyewa,
                    jenis: s.jenis,
                    total_harga: s.total_harga,
                    status: s.status,
                    status_pengembalian: s.status_pengembalian,
                    tanggal_penyewaan: s.tanggal_penyewaan,
                })),
            };
        },
    },
    {
        name: 'get_kas_alat',
        kind: 'read',
        permission: 'staf_alat',
        description: 'Melihat saldo kas terkini Staf Alat dan 15 mutasi ledger terbaru.',
        parameters: { type: 'object', properties: {} },
        async execute() {
            const res = await staffAlatService.listKas({ offset: 0, limit: 15 });
            return { saldo: res.saldo, mutasi_terbaru: res.data || [] };
        },
    },
    {
        name: 'list_sosmed_queue',
        kind: 'read',
        permission: 'staf_sosmed',
        description: 'Melihat antrean & riwayat karya selesai (ACC) untuk publikasi media sosial beserta ID UUID.',
        parameters: {
            type: 'object',
            properties: {
                status: { type: 'string', enum: ['belum_tayang', 'terjadwal', 'sudah_tayang', 'all'], description: 'Filter status sosmed (default antrean belum/terjadwal)' },
            },
        },
        async execute(_user, args) {
            let q = supabaseAdmin
                .from('tasks')
                .select('id, judul, evidence_type, social_media_status, social_media_platform, social_media_scheduled_at, social_media_url, assigned_user:assigned_to(full_name)')
                .eq('status', 'done')
                .order('completed_at', { ascending: false })
                .limit(25);
            const st = args?.status;
            if (st && st !== 'all') q = q.eq('social_media_status', st);
            else if (!st) q = q.in('social_media_status', ['belum_tayang', 'terjadwal']);
            const { data, error } = await q;
            if (error) throw error;
            return { antrean: data || [] };
        },
    },
    {
        name: 'list_sdm_summary',
        kind: 'read',
        permission: 'sdm',
        description: 'Melihat ringkasan penilaian SDM & kinerja tugas nyata seluruh anggota pada periode YYYY-MM tertentu.',
        parameters: {
            type: 'object',
            properties: {
                periode: { type: 'string', description: 'Periode bulan format YYYY-MM (default bulan berjalan)' },
                search: { type: 'string', description: 'Cari nama/NIS anggota (opsional)' },
                status: { type: 'string', enum: ['ungraded', 'draft', 'published'], description: 'Filter status evaluasi (opsional)' },
            },
        },
        async execute(_user, args) {
            const res = await gradingService.getSummary({
                periode: args?.periode || new Date().toISOString().slice(0, 7),
                search: args?.search || null,
                status: args?.status || null,
                page: 1,
                limit: 30,
            });
            return {
                stats: res.stats,
                anggota: res.items.map((r) => ({
                    user_id: r.user.id,
                    nama: r.user.full_name || r.user.email,
                    divisi: r.user.divisi?.nama || '-',
                    tasks_done: r.metrics.tasks_done,
                    period_points: r.metrics.period_points,
                    avg_task_score: r.metrics.avg_task_score,
                    on_time_rate: r.metrics.on_time_rate,
                    eval_status: r.eval_status,
                    grade_id: r.grade_record?.id || null,
                    skor_teknis: r.grade_record?.skor_teknis ?? null,
                    grade: r.grade_record?.grade || null,
                })),
            };
        },
    },
    {
        name: 'list_pending_registrations',
        kind: 'read',
        permission: 'admin',
        description: 'Melihat daftar pendaftaran akun santri baru yang menunggu persetujuan admin (beserta user_id UUID dan status verifikasi email).',
        parameters: {
            type: 'object',
            properties: {
                status: { type: 'string', enum: ['pending', 'approved', 'rejected'], description: 'Status pendaftaran (default pending)' },
            },
        },
        async execute(_user, args) {
            const res = await registrationsService.list({
                status: args?.status || 'pending',
                offset: 0,
                limit: 25,
            });
            return { registrations: res.data || [], total: res.total || 0 };
        },
    },
    {
        name: 'list_divisi',
        kind: 'read',
        permission: 'admin',
        description: 'Melihat daftar seluruh divisi multimedia beserta ID UUID, nama, dan deskripsinya.',
        parameters: { type: 'object', properties: {} },
        async execute() {
            const data = await divisiService.list();
            return { divisi: data || [] };
        },
    },
    {
        name: 'list_all_users',
        kind: 'read',
        permission: 'admin',
        description: 'Melihat daftar pengguna beserta ID UUID, nama, email, status akun, divisi, dan hak akses dinamis RBAC.',
        parameters: {
            type: 'object',
            properties: {
                search: { type: 'string', description: 'Kata kunci nama/email/NIS (opsional)' },
                status: { type: 'string', description: 'Filter status: active, inactive, banned, pending, all' },
            },
        },
        async execute(_user, args) {
            const res = await usersService.list({
                offset: 0,
                limit: 30,
                search: args?.search || null,
                status: args?.status || 'active',
            });
            return {
                users: (res.data || []).map((u) => ({
                    id: u.id,
                    full_name: u.full_name,
                    email: u.email,
                    nomor_induk: u.nomor_induk,
                    base_role: u.base_role,
                    status: u.status,
                    divisi: u.divisi?.nama || '-',
                    divisi_id: u.divisi_id,
                    permissions: (u.dynamic_permissions || []).map((p) => p.permission),
                })),
            };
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
            if (user.base_role === 'admin') {
                throw new ForbiddenError('Akun Admin tidak mengerjakan penugasan anggota.');
            }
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
        name: 'post_task_comment',
        kind: 'write',
        permission: 'any',
        description: 'Mengirim pesan/komentar pada ruang diskusi tugas yang dapat diakses pengguna.',
        parameters: {
            type: 'object',
            required: ['task_id', 'body'],
            properties: {
                task_id: { type: 'string', description: 'UUID tugas' },
                body: { type: 'string', description: 'Isi pesan diskusi' },
            },
        },
        summarize(args) {
            return `Kirim komentar di tugas (${String(args.task_id || '').slice(0, 8)}...): "${String(args.body || '').slice(0, 80)}"`;
        },
        async execute(user, args) {
            const taskId = assertUuid(args.task_id, 'task_id');
            const task = await tasksService.getById(taskId);
            const isAdmin = user.base_role === 'admin';
            const isOwner = task.assigned_to === user.id || task.created_by === user.id;
            const isKetuaDiv = hasRole(user, 'ketua_divisi') && task.divisi_id && resolveKetuaDivisiIds(user).includes(task.divisi_id);
            if (!isAdmin && !isOwner && !isKetuaDiv) {
                throw new ForbiddenError('Anda tidak berwenang mengirim komentar pada tugas ini.');
            }
            const text = String(args.body || '').trim().slice(0, 1500);
            if (!text) throw new AppError('Isi komentar tidak boleh kosong.', 400);
            const created = await tasksService.createComment(taskId, user.id, { body: text, commentType: 'comment' });
            return { message: `Komentar berhasil dikirim di tugas "${task.judul}".`, comment_id: created.id };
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
            return { message: 'Pengajuan izin malam berhasil dibuat (menunggu persetujuan Staf Kantor).', izin_id: created.id };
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
        description: 'Membuat dan mendelegasikan tugas baru ke anggota divisi dengan poin 1-100 (otomatis terpetakan ke Grade A-E).',
        parameters: {
            type: 'object',
            required: ['judul', 'assigned_to'],
            properties: {
                judul: { type: 'string', description: 'Judul tugas' },
                deskripsi: { type: 'string', description: 'Detail brief tugas' },
                assigned_to: { type: 'string', description: 'UUID anggota penerima tugas' },
                deadline: { type: 'string', description: 'Deadline ISO 8601 (opsional)' },
                priority: { type: 'string', enum: ['low', 'medium', 'high', 'urgent'], description: 'Prioritas tugas' },
                poin: { type: 'integer', description: 'Poin tugas 1 sampai 100 (default 75)' },
            },
        },
        summarize(args) {
            const pts = clampTaskPoints(args.poin, 75);
            return `Buat tugas baru "${args.judul}" (poin ${pts}/100, target Grade ${scoreToGrade(pts)}${args.deadline ? `, deadline ${args.deadline}` : ''}).`;
        },
        async execute(user, args) {
            const assigneeId = assertUuid(args.assigned_to, 'assigned_to');
            const assignee = await tasksService.getAssignee(assigneeId);
            if (assignee.base_role === 'admin') {
                throw new ForbiddenError('Akun Admin tidak dapat menerima penugasan; pilih anggota aktif.');
            }
            if (user.base_role !== 'admin' && String(assigneeId) === String(user.id)) {
                throw new ForbiddenError('Ketua divisi tidak dapat menugaskan tugas baru ke diri sendiri.');
            }
            const allowedDivIds = user.base_role === 'admin' ? null : resolveKetuaDivisiIds(user);
            const targetDivisiId = assignee.divisi_id || (allowedDivIds ? allowedDivIds[0] : user.divisi_id);
            if (allowedDivIds && (!targetDivisiId || !allowedDivIds.includes(targetDivisiId))) {
                throw new ForbiddenError('Anda hanya dapat mendelegasikan tugas ke anggota di divisi Anda.');
            }
            const poinVal = clampTaskPoints(args.poin, 75);
            const priority = ['low', 'medium', 'high', 'urgent'].includes(args.priority) ? args.priority : 'medium';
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
            return { message: `Tugas "${created.judul}" (${poinVal} poin) berhasil dibuat dan notifikasi dikirim ke penerima.`, task_id: created.id };
        },
    },
    {
        name: 'update_task',
        kind: 'write',
        permission: 'ketua_divisi',
        description: 'Mengubah detail tugas yang belum selesai (judul, deskripsi, poin 1-100, deadline, prioritas, atau penerima tugas).',
        parameters: {
            type: 'object',
            required: ['task_id'],
            properties: {
                task_id: { type: 'string', description: 'UUID tugas' },
                judul: { type: 'string' },
                deskripsi: { type: 'string' },
                poin: { type: 'integer', description: 'Poin 1-100' },
                deadline: { type: 'string', description: 'Deadline ISO 8601' },
                priority: { type: 'string', enum: ['low', 'medium', 'high', 'urgent'] },
                assigned_to: { type: 'string', description: 'UUID penerima baru (opsional)' },
            },
        },
        summarize(args) {
            return `Perbarui detail tugas (${String(args.task_id || '').slice(0, 8)}...)${args.judul ? `: "${args.judul}"` : ''}${args.poin ? ` (poin ${clampTaskPoints(args.poin)})` : ''}.`;
        },
        async execute(user, args) {
            const taskId = assertUuid(args.task_id, 'task_id');
            const task = await tasksService.getById(taskId);
            if (task.status === 'done') {
                throw new ConflictError('Tugas yang sudah selesai (ACC) tidak dapat diubah lagi.');
            }
            if (user.base_role !== 'admin') {
                const allowedDivIds = resolveKetuaDivisiIds(user);
                if (!task.divisi_id || !allowedDivIds.includes(task.divisi_id)) {
                    throw new ForbiddenError('Anda hanya dapat mengubah tugas di divisi Anda.');
                }
            }
            const patch = {};
            if (args.judul !== undefined) patch.judul = String(args.judul).trim().slice(0, 200);
            if (args.deskripsi !== undefined) patch.deskripsi = String(args.deskripsi).trim().slice(0, 2000) || null;
            if (args.poin !== undefined) {
                if (user.base_role !== 'admin' && task.assigned_to && String(task.assigned_to) === String(user.id)) {
                    throw new ForbiddenError('Anda tidak dapat mengubah poin tugas milik sendiri.');
                }
                patch.poin = clampTaskPoints(args.poin, task.poin || 50);
            }
            if (args.deadline !== undefined) patch.deadline = args.deadline ? assertIsoDate(args.deadline, 'deadline') : null;
            if (args.priority && ['low', 'medium', 'high', 'urgent'].includes(args.priority)) patch.priority = args.priority;
            if (args.assigned_to !== undefined) {
                if (task.status === 'review') {
                    throw new ConflictError('Pelaksana tugas tidak dapat diubah saat tugas sedang dalam tahap review.');
                }
                const newAssigneeId = assertUuid(args.assigned_to, 'assigned_to');
                const assignee = await tasksService.getAssignee(newAssigneeId);
                if (assignee.base_role === 'admin') {
                    throw new ForbiddenError('Akun Admin tidak dapat menerima penugasan; pilih anggota aktif.');
                }
                if (user.base_role !== 'admin' && String(newAssigneeId) === String(user.id)) {
                    throw new ForbiddenError('Ketua divisi tidak dapat mengalihkan tugas ke diri sendiri.');
                }
                if (user.base_role !== 'admin' && task.divisi_id && assignee.divisi_id !== task.divisi_id) {
                    throw new ForbiddenError('Penerima baru harus berasal dari divisi yang sama.');
                }
                patch.assigned_to = newAssigneeId;
            }
            const updated = await tasksService.update(taskId, patch);
            return { message: `Tugas "${updated.judul}" berhasil diperbarui.`, task_id: updated.id };
        },
    },
    {
        name: 'cancel_task',
        kind: 'write',
        permission: 'ketua_divisi',
        description: 'Membatalkan tugas yang belum selesai (status menjadi cancelled). Tugas yang sudah done tidak bisa dibatalkan.',
        parameters: {
            type: 'object',
            required: ['task_id'],
            properties: {
                task_id: { type: 'string', description: 'UUID tugas yang akan dibatalkan' },
            },
        },
        summarize(args) {
            return `Batalkan tugas ID ${String(args.task_id || '').slice(0, 8)}...`;
        },
        async execute(user, args) {
            const taskId = assertUuid(args.task_id, 'task_id');
            const task = await tasksService.getById(taskId);
            if (task.status === 'done') {
                throw new ConflictError('Tugas yang sudah selesai (ACC) tidak dapat dibatalkan.');
            }
            if (user.base_role !== 'admin') {
                const allowedDivIds = resolveKetuaDivisiIds(user);
                if (!task.divisi_id || !allowedDivIds.includes(task.divisi_id)) {
                    throw new ForbiddenError('Anda hanya dapat membatalkan tugas di divisi Anda.');
                }
            }
            const cancelled = await tasksService.updateStatus(taskId, 'cancelled', user.id);
            return { message: `Tugas "${cancelled.judul}" berhasil dibatalkan.`, task_id: cancelled.id };
        },
    },
    {
        name: 'review_task',
        kind: 'write',
        permission: 'ketua_divisi',
        description: 'Menyetujui (ACC -> done + skor 1-100 & Grade A-E otomatis) atau meminta revisi (in_progress + catatan) untuk tugas berstatus review.',
        parameters: {
            type: 'object',
            required: ['task_id', 'decision'],
            properties: {
                task_id: { type: 'string', description: 'UUID tugas yang sedang review' },
                decision: { type: 'string', enum: ['approve', 'revise'], description: 'approve untuk ACC, revise untuk minta revisi' },
                awarded_points: { type: 'integer', description: 'Skor/poin akhir 1-100 saat approve (opsional; otomatis memetakan Grade A-E)' },
                revision_note: { type: 'string', description: 'Catatan revisi jika decision=revise' },
            },
        },
        summarize(args) {
            if (args.decision === 'approve') {
                const scoreText = args.awarded_points
                    ? ` dengan skor ${clampTaskPoints(args.awarded_points)} (Grade ${scoreToGrade(clampTaskPoints(args.awarded_points))})`
                    : '';
                return `ACC (Setujui & kredit poin${scoreText}) tugas ID ${String(args.task_id || '').slice(0, 8)}...`;
            }
            return `Minta revisi tugas ID ${String(args.task_id || '').slice(0, 8)}... dengan catatan: "${args.revision_note || '-'}"`;
        },
        async execute(user, args) {
            const taskId = assertUuid(args.task_id, 'task_id');
            const task = await tasksService.getById(taskId);
            if (task.assigned_to && String(task.assigned_to) === String(user.id)) {
                throw new ForbiddenError('Anda tidak dapat menyetujui atau merevisi tugas milik sendiri; tunggu verifikasi Admin.');
            }
            if (user.base_role !== 'admin') {
                const allowedDivIds = resolveKetuaDivisiIds(user);
                if (!task.divisi_id || !allowedDivIds.includes(task.divisi_id)) {
                    throw new ForbiddenError('Anda hanya dapat mereview tugas di divisi Anda.');
                }
            }
            if (task.status !== 'review') {
                throw new ConflictError(`Tugas "${task.judul}" saat ini berstatus "${task.status}", bukan "review".`);
            }
            if (args.decision === 'approve') {
                const score = args.awarded_points !== undefined && args.awarded_points !== null
                    ? clampTaskPoints(args.awarded_points)
                    : null;
                const done = await tasksService.updateStatus(taskId, 'done', user.id, null, null, score);
                return {
                    message: `Tugas "${done.judul}" resmi di-ACC (${done.grade ? `Grade ${done.grade}, ` : ''}+${done.poin} poin).`,
                    task_id: done.id,
                    grade: done.grade,
                    poin: done.poin,
                };
            }
            const revised = await tasksService.updateStatus(taskId, 'in_progress', user.id, args.revision_note || 'Mohon diperbaiki sesuai arahan.');
            return { message: `Tugas "${revised.judul}" dikembalikan untuk revisi.`, task_id: revised.id };
        },
    },
    {
        name: 'create_agenda',
        kind: 'write',
        permission: ['ketua_divisi', 'staf_kantor', 'staf_alat', 'sdm', 'staf_sosmed'],
        description: 'Menambahkan agenda kegiatan baru ke Kalender Agenda Bulanan (mendukung target khusus divisi atau global).',
        parameters: {
            type: 'object',
            required: ['judul', 'mulai_at'],
            properties: {
                judul: { type: 'string', description: 'Judul agenda' },
                kategori: { type: 'string', enum: ['kegiatan', 'rapat', 'liputan', 'workshop', 'lainnya'], description: 'Kategori agenda' },
                mulai_at: { type: 'string', description: 'Waktu mulai ISO 8601' },
                selesai_at: { type: 'string', description: 'Waktu selesai ISO 8601 (opsional, untuk acara multi-hari)' },
                lokasi: { type: 'string', description: 'Lokasi kegiatan (opsional)' },
                deskripsi: { type: 'string', description: 'Keterangan agenda (opsional)' },
                divisi_id: { type: 'string', description: 'UUID divisi target (kosongkan untuk semua anggota; khusus Admin/Staf)' },
            },
        },
        summarize(args) {
            return `Tambah agenda "${args.judul}" pada ${args.mulai_at}${args.lokasi ? ` di ${args.lokasi}` : ''}.`;
        },
        async execute(user, args) {
            const isCrossStaff = user.base_role === 'admin'
                || ['staf_kantor', 'staf_alat', 'sdm', 'staf_sosmed'].some((p) => (user.dynamic_permissions || []).includes(p));
            const allowedDivIds = isCrossStaff ? null : resolveKetuaDivisiIds(user);
            const targetDivisiId = isCrossStaff
                ? (args.divisi_id ? assertUuid(args.divisi_id, 'divisi_id') : null)
                : (allowedDivIds?.[0] || user.divisi_id || null);
            const created = await agendasService.create({
                judul: String(args.judul || '').trim().slice(0, 160),
                kategori: ['kegiatan', 'rapat', 'liputan', 'workshop', 'lainnya'].includes(args.kategori) ? args.kategori : 'kegiatan',
                mulai_at: assertIsoDate(args.mulai_at, 'mulai_at'),
                selesai_at: args.selesai_at ? assertIsoDate(args.selesai_at, 'selesai_at') : null,
                lokasi: args.lokasi ? String(args.lokasi).trim().slice(0, 160) : null,
                deskripsi: args.deskripsi ? String(args.deskripsi).trim().slice(0, 1000) : null,
                divisi_id: targetDivisiId,
            }, user, { notifyMembers: true });
            return { message: `Agenda "${created.judul}" berhasil ditambahkan ke Kalender.`, agenda_id: created.id };
        },
    },
    {
        name: 'update_agenda',
        kind: 'write',
        permission: ['ketua_divisi', 'staf_kantor', 'staf_alat', 'sdm', 'staf_sosmed'],
        description: 'Mengubah detail agenda pada Kalender Agenda Bulanan.',
        parameters: {
            type: 'object',
            required: ['agenda_id'],
            properties: {
                agenda_id: { type: 'string', description: 'UUID agenda dari list_agendas' },
                judul: { type: 'string' },
                kategori: { type: 'string', enum: ['kegiatan', 'rapat', 'liputan', 'workshop', 'lainnya'] },
                mulai_at: { type: 'string' },
                selesai_at: { type: 'string' },
                lokasi: { type: 'string' },
                deskripsi: { type: 'string' },
            },
        },
        summarize(args) {
            return `Perbarui agenda kalender (${String(args.agenda_id || '').slice(0, 8)}...)${args.judul ? `: "${args.judul}"` : ''}.`;
        },
        async execute(user, args) {
            const agendaId = assertUuid(args.agenda_id, 'agenda_id');
            const existing = await agendasService.getById(agendaId);
            if (user.base_role !== 'admin') {
                const allowedDivIds = resolveKetuaDivisiIds(user);
                if (existing.created_by !== user.id && (!existing.divisi_id || !allowedDivIds.includes(existing.divisi_id))) {
                    throw new ForbiddenError('Anda hanya dapat mengubah agenda yang Anda buat atau milik divisi Anda sendiri.');
                }
            }
            const patch = {};
            if (args.judul !== undefined) patch.judul = String(args.judul).trim().slice(0, 160);
            if (args.kategori && ['kegiatan', 'rapat', 'liputan', 'workshop', 'lainnya'].includes(args.kategori)) patch.kategori = args.kategori;
            if (args.mulai_at !== undefined) patch.mulai_at = assertIsoDate(args.mulai_at, 'mulai_at');
            if (args.selesai_at !== undefined) patch.selesai_at = args.selesai_at ? assertIsoDate(args.selesai_at, 'selesai_at') : null;
            if (args.lokasi !== undefined) patch.lokasi = args.lokasi ? String(args.lokasi).trim().slice(0, 160) : null;
            if (args.deskripsi !== undefined) patch.deskripsi = args.deskripsi ? String(args.deskripsi).trim().slice(0, 1000) : null;
            const updated = await agendasService.update(agendaId, patch);
            return { message: `Agenda "${updated.judul}" berhasil diperbarui.`, agenda_id: updated.id };
        },
    },
    {
        name: 'delete_agenda',
        kind: 'write',
        permission: ['ketua_divisi', 'staf_kantor', 'staf_alat', 'sdm', 'staf_sosmed'],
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
        name: 'create_alat',
        kind: 'write',
        permission: 'staf_alat',
        description: 'Menambahkan peralatan multimedia baru ke inventaris.',
        parameters: {
            type: 'object',
            required: ['nama', 'kategori', 'jumlah'],
            properties: {
                nama: { type: 'string', description: 'Nama alat' },
                kategori: { type: 'string', description: 'Kategori alat terdaftar (mis. Kamera, Lensa, Audio, Lighting)' },
                jumlah: { type: 'integer', description: 'Jumlah unit (minimal 1)' },
                kondisi: { type: 'string', enum: ['baik', 'rusak_ringan', 'rusak_berat', 'maintenance'] },
                lokasi_penyimpanan: { type: 'string' },
                keterangan: { type: 'string' },
            },
        },
        summarize(args) {
            return `Tambah alat baru "${args.nama}" (${args.kategori}, ${args.jumlah} unit).`;
        },
        async execute(_user, args) {
            const qty = Math.max(1, Math.round(Number(args.jumlah) || 1));
            const created = await inventarisService.createAlat({
                nama: String(args.nama || '').trim().slice(0, 140),
                kategori: String(args.kategori || '').trim().slice(0, 80),
                jumlah: qty,
                kondisi: ['baik', 'rusak_ringan', 'rusak_berat', 'maintenance'].includes(args.kondisi) ? args.kondisi : 'baik',
                lokasi_penyimpanan: args.lokasi_penyimpanan ? String(args.lokasi_penyimpanan).trim().slice(0, 120) : null,
                keterangan: args.keterangan ? String(args.keterangan).trim().slice(0, 400) : null,
                is_enabled: true,
            });
            return { message: `Alat "${created.nama}" (${qty} unit) berhasil ditambahkan ke inventaris.`, alat_id: created.id };
        },
    },
    {
        name: 'update_alat_kondisi',
        kind: 'write',
        permission: 'staf_alat',
        description: 'Memperbarui kondisi fisik, jumlah stok, lokasi penyimpanan, atau status aktif alat inventaris.',
        parameters: {
            type: 'object',
            required: ['alat_id'],
            properties: {
                alat_id: { type: 'string', description: 'UUID alat dari hasil search_inventaris' },
                kondisi: { type: 'string', enum: ['baik', 'rusak_ringan', 'rusak_berat', 'maintenance'], description: 'Kondisi alat terbaru' },
                jumlah: { type: 'integer', description: 'Jumlah unit total baru (opsional)' },
                lokasi_penyimpanan: { type: 'string', description: 'Lokasi penyimpanan baru (opsional)' },
                keterangan: { type: 'string', description: 'Catatan tambahan kondisi/maintenance (opsional)' },
                is_enabled: { type: 'boolean', description: 'Aktifkan/nonaktifkan alat di katalog (opsional)' },
            },
        },
        summarize(args) {
            const details = [
                args.kondisi ? `kondisi ${args.kondisi}` : null,
                args.jumlah !== undefined ? `stok ${args.jumlah}` : null,
                args.is_enabled !== undefined ? (args.is_enabled ? 'aktif' : 'nonaktif') : null,
            ].filter(Boolean).join(', ');
            return `Perbarui data alat (ID ${String(args.alat_id || '').slice(0, 8)}...): ${details || 'keterangan'}.`;
        },
        async execute(_user, args) {
            const alatId = assertUuid(args.alat_id, 'alat_id');
            const patch = {};
            if (args.kondisi !== undefined) {
                if (!['baik', 'rusak_ringan', 'rusak_berat', 'maintenance'].includes(args.kondisi)) {
                    throw new AppError('Kondisi alat tidak valid.', 400);
                }
                patch.kondisi = args.kondisi;
            }
            if (args.jumlah !== undefined) patch.jumlah = Math.max(1, Math.round(Number(args.jumlah)));
            if (args.lokasi_penyimpanan !== undefined) patch.lokasi_penyimpanan = String(args.lokasi_penyimpanan).trim().slice(0, 120);
            if (args.keterangan !== undefined) patch.keterangan = String(args.keterangan).trim().slice(0, 500);
            if (typeof args.is_enabled === 'boolean') patch.is_enabled = args.is_enabled;
            const updated = await inventarisService.updateAlat(alatId, patch);
            return { message: `Data alat "${updated.nama}" berhasil diperbarui.` };
        },
    },
    {
        name: 'record_sewa_payment',
        kind: 'write',
        permission: 'staf_alat',
        description: 'Mencatat pembayaran (DP atau pelunasan) untuk transaksi sewa eksternal Staf Alat.',
        parameters: {
            type: 'object',
            required: ['sewa_id', 'amount'],
            properties: {
                sewa_id: { type: 'string', description: 'UUID transaksi sewa dari list_sewa_alat' },
                amount: { type: 'integer', description: 'Nominal pembayaran dalam Rupiah (> 0)' },
                keterangan: { type: 'string', description: 'Catatan pembayaran (opsional)' },
            },
        },
        summarize(args) {
            return `Catat pembayaran sewa Rp${Number(args.amount || 0).toLocaleString('id-ID')} untuk transaksi ${String(args.sewa_id || '').slice(0, 8)}...`;
        },
        async execute(user, args) {
            const sewaId = assertUuid(args.sewa_id, 'sewa_id');
            const amount = Math.trunc(Number(args.amount));
            if (!Number.isFinite(amount) || amount <= 0) {
                throw new AppError('Nominal pembayaran harus lebih dari 0.', 400);
            }
            const res = await staffAlatService.recordSewaPayment(sewaId, {
                amount,
                keterangan: args.keterangan ? String(args.keterangan).trim().slice(0, 300) : null,
            }, user.id);
            return { message: `Pembayaran Rp${amount.toLocaleString('id-ID')} berhasil dicatat ke buku kas.`, result: res };
        },
    },
    {
        name: 'adjust_kas_alat',
        kind: 'write',
        permission: 'staf_alat',
        description: 'Mencatat mutasi kas manual Staf Alat (positif = kas masuk, negatif = kas keluar/pengeluaran operasional).',
        parameters: {
            type: 'object',
            required: ['amount', 'keterangan'],
            properties: {
                amount: { type: 'integer', description: 'Nominal Rupiah (positif untuk pemasukan, negatif untuk pengeluaran)' },
                keterangan: { type: 'string', description: 'Keterangan wajib transaksi kas' },
            },
        },
        summarize(args) {
            const amt = Math.trunc(Number(args.amount || 0));
            return `Catat ${amt >= 0 ? 'pemasukan' : 'pengeluaran'} kas Staf Alat Rp${Math.abs(amt).toLocaleString('id-ID')} (${args.keterangan}).`;
        },
        async execute(user, args) {
            const amount = Math.trunc(Number(args.amount));
            const keterangan = String(args.keterangan || '').trim().slice(0, 300);
            if (!Number.isFinite(amount) || amount === 0) throw new AppError('Nominal kas tidak boleh nol.', 400);
            if (!keterangan) throw new AppError('Keterangan mutasi kas wajib diisi.', 400);
            const res = await staffAlatService.adjustKas({ amount, keterangan }, user.id);
            return { message: `Mutasi kas sebesar Rp${amount.toLocaleString('id-ID')} berhasil dicatat.`, result: res };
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
    {
        name: 'upsert_member_grade',
        kind: 'write',
        permission: 'sdm',
        description: 'Menyimpan atau memperbarui penilaian SDM anggota pada periode YYYY-MM (skor 0-100 otomatis memetakan Grade A-E).',
        parameters: {
            type: 'object',
            required: ['user_id', 'periode', 'skor_teknis'],
            properties: {
                user_id: { type: 'string', description: 'UUID anggota dari list_sdm_summary' },
                periode: { type: 'string', description: 'Periode bulan format YYYY-MM' },
                skor_teknis: { type: 'number', description: 'Skor teknis 0 sampai 100 (otomatis dihitung Grade A-E)' },
                catatan: { type: 'string', description: 'Catatan evaluasi SDM (opsional)' },
            },
        },
        summarize(args) {
            const s = Math.min(100, Math.max(0, Math.round(Number(args.skor_teknis) || 0)));
            return `Simpan nilai SDM periode ${args.periode} untuk anggota (${String(args.user_id || '').slice(0, 8)}...): skor ${s}/100 (Grade ${scoreToGrade(s)}).`;
        },
        async execute(_user, args) {
            const uid = assertUuid(args.user_id, 'user_id');
            const periode = String(args.periode || '').trim();
            if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(periode)) throw new AppError('Format periode harus YYYY-MM.', 400);
            const skor = Math.min(100, Math.max(0, Number(args.skor_teknis)));
            if (!Number.isFinite(skor)) throw new AppError('Skor teknis harus angka 0-100.', 400);
            const saved = await gradingService.upsert({
                user_id: uid,
                periode,
                skor_teknis: skor,
                skor_final: skor,
                grade: scoreToGrade(skor),
                catatan: args.catatan ? String(args.catatan).trim().slice(0, 1000) : null,
            });
            return { message: `Nilai SDM periode ${saved.periode} tersimpan (Skor ${saved.skor_teknis}, Grade ${saved.grade}).`, grade_id: saved.id };
        },
    },
    {
        name: 'publish_grades',
        kind: 'write',
        permission: 'sdm',
        description: 'Mempublikasikan 1 catatan penilaian SDM (grade_id) atau seluruh draft penilaian dalam satu periode (YYYY-MM).',
        parameters: {
            type: 'object',
            properties: {
                grade_id: { type: 'string', description: 'UUID penilaian tunggal (opsional jika memakai periode)' },
                periode: { type: 'string', description: 'Periode YYYY-MM untuk publish semua draft sekaligus' },
            },
        },
        summarize(args) {
            return args.grade_id
                ? `Publish penilaian SDM (ID ${String(args.grade_id).slice(0, 8)}...).`
                : `Publish seluruh draft penilaian SDM untuk periode ${args.periode}.`;
        },
        async execute(user, args) {
            if (args.grade_id) {
                const gid = assertUuid(args.grade_id, 'grade_id');
                const published = await gradingService.publish(gid, user.id);
                return { message: `Penilaian periode ${published.periode} (Grade ${published.grade}) resmi dipublish.` };
            }
            if (args.periode) {
                const res = await gradingService.publishAll(args.periode, user.id);
                return { message: `${res.published_count} draft penilaian periode ${res.periode} berhasil dipublish.` };
            }
            throw new AppError('Sertakan grade_id atau periode YYYY-MM.', 400);
        },
    },
    {
        name: 'process_registration',
        kind: 'write',
        permission: 'admin',
        description: 'Menyetujui (approve -> aktif + NIS otomatis) atau menolak pendaftaran anggota baru yang masih pending.',
        parameters: {
            type: 'object',
            required: ['user_id', 'decision'],
            properties: {
                user_id: { type: 'string', description: 'UUID pendaftar dari list_pending_registrations' },
                decision: { type: 'string', enum: ['approve', 'reject'] },
                reason: { type: 'string', description: 'Alasan penolakan (jika decision=reject)' },
            },
        },
        summarize(args) {
            return `${args.decision === 'approve' ? 'Setujui pendaftaran (+NIS otomatis)' : 'Tolak pendaftaran'} akun ID ${String(args.user_id || '').slice(0, 8)}...`;
        },
        async execute(user, args) {
            const uid = assertUuid(args.user_id, 'user_id');
            if (args.decision === 'approve') {
                const res = await registrationsService.approve(uid, user.id);
                return { message: `Pendaftaran ${res.email} disetujui (NIS: ${res.nomor_induk}).`, nomor_induk: res.nomor_induk };
            }
            await registrationsService.reject(uid, user.id, String(args.reason || '').trim().slice(0, 400) || null);
            return { message: 'Pendaftaran berhasil ditolak.' };
        },
    },
    {
        name: 'manage_divisi',
        kind: 'write',
        permission: 'admin',
        description: 'Membuat divisi baru atau memperbarui nama/deskripsi divisi multimedia.',
        parameters: {
            type: 'object',
            required: ['action', 'nama'],
            properties: {
                action: { type: 'string', enum: ['create', 'update'] },
                divisi_id: { type: 'string', description: 'UUID divisi (wajib jika action=update)' },
                nama: { type: 'string', description: 'Nama divisi' },
                deskripsi: { type: 'string', description: 'Deskripsi divisi (opsional)' },
            },
        },
        summarize(args) {
            return `${args.action === 'create' ? 'Buat divisi baru' : 'Perbarui divisi'} "${args.nama}".`;
        },
        async execute(_user, args) {
            const nama = String(args.nama || '').trim().slice(0, 100);
            const deskripsi = args.deskripsi ? String(args.deskripsi).trim().slice(0, 400) : null;
            if (!nama) throw new AppError('Nama divisi wajib diisi.', 400);
            if (args.action === 'create') {
                const created = await divisiService.create({ nama, deskripsi });
                return { message: `Divisi "${created.nama}" berhasil dibuat.`, divisi_id: created.id };
            }
            const divId = assertUuid(args.divisi_id, 'divisi_id');
            const updated = await divisiService.update(divId, { nama, deskripsi });
            return { message: `Divisi "${updated.nama}" berhasil diperbarui.`, divisi_id: updated.id };
        },
    },
    {
        name: 'manage_user_permission',
        kind: 'write',
        permission: 'admin',
        description: 'Memberikan (grant) atau mencabut (revoke) hak akses dinamis RBAC (ketua_divisi, staf_kantor, staf_alat, sdm, staf_sosmed) pada anggota.',
        parameters: {
            type: 'object',
            required: ['user_id', 'action', 'permission'],
            properties: {
                user_id: { type: 'string', description: 'UUID pengguna dari list_all_users' },
                action: { type: 'string', enum: ['grant', 'revoke'] },
                permission: { type: 'string', enum: DYNAMIC_PERMISSIONS },
                target_id: { type: 'string', description: 'UUID divisi target (opsional untuk ketua_divisi)' },
            },
        },
        summarize(args) {
            return `${args.action === 'grant' ? 'Berikan' : 'Cabut'} izin "${args.permission}" untuk pengguna (${String(args.user_id || '').slice(0, 8)}...).`;
        },
        async execute(user, args) {
            const uid = assertUuid(args.user_id, 'user_id');
            if (!DYNAMIC_PERMISSIONS.includes(args.permission)) {
                throw new AppError(`Permission harus salah satu dari: ${DYNAMIC_PERMISSIONS.join(', ')}`, 400);
            }
            const targetId = args.target_id ? assertUuid(args.target_id, 'target_id') : null;
            if (args.action === 'grant') {
                await rbacService.grantPermission(uid, args.permission, user.id, targetId);
                return { message: `Izin "${args.permission}" berhasil diberikan.` };
            }
            await rbacService.revokePermission(uid, args.permission, targetId, user.id);
            return { message: `Izin "${args.permission}" berhasil dicabut.` };
        },
    },
    {
        name: 'update_user_account',
        kind: 'write',
        permission: 'admin',
        description: 'Memindahkan divisi anggota atau mengubah status akun (active, inactive, banned) oleh Admin.',
        parameters: {
            type: 'object',
            required: ['user_id'],
            properties: {
                user_id: { type: 'string', description: 'UUID pengguna dari list_all_users' },
                divisi_id: { type: 'string', description: 'UUID divisi baru (opsional)' },
                status: { type: 'string', enum: ['active', 'inactive', 'banned'], description: 'Status akun baru (opsional)' },
                reason: { type: 'string', description: 'Alasan perubahan status (opsional)' },
            },
        },
        summarize(args) {
            const parts = [
                args.divisi_id ? 'pindah divisi' : null,
                args.status ? `ubah status -> ${args.status}` : null,
            ].filter(Boolean).join(' & ');
            return `Perbarui akun (${String(args.user_id || '').slice(0, 8)}...): ${parts || 'data akun'}.`;
        },
        async execute(user, args) {
            const uid = assertUuid(args.user_id, 'user_id');
            const msgs = [];
            if (args.divisi_id !== undefined) {
                const divId = args.divisi_id ? assertUuid(args.divisi_id, 'divisi_id') : null;
                await usersService.update(uid, { divisi_id: divId });
                msgs.push('divisi diperbarui');
            }
            if (args.status !== undefined) {
                if (!['active', 'inactive', 'banned'].includes(args.status)) {
                    throw new AppError('Status akun harus active, inactive, atau banned.', 400);
                }
                await usersService.updateStatus(uid, { status: args.status, reason: args.reason || null }, user.id);
                msgs.push(`status diubah ke ${args.status}`);
            }
            if (msgs.length === 0) throw new AppError('Tentukan divisi_id atau status yang akan diubah.', 400);
            return { message: `Akun pengguna berhasil diperbarui (${msgs.join(', ')}).` };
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
