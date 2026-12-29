import { supabaseAdmin } from '../../config/supabase.js';
import { logger } from '../../shared/logger.js';
import { scoreToGrade } from '../../shared/gradingUtils.js';
import { AppError } from '../../shared/errors.js';

const PERIODE_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function nextMonthIso(periode) {
    const [year, month] = periode.split('-').map(Number);
    const nextM = month === 12 ? 1 : month + 1;
    const nextY = month === 12 ? year + 1 : year;
    return `${nextY}-${String(nextM).padStart(2, '0')}-01T00:00:00.000Z`;
}

export class GradingService {
    async list({ offset, limit, periode, isPublished }) {
        let query = supabaseAdmin.from('grade_history')
            .select('*, user:user_id(id, full_name, nomor_induk, avatar_url), publisher:published_by(id, full_name)', { count: 'exact' });
        if (periode) query = query.eq('periode', periode);
        if (isPublished !== undefined) query = query.eq('is_published', isPublished);
        const { data, count, error } = await query.order('created_at', { ascending: false }).range(offset, offset + limit - 1);
        if (error) throw error;
        return { data, total: count };
    }

    async getSummary({ periode, divisiId = null, status = null, grade = null, search = null, page = 1, limit = 20 }) {
        const targetPeriode = String(periode || new Date().toISOString().slice(0, 7)).trim();
        if (!PERIODE_RE.test(targetPeriode)) {
            throw new AppError('Format periode harus YYYY-MM.', 400);
        }
        const fromIso = `${targetPeriode}-01T00:00:00.000Z`;
        const toIso = nextMonthIso(targetPeriode);

        const [membersRes, periodGradesRes, periodTasksRes] = await Promise.all([
            supabaseAdmin
                .from('profiles')
                .select('id, full_name, email, nomor_induk, avatar_url, last_seen_at, total_poin, divisi_id, divisi:divisi_id(id, nama)')
                .eq('status', 'active')
                .eq('base_role', 'user')
                .order('full_name', { ascending: true })
                .limit(1000),
            supabaseAdmin
                .from('grade_history')
                .select('*')
                .eq('periode', targetPeriode)
                .limit(1000),
            supabaseAdmin
                .from('tasks')
                .select('assigned_to, status, poin, awarded_points, deadline, completed_at')
                .eq('status', 'done')
                .gte('completed_at', fromIso)
                .lt('completed_at', toIso)
                .not('assigned_to', 'is', null)
                .limit(5000),
        ]);

        if (membersRes.error) throw membersRes.error;
        if (periodGradesRes.error) throw periodGradesRes.error;
        if (periodTasksRes.error) throw periodTasksRes.error;

        const gradeByUser = new Map((periodGradesRes.data || []).map((g) => [g.user_id, g]));
        const taskStats = new Map();
        for (const t of periodTasksRes.data || []) {
            const cur = taskStats.get(t.assigned_to) || { done: 0, onTime: 0, points: 0, scoreSum: 0 };
            const pts = Number(t.awarded_points ?? t.poin ?? 0);
            cur.done += 1;
            cur.points += pts;
            cur.scoreSum += Math.min(100, Math.max(1, pts));
            if (!t.deadline || (t.completed_at && new Date(t.completed_at) <= new Date(t.deadline))) {
                cur.onTime += 1;
            }
            taskStats.set(t.assigned_to, cur);
        }

        const allRows = (membersRes.data || []).map((u) => {
            const g = gradeByUser.get(u.id) || null;
            const ts = taskStats.get(u.id) || { done: 0, onTime: 0, points: 0, scoreSum: 0 };
            const avgTaskScore = ts.done > 0 ? Math.round(ts.scoreSum / ts.done) : null;
            const onTimeRate = ts.done > 0 ? Math.round((ts.onTime / ts.done) * 100) : null;
            return {
                user: u,
                grade_record: g,
                metrics: {
                    tasks_done: ts.done,
                    period_points: ts.points,
                    avg_task_score: avgTaskScore,
                    on_time_rate: onTimeRate,
                    suggested_grade: avgTaskScore !== null ? scoreToGrade(avgTaskScore) : null,
                },
                eval_status: !g ? 'ungraded' : (g.is_published ? 'published' : 'draft'),
            };
        });

        // Summary KPIs across full active cohort for selected periode
        const gradedRows = allRows.filter((r) => r.grade_record);
        const scoredValues = gradedRows
            .map((r) => Number(r.grade_record.skor_teknis))
            .filter((n) => Number.isFinite(n));
        const stats = {
            periode: targetPeriode,
            total_members: allRows.length,
            graded_count: gradedRows.length,
            ungraded_count: allRows.length - gradedRows.length,
            unpublished_count: gradedRows.filter((r) => !r.grade_record.is_published).length,
            avg_score: scoredValues.length > 0 ? Math.round(scoredValues.reduce((a, b) => a + b, 0) / scoredValues.length) : null,
        };

        let filtered = allRows;
        if (divisiId) filtered = filtered.filter((r) => r.user.divisi_id === divisiId);
        if (status && ['ungraded', 'draft', 'published'].includes(status)) {
            filtered = filtered.filter((r) => r.eval_status === status);
        }
        if (grade) {
            const g = String(grade).toUpperCase();
            filtered = filtered.filter((r) => r.grade_record?.grade === g);
        }
        if (search && String(search).trim()) {
            const q = String(search).trim().toLowerCase();
            filtered = filtered.filter((r) =>
                (r.user.full_name || '').toLowerCase().includes(q)
                || (r.user.email || '').toLowerCase().includes(q)
                || (r.user.nomor_induk || '').toLowerCase().includes(q)
            );
        }

        const total = filtered.length;
        const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
        const safePage = Math.max(Number(page) || 1, 1);
        const offset = (safePage - 1) * safeLimit;

        return {
            stats,
            items: filtered.slice(offset, offset + safeLimit),
            pagination: {
                page: safePage,
                limit: safeLimit,
                total,
                totalPages: Math.max(1, Math.ceil(total / safeLimit)),
            },
        };
    }

