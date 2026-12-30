import { supabaseAdmin } from '../../config/supabase.js';
import { logger } from '../../shared/logger.js';
import { NotificationService } from '../../modules/notifications/notifications.service.js';
import { DriveService, extractGoogleDriveFileId } from '../drive/drive.service.js';
import { AppError, ConflictError, NotFoundError } from '../../shared/errors.js';
import { sanitizePostgrestFilter } from '../../shared/sanitize.js';

const notificationService = new NotificationService();
const driveService = new DriveService();

export class TasksService {
    async list({ offset, limit, status, assignedTo, divisiId, createdBy, search, scheduled, calendarFrom, calendarTo }) {
        let query = supabaseAdmin
            .from('tasks')
            .select('*, assigned_user:assigned_to(id, full_name, avatar_url, last_seen_at), creator:created_by(id, full_name, avatar_url, last_seen_at), divisi:divisi_id(id, nama)', { count: 'exact' });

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
        if (search) {
            const safeSearch = sanitizePostgrestFilter(search);
            if (safeSearch) query = query.ilike('judul', `%${safeSearch}%`);
        }
        if (scheduled === 'upcoming') query = query.gt('scheduled_at', new Date().toISOString());
        if (calendarFrom && calendarTo) {
            const fromMs = Date.parse(String(calendarFrom));
            const toMs = Date.parse(String(calendarTo));
            if (!Number.isNaN(fromMs) && !Number.isNaN(toMs)) {
                const fromIso = new Date(fromMs).toISOString();
                const toIso = new Date(toMs).toISOString();
                query = query.or(
                    `and(scheduled_at.gte.${fromIso},scheduled_at.lte.${toIso}),and(deadline.gte.${fromIso},deadline.lte.${toIso})`
                );
            }
        }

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

    async listCompletedGallery({ offset, limit, divisiId, evidenceType, socialMediaStatus, search }) {
        let query = supabaseAdmin
            .from('tasks')
            .select(
                'id, judul, deskripsi, poin, awarded_points, grade, point_note, evidence_url, evidence_file_id, evidence_mime_type, evidence_note, evidence_type, show_in_portfolio, completed_at, updated_at, social_media_status, social_media_url, social_media_platform, social_media_scheduled_at, social_media_published_at, assigned_to, assigned_name, assigned_user:assigned_to(id, full_name, avatar_url, nomor_induk), divisi:divisi_id(id, nama), publisher:social_media_published_by(id, full_name)',
                { count: 'exact' }
            )
            .eq('status', 'done')
            .not('evidence_url', 'is', null);

        if (divisiId) query = query.eq('divisi_id', divisiId);
        if (evidenceType) query = query.eq('evidence_type', evidenceType);
        if (socialMediaStatus) query = query.eq('social_media_status', socialMediaStatus);
        if (search) {
            const safeSearch = sanitizePostgrestFilter(search);
            if (safeSearch) query = query.ilike('judul', `%${safeSearch}%`);
        }

        const { data, count, error } = await query
            .order('completed_at', { ascending: false, nullsFirst: false })
            .range(offset, offset + limit - 1);
        if (error) throw error;
        return { data: data || [], total: count || 0 };
    }

    async updateSocialMedia(id, { status, url, platform, scheduledAt }, userId) {
        const task = await this.getById(id);
        if (task.status !== 'done') {
            throw new ConflictError('Hanya tugas yang sudah selesai (ACC) yang dapat diperbarui status publikasi sosmednya.');
        }

        const publishedAt = status === 'sudah_tayang'
            ? (task.social_media_published_at || new Date().toISOString())
            : null;

        const { data, error } = await supabaseAdmin
            .from('tasks')
            .update({
                social_media_status: status,
                social_media_url: url || null,
                social_media_platform: platform || null,
                social_media_scheduled_at: status === 'terjadwal' ? (scheduledAt || null) : (scheduledAt || task.social_media_scheduled_at || null),
                social_media_published_at: publishedAt,
                social_media_published_by: userId,
                updated_at: new Date().toISOString(),
            })
            .eq('id', id)
            .select('*, assigned_user:assigned_to(id, full_name, avatar_url, nomor_induk), divisi:divisi_id(id, nama)')
            .single();
        if (error) throw error;

        if (status === 'sudah_tayang' && task.assigned_to && task.assigned_to !== userId) {
            try {
                await notificationService.create({
                    userId: task.assigned_to,
                    title: 'Karya Tayang di Sosmed',
                    message: `Karya "${task.judul}" telah dipublikasikan oleh tim sosmed.`,
                    type: 'success',
                    link: '/dashboard/karya',
                });
            } catch (notifErr) {
                logger.error({ notifErr, taskId: id }, 'Failed to send sosmed publish notification');
            }
        }

        return data;
    }

    async getById(id) {
        const { data, error } = await supabaseAdmin
            .from('tasks')
            .select('*, assigned_user:assigned_to(id, full_name, email, avatar_url, last_seen_at), creator:created_by(id, full_name, avatar_url, last_seen_at), divisi:divisi_id(id, nama)')
            .eq('id', id)
            .single();
        if (error?.code === 'PGRST116') throw new NotFoundError('Task');
        if (error) throw error;
        return data;
    }

    async getAssignee(id) {
        const { data, error } = await supabaseAdmin
            .from('profiles')
            .select('id, divisi_id, base_role')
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
                    link: `/dashboard/tasks/${data.id}`
                });
            } catch (notifErr) {
                logger.error({ notifErr }, 'Failed to send task delegation notification');
            }
        }

        logger.info({ taskId: data.id }, 'Task created');
        return data;
    }

    async updateStatus(id, status, userId, revisionNote = null, revisionAttachment = null, awardedPoints = null) {
        const currentTask = await this.getById(id);
        if (status === 'done') {
            const parsedScore = awardedPoints !== null && awardedPoints !== undefined && awardedPoints !== ''
                ? Math.min(100, Math.max(1, Math.round(Number(awardedPoints))))
                : null;
            const rpcArgs = parsedScore !== null ? { p_task_id: id, p_score: parsedScore } : { p_task_id: id };
            const { data: completed, error } = await supabaseAdmin.rpc('complete_task_and_credit_points', rpcArgs);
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
                awarded_points: result.awarded_points,
                grade: result.task_grade || null,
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

            const scoreSummary = data.grade
                ? `Grade ${data.grade} (+${data.poin} Poin)`
                : (data.poin > 0 ? `+${data.poin} Poin` : 'Selesai');

            await this._insertSystemComment({
                taskId: id,
                authorId: userId,
                commentType: 'approval',
                body: `Hasil final versi #${Math.max(1, Number(currentTask.evidence_version || 1))} telah disetujui (ACC) dan ditambahkan ke portofolio (${scoreSummary}).`,
            });

            try {
                await notificationService.create({
                    userId: data.assigned_to,
                    title: 'Tugas Diverifikasi',
                    message: `Kerja bagus! Tugas "${data.judul}" telah disetujui dan masuk ke Portofolio Anda (${scoreSummary}).`,
                    type: 'success',
                    link: `/dashboard/tasks/${id}`
                });
            } catch (err) {
                logger.error({ err, taskId: id, userId: data.assigned_to }, 'Failed to send task completion notification');
            }

            logger.info({ taskId: id, status, userId, points: data.poin, grade: data.grade }, 'Task status updated and points credited');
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
        if (status === 'in_progress' && currentTask.status === 'review' && (trimmedNote || revisionAttachment?.url)) {
            await this._insertSystemComment({
                taskId: id,
                authorId: userId,
                commentType: 'revision',
                body: trimmedNote || 'Mohon periksa lampiran screenshot revisi.',
                attachmentUrl: revisionAttachment?.url || null,
                attachmentStoragePath: revisionAttachment?.storagePath || null,
                attachmentName: revisionAttachment?.url ? 'Screenshot revisi' : null,
            });
            if (currentTask.assigned_to && currentTask.assigned_to !== userId) {
                try {
                    await notificationService.create({
                        userId: currentTask.assigned_to,
                        title: `Perlu Revisi: "${currentTask.judul}"`,
                        message: trimmedNote || 'Ada catatan dan screenshot revisi baru.',
                        type: 'warning',
                        link: `/dashboard/tasks/${id}`,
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
                    link: `/dashboard/tasks/${id}`,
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
            .select('*, author:author_id(avatar_url)')
            .eq('task_id', taskId)
            .order('created_at', { ascending: true });
        if (error) throw error;
        return data || [];
    }

    async createComment({
        task,
        author,
        body,
        commentType = 'comment',
        attachmentUrl = null,
        attachmentStoragePath = null,
        attachmentName = null,
    }) {
        const authorName = await this._resolveAuthorName(author.id, author.full_name);
        const { data, error } = await supabaseAdmin
            .from('task_comments')
            .insert({
                task_id: task.id,
                author_id: author.id,
                author_name: authorName,
                comment_type: commentType,
                body: body.trim(),
                attachment_url: attachmentUrl,
                attachment_storage_path: attachmentStoragePath,
                attachment_name: attachmentName,
            })
            .select('*, author:author_id(avatar_url)')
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
                    link: `/dashboard/tasks/${task.id}`,
                });
            } catch (notifErr) {
                logger.error({ notifErr, taskId: task.id }, 'Failed to send task comment notification');
            }
        }
        return data;
    }

    async _purgeTaskRevisionImages(taskId) {
        try {
            const { data: rows, error } = await supabaseAdmin
                .from('task_comments')
                .select('id, attachment_storage_path')
                .eq('task_id', taskId)
                .not('attachment_storage_path', 'is', null);
            if (error || !rows || rows.length === 0) return 0;

            const paths = rows.map(r => r.attachment_storage_path).filter(Boolean);
            const ids = rows.map(r => r.id);

            if (paths.length > 0) {
                const { error: rmErr } = await supabaseAdmin.storage.from('task-revisions').remove(paths);
                if (rmErr) logger.warn({ err: rmErr, taskId }, 'Failed to remove revision images from storage');
            }

            await supabaseAdmin
                .from('task_comments')
                .update({
                    attachment_archived: true,
                    attachment_url: null,
                    attachment_storage_path: null,
                })
                .in('id', ids);

            return paths.length;
        } catch (err) {
            logger.warn({ err, taskId }, 'Revision image auto-purge failed');
            return 0;
        }
    }

    async purgeExpiredRevisionImages(daysOld = 14) {
        const cutoff = new Date(Date.now() - daysOld * 24 * 60 * 60 * 1000).toISOString();
        const { data: rows, error } = await supabaseAdmin
            .from('task_comments')
            .select('id, attachment_storage_path')
            .not('attachment_storage_path', 'is', null)
            .lt('created_at', cutoff)
            .limit(500);
        if (error) throw error;
        if (!rows || rows.length === 0) return { purged: 0 };

        const paths = rows.map(r => r.attachment_storage_path).filter(Boolean);
        const ids = rows.map(r => r.id);

        if (paths.length > 0) {
            const { error: rmErr } = await supabaseAdmin.storage.from('task-revisions').remove(paths);
            if (rmErr) logger.warn({ err: rmErr, count: paths.length }, 'Failed to remove expired revision images');
        }

        const { error: updErr } = await supabaseAdmin
            .from('task_comments')
            .update({
                attachment_archived: true,
                attachment_url: null,
                attachment_storage_path: null,
            })
            .in('id', ids);
        if (updErr) throw updErr;

        logger.info({ purged: paths.length, daysOld }, 'Expired revision images purged');
        return { purged: paths.length };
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
        attachmentStoragePath = null,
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
                attachment_storage_path: attachmentStoragePath,
                attachment_name: attachmentName,
                attachment_version: attachmentVersion,
            });
        } catch (err) {
            logger.error({ err, taskId, commentType }, 'Failed to insert task comment');
        }
    }
}
