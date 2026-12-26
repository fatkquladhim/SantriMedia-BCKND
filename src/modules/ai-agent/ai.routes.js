import { Router } from 'express';
import { body, param } from 'express-validator';
import * as AiController from './ai.controller.js';
import { authGuard } from '../../middleware/authGuard.js';
import { permissionGuard } from '../../middleware/permissionGuard.js';
import { aiLimiter } from '../../middleware/rateLimiter.js';
import { validate } from '../../middleware/validator.js';

const router = Router();

const chatValidation = [
    body('message').trim().notEmpty().withMessage('Pesan tidak boleh kosong').isLength({ max: 2000 }).withMessage('Pesan maksimal 2000 karakter'),
    body('history').optional().isArray({ max: 12 }).withMessage('Riwayat chat terlalu panjang'),
];

const dispatchValidation = [
    body('task_description').trim().notEmpty().withMessage('Deskripsi tugas wajib diisi').isLength({ max: 2000 }),
    body('divisi_id').optional({ nullable: true, checkFalsy: true }).isUUID().withMessage('divisi_id harus UUID'),
];

const gradeParamValidation = [
    param('userId').isUUID().withMessage('userId harus UUID'),
];

// Kapabilitas & daftar prompt sesuai izin peran user yang login (untuk seluruh user aktif).
router.get('/capabilities', authGuard, AiController.getCapabilities);

// Chat Asisten Santri Media untuk seluruh user aktif (konteks data dibatasi ketat per role/izin).
router.post('/chat', authGuard, aiLimiter, validate(chatValidation), AiController.chat);

// Daftar model & tes koneksi BYOK (semua user aktif boleh mengonfigurasi kunci sendiri).
router.post('/models', authGuard, aiLimiter, AiController.listModels);
router.post('/test', authGuard, aiLimiter, AiController.testConnection);

// Alat khusus berbasis izin
router.post(
    '/task-dispatch',
    authGuard,
    aiLimiter,
    permissionGuard('ketua_divisi'),
    validate(dispatchValidation),
    AiController.recommendAssignment
);

router.get(
    '/grade-recommend/:userId',
    authGuard,
    aiLimiter,
    permissionGuard('sdm'),
    validate(gradeParamValidation),
    AiController.recommendGrade
);

router.get(
    '/inventory-anomaly',
    authGuard,
    aiLimiter,
    permissionGuard('staf_alat'),
    AiController.detectAnomalies
);

export default router;
