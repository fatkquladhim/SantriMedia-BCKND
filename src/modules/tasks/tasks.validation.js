import { body } from 'express-validator';
import { TASK_STATUSES, TASK_PRIORITIES } from '../../config/constants.js';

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
    body('poin').optional().isInt({ min: 1 }).withMessage('Poin harus berupa bilangan bulat positif').toInt(),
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
    body('poin').optional().isInt({ min: 1 }).withMessage('Poin harus berupa bilangan bulat positif').toInt(),
];

export const updateStatusValidation = [
    body('status').isIn(TASK_STATUSES).withMessage(`Status harus: ${TASK_STATUSES.join(', ')}`),
];

export const submitEvidenceValidation = [
    body('evidence_url').isURL().withMessage('Evidence URL tidak valid'),
];
