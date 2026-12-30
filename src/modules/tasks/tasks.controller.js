import { TasksService } from './tasks.service.js';
import { ApiResponse } from '../../shared/apiResponse.js';
import { parsePagination } from '../../shared/pagination.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../../shared/errors.js';
import { canViewTask, hasTaskDivisionPermission, isAssignableTaskMember, isTaskAssigneeInDivision, isUserTaskAssignee } from './taskAccess.js';

const tasksService = new TasksService();

function isFutureScheduled(task) {
    if (!task?.scheduled_at) return false;
    const startMs = Date.parse(task.scheduled_at);
    return !Number.isNaN(startMs) && startMs > Date.now();
}

function formatScheduleDate(iso) {
    return new Date(iso).toLocaleDateString('id-ID', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
    });
}

function sanitizeRevisionPath(taskId, rawPath) {
    if (typeof rawPath !== 'string' || !rawPath.trim()) return null;
    const trimmed = rawPath.trim();
    const expectedPrefix = `revisions/${taskId}/`;
    if (!trimmed.startsWith(expectedPrefix)) return null;
    const filename = trimmed.slice(expectedPrefix.length);
    return /^[a-zA-Z0-9._-]+$/.test(filename) ? trimmed : null;
}

export const listGallery = async (req, res, next) => {
    try {
        const { page, limit, offset } = parsePagination(req.query);
        const { search, divisi_id, evidence_type, social_media_status } = req.query;
        const { data, total } = await tasksService.listCompletedGallery({
            offset,
            limit,
            search,
            divisiId: divisi_id,
            evidenceType: evidence_type,
            socialMediaStatus: social_media_status,
        });
        return ApiResponse.paginated(res, data, { page, limit, total });
    } catch (err) { next(err); }
};

export const updateSocialMedia = async (req, res, next) => {
    try {
        const data = await tasksService.updateSocialMedia(
            req.params.id,
            {
                status: req.body.social_media_status,
                url: req.body.social_media_url || null,
                platform: req.body.social_media_platform || null,
                scheduledAt: req.body.social_media_scheduled_at || null,
            },
            req.user.id
        );
        return ApiResponse.success(res, data, 'Status publikasi sosmed diperbarui');
    } catch (err) { next(err); }
};

export const list = async (req, res, next) => {
    try {
        const { page, limit, offset } = parsePagination(req.query);
        const { status, search, scheduled, calendar_from, calendar_to } = req.query;
        let { assigned_to, divisi_id } = req.query;

        // STRICT PERMISSION FILTERING
        if (req.user.base_role !== 'admin') {
            const scopedDivisiIds = req.user.permissions
                ?.filter(p => p.permission === 'ketua_divisi' && p.target_id)
                .map(p => p.target_id) || [];
            const isKetua = req.user.dynamic_permissions?.includes('ketua_divisi');
            if (isKetua) {
                if (assigned_to === req.user.id) {
                    // Ketua Divisi mengambil daftar tugas yang langsung diberikan kepadanya.
                    divisi_id = null;
                } else {
                    // Scope ditentukan server: ?divisi_id= kiriman klien tidak pernah dipercaya.
                    divisi_id = scopedDivisiIds.length > 0 ? scopedDivisiIds : req.user.divisi_id;
                    if (!divisi_id) return ApiResponse.paginated(res, [], { page, limit, total: 0 });
                }
            } else {
                // User biasa: HANYA tugas yang ditugaskan kepadanya.
                assigned_to = req.user.id;
                divisi_id = null;
            }
        }

        const { data, total } = await tasksService.list({
            offset, limit, status, search, scheduled,
            calendarFrom: calendar_from,
            calendarTo: calendar_to,
            assignedTo: assigned_to,
            divisiId: divisi_id
        });
        return ApiResponse.paginated(res, data, { page, limit, total });
    } catch (err) { next(err); }
};

export const getById = async (req, res, next) => {
    try {
        const task = await tasksService.getById(req.params.id);
        if (!canViewTask(req.user, task)) throw new NotFoundError('Task');
        return ApiResponse.success(res, task);
    }
    catch (err) { next(err); }
};

export const create = async (req, res, next) => {
    try {
        const { judul, deskripsi, assigned_to, divisi_id, priority, scheduled_at, deadline, poin } = req.body;
        if (!hasTaskDivisionPermission(req.user, divisi_id)) {
            throw new ForbiddenError('Anda tidak berwenang membuat tugas untuk divisi ini.');
        }
        const assigneeId = assigned_to || null;
        if (assigneeId) {
            const assignee = await tasksService.getAssignee(assigneeId);
            if (!isAssignableTaskMember(assignee)) {
                throw new ForbiddenError('Akun Admin tidak dapat menerima penugasan; tugas hanya diberikan kepada anggota aktif.');
            }
            if (req.user.base_role !== 'admin' && String(assigneeId) === String(req.user.id)) {
                throw new ForbiddenError('Ketua divisi tidak dapat menugaskan tugas baru ke diri sendiri; tugas untuk ketua didelegasikan oleh Admin.');
            }
            if (!isTaskAssigneeInDivision(assignee, divisi_id)) {
                throw new ForbiddenError('Tugas hanya dapat diberikan kepada anggota divisi yang sama.');
            }
        }
        const data = await tasksService.create({
            judul,
            deskripsi,
            assigned_to: assigneeId,
            divisi_id,
            priority,
            scheduled_at: scheduled_at || null,
            deadline: deadline || null,
            ...(poin === undefined ? {} : { poin }),
            created_by: req.user.id,
        });
        return ApiResponse.created(res, data, 'Task berhasil dibuat');
    } catch (err) { next(err); }
};

