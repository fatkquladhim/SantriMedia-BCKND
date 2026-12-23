import { supabaseAdmin } from '../../config/supabase.js';
import { logger } from '../../shared/logger.js';
import { NotificationService } from '../../modules/notifications/notifications.service.js';
import { DriveService, extractGoogleDriveFileId } from '../drive/drive.service.js';
import { AppError, ConflictError, NotFoundError } from '../../shared/errors.js';

const notificationService = new NotificationService();
const driveService = new DriveService();

export class TasksService {
    async list({ offset, limit, status, assignedTo, divisiId, createdBy, search, scheduled }) {
        let query = supabaseAdmin
            .from('tasks')
            .select('*, assigned_user:assigned_to(id, full_name, avatar_url), creator:created_by(id, full_name, avatar_url), divisi:divisi_id(id, nama)', { count: 'exact' });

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
            .select('*, assigned_user:assigned_to(id, full_name, email, avatar_url), creator:created_by(id, full_name, avatar_url), divisi:divisi_id(id, nama)')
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

        const { data: permissions, error: permError } = await supabaseAdmin
            .from('user_permissions')
            .select('permission, target_id')
            .eq('user_id', id);
        if (permError) throw permError;

        return { ...data, permissions: permissions || [] };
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

    async updateStatus(id, status, userId, revisionNote = null) {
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

            const finalFileId = currentTask.evidence_file_id || extractGoogleDriveFileId(currentTask.evidence_url);
            if (finalFileId && data.assigned_to) {
                await driveService.shareFilePublicly(data.assigned_to, finalFileId);
            }

            if (Number(currentTask.evidence_version || 0) > 1) {
                try {
                    await supabaseAdmin
                        .from('task_comments')
                        .update({
                            attachment_archived: true,
                            attachment_url: null,
                            attachment_file_id: null,
                        })
                        .eq('task_id', id)
                        .lt('attachment_version', Number(currentTask.evidence_version));
                } catch (archiveErr) {
                    logger.warn({ err: archiveErr, taskId: id }, 'Failed to archive old draft comment links');
                }
            }

            await this._insertSystemComment({
                taskId: id,
                authorId: userId,
                commentType: 'approval',
                body: `Hasil final versi #${Math.max(1, Number(currentTask.evidence_version || 1))} telah disetujui (ACC) dan ditambahkan ke portofolio.`,
            });

            try {
                await notificationService.create({
                    userId: data.assigned_to,
                    title: 'Tugas Diverifikasi',
                    message: `Kerja bagus! Tugas "${data.judul}" telah disetujui dan masuk ke Portofolio Anda (+${data.poin} XP).`,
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

        const trimmedNote = typeof revisionNote === 'string' ? revisionNote.trim() : '';
        if (status === 'in_progress' && currentTask.status === 'review' && trimmedNote) {
            await this._insertSystemComment({
                taskId: id,
                authorId: userId,
                commentType: 'revision',
                body: trimmedNote,
            });
            if (currentTask.assigned_to && currentTask.assigned_to !== userId) {
                try {
                    await notificationService.create({
                        userId: currentTask.assigned_to,
                        title: `Perlu Revisi: "${currentTask.judul}"`,
                        message: trimmedNote,
                        type: 'warning',
                        link: '/dashboard/tasks',
                    });
                } catch (notifErr) {
                    logger.error({ notifErr, taskId: id }, 'Failed to send task revision notification');
                }
            }
        }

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

    async submitEvidence(id, userId, payload = {}) {
        const {
            evidenceUrl,
            evidenceFileId,
            evidenceMimeType,
            evidenceName,
            evidenceNote,
            evidenceType,
            showInPortfolio,
            currentTask,
        } = payload;

        const resolvedFileId = evidenceFileId || extractGoogleDriveFileId(evidenceUrl) || null;
        if (resolvedFileId) {
            await driveService.shareFilePublicly(userId, resolvedFileId);
        }

        const nextVersion = Number(currentTask?.evidence_version || 0) + 1;
        const trimmedNote = typeof evidenceNote === 'string' && evidenceNote.trim() ? evidenceNote.trim() : null;

        const updateData = {
            status: 'review',
            updated_at: new Date().toISOString(),
            evidence_url: evidenceUrl,
            evidence_file_id: resolvedFileId,
            evidence_mime_type: evidenceMimeType || null,
            evidence_version: nextVersion,
            evidence_note: trimmedNote,
            evidence_type: evidenceType || null,
            show_in_portfolio: showInPortfolio !== false,
        };

        const { data, error } = await supabaseAdmin
            .from('tasks')
            .update(updateData)
            .eq('id', id)
            .eq('assigned_to', userId)
            .eq('status', 'in_progress')
            .select('*, assigned_user:assigned_to(id, full_name), creator:created_by(id, full_name)')
            .maybeSingle();
        if (error) throw error;
        if (!data) throw new ConflictError('Tugas tidak sedang dikerjakan oleh Anda atau sudah berubah status.');

        const commentBody = trimmedNote
            || (evidenceName ? `Menyerahkan hasil versi #${nextVersion}: ${evidenceName}` : `Menyerahkan hasil versi #${nextVersion}`);

        await this._insertSystemComment({
            taskId: id,
            authorId: userId,
            commentType: 'submission',
            body: commentBody,
            attachmentUrl: evidenceUrl,
            attachmentFileId: resolvedFileId,
            attachmentName: evidenceName || null,
            attachmentVersion: nextVersion,
        });

        const recipientId = currentTask?.created_by || data.created_by;
        if (recipientId && recipientId !== userId) {
            try {
                await notificationService.create({
                    userId: recipientId,
                    title: nextVersion > 1 ? `Revisi #${nextVersion} Siap Direview` : 'Tugas Siap Direview',
                    message: `${data.assigned_user?.full_name || 'Anggota'} menyerahkan versi #${nextVersion} untuk "${data.judul}".`,
                    type: 'info',
                    link: '/dashboard/tasks',
                });
            } catch (notifErr) {
                logger.error({ notifErr, taskId: id }, 'Failed to send task submission notification');
            }
        }
        return data;
    }

    async listComments(taskId) {
        const { data, error } = await supabaseAdmin
            .from('task_comments')
            .select('*')
            .eq('task_id', taskId)
            .order('created_at', { ascending: true });
        if (error) throw error;
        return data || [];
    }

    async createComment({ task, author, body, commentType = 'comment' }) {
        const authorName = await this._resolveAuthorName(author.id, author.full_name);
        const { data, error } = await supabaseAdmin
            .from('task_comments')
            .insert({
                task_id: task.id,
                author_id: author.id,
                author_name: authorName,
                comment_type: commentType,
                body: body.trim(),
            })
            .select()
            .single();
        if (error) throw error;

        const targetId = author.id === task.assigned_to ? task.created_by : task.assigned_to;
        if (targetId && targetId !== author.id) {
            try {
                await notificationService.create({
                    userId: targetId,
                    title: `Diskusi Tugas: "${task.judul}"`,
                    message: `${authorName}: ${body.trim().slice(0, 120)}`,
                    type: commentType === 'revision' ? 'warning' : 'info',
                    link: '/dashboard/tasks',
                });
            } catch (notifErr) {
                logger.error({ notifErr, taskId: task.id }, 'Failed to send task comment notification');
            }
        }
        return data;
    }

    async _resolveAuthorName(userId, fallbackName) {
        if (fallbackName) return fallbackName;
        const { data } = await supabaseAdmin
            .from('profiles')
            .select('full_name')
            .eq('id', userId)
            .maybeSingle();
        return data?.full_name || 'Pengguna';
    }

    async _insertSystemComment({
        taskId,
        authorId,
        commentType,
        body,
        attachmentUrl = null,
        attachmentFileId = null,
        attachmentName = null,
        attachmentVersion = null,
    }) {
        try {
            const authorName = await this._resolveAuthorName(authorId);
            await supabaseAdmin.from('task_comments').insert({
                task_id: taskId,
                author_id: authorId,
                author_name: authorName,
                comment_type: commentType,
                body,
                attachment_url: attachmentUrl,
                attachment_file_id: attachmentFileId,
                attachment_name: attachmentName,
                attachment_version: attachmentVersion,
            });
        } catch (err) {
            logger.error({ err, taskId, commentType }, 'Failed to insert task comment');
        }
    }
}
