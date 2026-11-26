import { supabaseAdmin } from '../../config/supabase.js';
import { logger } from '../../shared/logger.js';
import { NotificationService } from '../../modules/notifications/notifications.service.js';
import { AppError, ConflictError, NotFoundError } from '../../shared/errors.js';

const notificationService = new NotificationService();

export class TasksService {
    async list({ offset, limit, status, assignedTo, divisiId, createdBy, search, scheduled }) {
        let query = supabaseAdmin
            .from('tasks')
            .select('*, assigned_user:assigned_to(id, full_name), creator:created_by(id, full_name), divisi:divisi_id(id, nama)', { count: 'exact' });

        if (status) {
            const statusMap = { 'in progress': 'in_progress' };
            const statuses = status.split(',').map(s => statusMap[s.trim().toLowerCase()] || s.trim().toLowerCase());
            if (statuses.length === 1) {
                query = query.eq('status', statuses[0]);
            } else {
                query = query.in('status', statuses);
            }
        }
        if (assignedTo) query = query.eq('assigned_to', assignedTo);
        if (search) query = query.ilike('judul', `%${search}%`);
        if (scheduled === 'upcoming') query = query.gt('scheduled_at', new Date().toISOString());

        if (divisiId) {
            if (Array.isArray(divisiId)) query = query.in('divisi_id', divisiId);
            else query = query.eq('divisi_id', divisiId);
        }

        if (createdBy) query = query.eq('created_by', createdBy);

        const { data, count, error } = await query
            .order('created_at', { ascending: false })
            .range(offset, offset + limit - 1);
        if (error) throw error;
        return { data, total: count };
    }

    async getById(id) {
        const { data, error } = await supabaseAdmin
            .from('tasks')
            .select('*, assigned_user:assigned_to(id, full_name, email), creator:created_by(id, full_name), divisi:divisi_id(id, nama)')
            .eq('id', id)
            .single();
        if (error?.code === 'PGRST116') throw new NotFoundError('Task');
        if (error) throw error;
        return data;
    }

    async getAssignee(id) {
        const { data, error } = await supabaseAdmin
            .from('profiles')
            .select('id, divisi_id')
            .eq('id', id)
            .maybeSingle();
        if (error) throw error;
        if (!data) throw new NotFoundError('Pengguna penerima');
        return data;
    }

    async create(taskData) {
        const { data, error } = await supabaseAdmin.from('tasks').insert(taskData).select().single();
        if (error) throw error;

        if (data.assigned_to) {
            try {
                await notificationService.create({
                    userId: data.assigned_to,
                    title: 'Tugas Baru Didelegasikan',
                    message: `Ketua memberikan tugas baru: "${data.judul}". Silakan cek Papan Tugas.`,
                    type: 'info',
                    link: '/dashboard/tasks'
                });
            } catch (notifErr) {
                logger.error({ notifErr }, 'Failed to send task delegation notification');
            }
        }

        logger.info({ taskId: data.id }, 'Task created');
        return data;
    }

    async updateStatus(id, status, userId) {
        const currentTask = await this.getById(id);
        if (status === 'done') {
            const { data: completed, error } = await supabaseAdmin.rpc('complete_task_and_credit_points', {
                p_task_id: id,
            });
            if (error) {
                logger.error({ err: error, taskId: id }, 'Atomic task completion failed');
                throw new AppError('Tugas gagal diselesaikan. Tidak ada poin yang ditambahkan; silakan coba kembali.', 500);
            }

            const result = Array.isArray(completed) ? completed[0] : completed;
            if (!result) {
                throw new ConflictError('Task tidak lagi dalam tahap review atau belum memiliki penerima.');
            }

            const data = {
                id: result.task_id,
                judul: result.task_title,
                assigned_to: result.assignee_id,
                poin: result.awarded_points,
                status: result.task_status,
                completed_at: result.finished_at,
                updated_at: result.task_updated_at,
                assigned_user: currentTask.assigned_user,
            };

            try {
                await notificationService.create({
                    userId: data.assigned_to,
                    title: 'Tugas Diverifikasi',
                    message: `Kerja bagus! Tugas "${data.judul}" telah disetujui. Kamu mendapatkan poin XP.`,
                    type: 'success',
                    link: '/dashboard/tasks'
                });
            } catch (err) {
                logger.error({ err, taskId: id, userId: data.assigned_to }, 'Failed to send task completion notification');
            }

            logger.info({ taskId: id, status, userId, points: data.poin }, 'Task status updated and points credited');
            return data;
        }

        const update = { status, updated_at: new Date().toISOString() };
        if (status === 'in_progress' && !currentTask.assigned_to) update.assigned_to = userId;
        if (status === 'in_progress' && currentTask.status === 'review') update.completed_at = null;

        let query = supabaseAdmin
            .from('tasks')
            .update(update)
            .eq('id', id)
            .eq('status', currentTask.status);
        if (status === 'in_progress' && !currentTask.assigned_to) {
            query = query.is('assigned_to', null);
        }

        const { data, error } = await query
            .select('*, assigned_user:assigned_to(full_name)')
            .maybeSingle();
        if (error) throw error;
        if (!data) throw new ConflictError('Status tugas berubah bersamaan. Muat ulang lalu coba kembali.');

        logger.info({ taskId: id, status, userId }, 'Task status updated');
        return data;
    }

    async update(id, updateData) {
        const { data, error } = await supabaseAdmin
            .from('tasks')
            .update({ ...updateData, updated_at: new Date().toISOString() })
            .eq('id', id).select().single();
        if (error) throw error;
        return data;
    }

    async delete(id) {
        const { error } = await supabaseAdmin.from('tasks').delete().eq('id', id);
        if (error) throw error;
        return true;
    }

    async submitEvidence(id, evidenceUrl, userId, evidenceFileUrl) {
        const updateData = { status: 'review', updated_at: new Date().toISOString() };
        if (evidenceFileUrl) {
            updateData.evidence_url = evidenceFileUrl;
        } else if (evidenceUrl) {
            updateData.evidence_url = evidenceUrl;
        }
        const { data, error } = await supabaseAdmin
            .from('tasks')
            .update(updateData)
            .eq('id', id)
            .eq('assigned_to', userId)
            .eq('status', 'in_progress')
            .select('*, assigned_user:assigned_to(full_name)')
            .maybeSingle();
        if (error) throw error;
        if (!data) throw new ConflictError('Tugas tidak sedang dikerjakan oleh Anda atau sudah berubah status.');
        return data;
    }
}