    async getByUser(userId, periode, { onlyPublished = false } = {}) {
        let query = supabaseAdmin.from('grade_history').select('*').eq('user_id', userId);
        if (periode) query = query.eq('periode', periode);
        if (onlyPublished) query = query.eq('is_published', true);
        const { data, error } = await query.order('periode', { ascending: false }).limit(100);
        if (error) throw error;
        return data;
    }

    async upsert(gradeData) {
        const payload = { ...gradeData };
        const numericScore = payload.skor_final ?? payload.skor_teknis;
        if (numericScore !== undefined && numericScore !== null && numericScore !== '') {
            const clamped = Math.min(100, Math.max(0, Number(numericScore)));
            payload.skor_teknis = payload.skor_teknis !== undefined && payload.skor_teknis !== null
                ? Math.min(100, Math.max(0, Number(payload.skor_teknis)))
                : clamped;
            payload.skor_final = clamped;
            payload.grade = scoreToGrade(clamped);
        }
        const { data, error } = await supabaseAdmin.from('grade_history')
            .upsert(payload, { onConflict: 'user_id,periode' }).select().single();
        if (error) throw error;
        logger.info({ gradeId: data.id, grade: data.grade }, 'Grade upserted');
        return data;
    }

    async publish(id, publishedBy) {
        const { data, error } = await supabaseAdmin.from('grade_history')
            .update({ is_published: true, published_by: publishedBy, published_at: new Date().toISOString() })
            .eq('id', id).select().single();
        if (error) throw error;
        logger.info({ gradeId: id }, 'Grade published');
        return data;
    }

    async publishAll(periode, publishedBy) {
        const targetPeriode = String(periode || '').trim();
        if (!PERIODE_RE.test(targetPeriode)) {
            throw new AppError('Format periode harus YYYY-MM.', 400);
        }
        const { data, error } = await supabaseAdmin
            .from('grade_history')
            .update({
                is_published: true,
                published_by: publishedBy,
                published_at: new Date().toISOString(),
            })
            .eq('periode', targetPeriode)
            .eq('is_published', false)
            .select('id');
        if (error) throw error;
        logger.info({ periode: targetPeriode, count: data?.length || 0 }, 'Bulk grades published');
        return { periode: targetPeriode, published_count: data?.length || 0 };
    }
}
