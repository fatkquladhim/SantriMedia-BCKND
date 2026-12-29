import { body } from 'express-validator';
import { TASK_STATUSES, TASK_PRIORITIES, SOCIAL_MEDIA_STATUSES } from '../../config/constants.js';

const EVIDENCE_TYPES = ['foto', 'video', 'desain', 'dokumen', 'lainnya'];

const validateDeadlineAfterSchedule = body('deadline').custom((deadline, { req }) => {
    if (!deadline || !req.body.scheduled_at) return true;
    const startMs = Date.parse(req.body.scheduled_at);
    const endMs = Date.parse(deadline);
    if (!Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs < startMs) {
        throw new Error('Deadline tidak boleh lebih awal dari tanggal mulai jadwal');
    }
    return true;
});

export const createTaskValidation = [
    body('judul').trim().notEmpty().isLength({ max: 200 }).withMessage('Judul wajib diisi (maksimal 200 karakter)'),
    body('deskripsi').optional({ nullable: true }).isString().isLength({ max: 5000 }).withMessage('Deskripsi maksimal 5000 karakter'),
    body('assigned_to').optional({ nullable: true, checkFalsy: true }).isUUID().withMessage('assigned_to harus UUID'),
    body('divisi_id').isUUID().withMessage('divisi_id wajib berupa UUID'),
    body('priority').optional().isIn(TASK_PRIORITIES).withMessage('Priority tidak valid'),
    body('scheduled_at').optional({ nullable: true, checkFalsy: true }).isISO8601().withMessage('Tanggal mulai harus format ISO 8601'),
    body('deadline').optional({ nullable: true, checkFalsy: true }).isISO8601().withMessage('Deadline harus format ISO 8601'),
    validateDeadlineAfterSchedule,
    body('poin').optional().isInt({ min: 1, max: 100 }).withMessage('Poin tugas harus antara 1 sampai 100').toInt(),
];

export const updateTaskValidation = [
    body('judul').optional().trim().notEmpty().isLength({ max: 200 }).withMessage('Judul maksimal 200 karakter'),
    body('deskripsi').optional({ nullable: true }).isString().isLength({ max: 5000 }).withMessage('Deskripsi maksimal 5000 karakter'),
    body('assigned_to').optional({ nullable: true, checkFalsy: true }).isUUID().withMessage('assigned_to harus UUID'),
    body('divisi_id').optional({ nullable: true, checkFalsy: true }).isUUID().withMessage('divisi_id harus UUID'),
    body('priority').optional().isIn(TASK_PRIORITIES).withMessage('Priority tidak valid'),
    body('scheduled_at').optional({ nullable: true, checkFalsy: true }).isISO8601().withMessage('Tanggal mulai harus format ISO 8601'),
    body('deadline').optional({ nullable: true, checkFalsy: true }).isISO8601().withMessage('Deadline harus format ISO 8601'),
    validateDeadlineAfterSchedule,
    body('poin').optional().isInt({ min: 1, max: 100 }).withMessage('Poin tugas harus antara 1 sampai 100').toInt(),
];

export const updateStatusValidation = [
    body('status').isIn(TASK_STATUSES).withMessage(`Status harus: ${TASK_STATUSES.join(', ')}`),
    body('awarded_points').optional({ nullable: true, checkFalsy: true }).isInt({ min: 1, max: 100 }).withMessage('Skor/poin ACC harus antara 1 sampai 100').toInt(),
    body('revision_note').optional({ nullable: true, checkFalsy: true }).isString().isLength({ max: 2000 }).withMessage('Catatan revisi maksimal 2000 karakter'),
    body('revision_image_url').optional({ nullable: true, checkFalsy: true }).isURL({ require_protocol: true, protocols: ['https'] }).withMessage('URL gambar revisi harus HTTPS yang valid'),
    body('revision_storage_path').optional({ nullable: true, checkFalsy: true }).isString().isLength({ max: 300 }),
];

export const submitEvidenceValidation = [
    body('evidence_url').isURL({ require_protocol: true, protocols: ['https'] }).withMessage('Link Google Drive atau tautan hasil tugas harus HTTPS yang valid'),
    body('evidence_file_id').optional({ nullable: true, checkFalsy: true }).isString().isLength({ max: 200 }),
    body('evidence_mime_type').optional({ nullable: true, checkFalsy: true }).isString().isLength({ max: 200 }),
    body('evidence_name').optional({ nullable: true, checkFalsy: true }).isString().isLength({ max: 300 }),
    body('evidence_note').optional({ nullable: true, checkFalsy: true }).isString().isLength({ max: 2000 }).withMessage('Catatan penyerahan maksimal 2000 karakter'),
    body('evidence_type').optional({ nullable: true, checkFalsy: true }).isIn(EVIDENCE_TYPES).withMessage(`Tipe karya harus: ${EVIDENCE_TYPES.join(', ')}`),
    body('show_in_portfolio').optional().isBoolean().withMessage('show_in_portfolio harus boolean').toBoolean(),
];

export const createTaskCommentValidation = [
    body('body').trim().notEmpty().withMessage('Komentar tidak boleh kosong').isLength({ max: 2000 }).withMessage('Komentar maksimal 2000 karakter'),
    body('comment_type').optional().isIn(['comment']).withMessage('Tipe komentar tidak valid'),
    body('attachment_url').optional({ nullable: true, checkFalsy: true }).isURL({ require_protocol: true, protocols: ['https'] }).withMessage('URL lampiran harus HTTPS yang valid'),
    body('attachment_storage_path').optional({ nullable: true, checkFalsy: true }).isString().isLength({ max: 300 }),
    body('attachment_name').optional({ nullable: true, checkFalsy: true }).isString().isLength({ max: 200 }),
];

export const updateSocialMediaValidation = [
    body('social_media_status').isIn(SOCIAL_MEDIA_STATUSES).withMessage(`Status publikasi harus: ${SOCIAL_MEDIA_STATUSES.join(', ')}`),
    body('social_media_url').optional({ nullable: true, checkFalsy: true }).isURL({ require_protocol: true, protocols: ['https'] }).withMessage('Link postingan sosmed harus URL HTTPS yang valid'),
    body('social_media_platform').optional({ nullable: true, checkFalsy: true }).isString().isLength({ max: 120 }).withMessage('Nama platform maksimal 120 karakter'),
    body('social_media_scheduled_at').optional({ nullable: true, checkFalsy: true }).isISO8601().withMessage('Jadwal tayang harus format ISO 8601'),
];