export const updateStatus = async (req, res, next) => {
    try {
        const { status } = req.body;
        const user = req.user;

        const task = await tasksService.getById(req.params.id);
        const isAdmin = user.base_role === 'admin';
        const isScopedLeader = hasTaskDivisionPermission(user, task.divisi_id);

        const isSelfAssigned = Boolean(task.assigned_to && String(task.assigned_to) === String(user.id));

        if (status === 'done') {
            if (isSelfAssigned) {
                throw new ForbiddenError('Anda tidak dapat menyetujui (ACC) tugas milik sendiri; tunggu verifikasi Admin.');
            }
            if ((!isAdmin && !isScopedLeader) || task.status !== 'review') {
                throw new ForbiddenError('Tugas hanya dapat disetujui oleh admin atau ketua divisi yang berwenang setelah masuk tahap review.');
            }
        } else if (status === 'cancelled') {
            if ((!isAdmin && !isScopedLeader) || task.status === 'done') {
                throw new ForbiddenError('Anda tidak berwenang membatalkan tugas ini.');
            }
        } else if (status === 'in_progress') {
            const leaderRevision = isAdmin || isScopedLeader;
            const memberClaim = !isAdmin && task.status === 'todo' &&
                (isUserTaskAssignee(user, task) ||
                    (!task.assigned_to && task.divisi_id && (task.divisi_id === user.divisi_id || hasTaskDivisionPermission(user, task.divisi_id))));
            const revision = task.status === 'review' && leaderRevision && !isSelfAssigned;
            if (!memberClaim && !revision) {
                throw new ForbiddenError('Anda tidak berwenang mengambil atau mengembalikan tugas ini ke tahap pengerjaan.');
            }
            if (memberClaim && isFutureScheduled(task)) {
                throw new ConflictError(`Tugas ini dijadwalkan mulai pada ${formatScheduleDate(task.scheduled_at)} dan belum dapat dikerjakan.`);
            }
        } else if (status === 'review') {
            if (isAdmin || task.status !== 'in_progress' || !isUserTaskAssignee(user, task)) {
                throw new ForbiddenError('Hanya anggota yang ditugaskan dapat mengirim tugas yang sedang dikerjakan untuk review.');
            }
        } else {
            throw new ConflictError('Transisi status tugas ini tidak diizinkan.');
        }

        const revisionAttachment = req.body.revision_image_url
            ? {
                url: req.body.revision_image_url,
                storagePath: sanitizeRevisionPath(req.params.id, req.body.revision_storage_path),
            }
            : null;

        const data = await tasksService.updateStatus(
            req.params.id,
            status,
            req.user.id,
            req.body.revision_note,
            revisionAttachment,
            req.body.awarded_points ?? null
        );
        return ApiResponse.success(res, data, 'Status task berhasil diubah');
    } catch (err) { next(err); }
};

export const update = async (req, res, next) => {
    try {
        const task = await tasksService.getById(req.params.id);
        if (req.user.base_role !== 'admin') {
            if (!hasTaskDivisionPermission(req.user, task.divisi_id)) {
                throw new ForbiddenError('Anda tidak berwenang mengelola tugas di divisi ini.');
            }
        }
        if (task.status === 'done') {
            throw new ConflictError('Tugas yang sudah selesai tidak dapat diubah lagi agar histori poin dan portofolio tetap terjaga.');
        }
        const { judul, deskripsi, assigned_to, divisi_id, priority, scheduled_at, deadline, poin } = req.body;
        const targetDivisionId = divisi_id === undefined ? task.divisi_id : divisi_id;
        if (req.user.base_role !== 'admin' && !hasTaskDivisionPermission(req.user, targetDivisionId)) {
            throw new ForbiddenError('Anda tidak berwenang memindahkan tugas ke divisi ini.');
        }
        const assigneeId = assigned_to === undefined ? task.assigned_to : assigned_to || null;
        if (task.status === 'review' && assigned_to !== undefined && String(assigneeId || '') !== String(task.assigned_to || '')) {
            throw new ConflictError('Pelaksana tugas tidak dapat diubah saat tugas sedang dalam tahap review.');
        }
        if (req.user.base_role !== 'admin' && task.assigned_to && String(task.assigned_to) === String(req.user.id)) {
            if (poin !== undefined && Number(poin) !== Number(task.poin)) {
                throw new ForbiddenError('Anda tidak dapat mengubah poin tugas milik sendiri.');
            }
            if (assigned_to !== undefined && String(assigneeId || '') !== String(task.assigned_to)) {
                throw new ForbiddenError('Anda tidak dapat mengalihkan tugas milik sendiri tanpa persetujuan Admin.');
            }
        }
        if (['in_progress', 'review', 'done'].includes(task.status) && !assigneeId) {
            throw new ConflictError('Tugas yang sedang dikerjakan atau selesai harus tetap memiliki pelaksana.');
        }
        if (assigneeId) {
            const assignee = await tasksService.getAssignee(assigneeId);
            if (!isAssignableTaskMember(assignee)) {
                throw new ForbiddenError('Akun Admin tidak dapat menerima penugasan; tugas hanya diberikan kepada anggota aktif.');
            }
            if (req.user.base_role !== 'admin' && assigned_to !== undefined && String(assigneeId) === String(req.user.id) && String(task.assigned_to || '') !== String(req.user.id)) {
                throw new ForbiddenError('Ketua divisi tidak dapat menugaskan tugas ke diri sendiri.');
            }
            if (!isTaskAssigneeInDivision(assignee, targetDivisionId)) {
                throw new ForbiddenError('Tugas hanya dapat diberikan kepada anggota divisi yang sama.');
            }
        }
        const updateData = Object.fromEntries(
            Object.entries({
                judul,
                deskripsi,
                assigned_to: assigneeId,
                divisi_id,
                priority,
                scheduled_at: scheduled_at === undefined ? undefined : (scheduled_at || null),
                deadline: deadline === undefined ? undefined : (deadline || null),
                poin,
            }).filter(([, value]) => value !== undefined)
        );
        const data = await tasksService.update(req.params.id, updateData);
        return ApiResponse.success(res, data, 'Task berhasil diupdate');
    } catch (err) { next(err); }
};

export const remove = async (req, res, next) => {
    try {
        const task = await tasksService.getById(req.params.id);
        if (req.user.base_role !== 'admin') {
            const hasDivisiPerm = hasTaskDivisionPermission(req.user, task.divisi_id);
            if (!hasDivisiPerm) {
                return res.status(403).json({ success: false, message: 'Akses ditolak. Anda tidak berwenang menghapus tugas di divisi ini.' });
            }
        }
        if (task.status === 'done') {
            throw new ConflictError('Tugas yang sudah selesai tidak dapat dihapus agar karya portofolio dan poin anggota tetap terjaga.');
        }
        await tasksService.delete(req.params.id);
        return ApiResponse.success(res, null, 'Task berhasil dihapus');
    } catch (err) { next(err); }
};

export const submitEvidence = async (req, res, next) => {
    try {
        const task = await tasksService.getById(req.params.id);
        if (!isUserTaskAssignee(req.user, task)) throw new NotFoundError('Task');
        if (isFutureScheduled(task)) {
            throw new ConflictError(`Tugas ini dijadwalkan mulai pada ${formatScheduleDate(task.scheduled_at)} dan belum dapat diserahkan.`);
        }
        const {
            evidence_url,
            evidence_file_id,
            evidence_mime_type,
            evidence_name,
            evidence_note,
            evidence_type,
            show_in_portfolio,
        } = req.body;
        const data = await tasksService.submitEvidence(req.params.id, req.user.id, {
            evidenceUrl: evidence_url,
            evidenceFileId: evidence_file_id,
            evidenceMimeType: evidence_mime_type,
            evidenceName: evidence_name,
            evidenceNote: evidence_note,
            evidenceType: evidence_type,
            showInPortfolio: show_in_portfolio,
            currentTask: task,
        });
        return ApiResponse.success(res, data, 'Evidence berhasil disubmit');
    } catch (err) { next(err); }
};

export const listComments = async (req, res, next) => {
    try {
        const task = await tasksService.getById(req.params.id);
        if (!canViewTask(req.user, task)) throw new NotFoundError('Task');
        const data = await tasksService.listComments(req.params.id);
        return ApiResponse.success(res, data);
    } catch (err) { next(err); }
};

export const createComment = async (req, res, next) => {
    try {
        const task = await tasksService.getById(req.params.id);
        const canParticipate = canViewTask(req.user, task) && (
            req.user.base_role === 'admin'
            || isUserTaskAssignee(req.user, task)
            || task.created_by === req.user.id
            || hasTaskDivisionPermission(req.user, task.divisi_id)
        );
        if (!canParticipate) throw new NotFoundError('Task');

        const data = await tasksService.createComment({
            task,
            author: req.user,
            body: req.body.body,
            // Cegah pemalsuan lencana sistem (approval/revision/submission) lewat chat manual.
            commentType: 'comment',
            attachmentUrl: req.body.attachment_url || null,
            attachmentStoragePath: sanitizeRevisionPath(task.id, req.body.attachment_storage_path),
            attachmentName: req.body.attachment_name || null,
        });
        return ApiResponse.created(res, data, 'Komentar ditambahkan');
    } catch (err) { next(err); }
};
