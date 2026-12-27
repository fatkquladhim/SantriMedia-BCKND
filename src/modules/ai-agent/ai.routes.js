import { Router } from 'express';
import multer from 'multer';
import { body, param } from 'express-validator';
import * as AiController from './ai.controller.js';
import { AI_ATTACHMENT_MAX_BYTES } from './aiAttachment.service.js';
import { authGuard } from '../../middleware/authGuard.js';
import { permissionGuard } from '../../middleware/permissionGuard.js';
import { aiLimiter } from '../../middleware/rateLimiter.js';
import { validate } from '../../middleware/validator.js';

const router = Router();
const uploadAiFile = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: AI_ATTACHMENT_MAX_BYTES },
});

const uuidParam = [param('id').isUUID().withMessage('ID harus UUID yang valid')];

const chatValidation = [
    body('message')
        .optional({ nullable: true })
        .isString()
        .isLength({ max: 2000 })
        .withMessage('Pesan maksimal 2000 karakter')
        .custom((val, { req }) => {
            const hasMsg = String(val || '').trim().length > 0;
            const hasAtt = Array.isArray(req.body?.attachment_ids) && req.body.attachment_ids.length > 0;
            if (!hasMsg && !hasAtt) {
                throw new Error('Pesan atau lampiran file wajib diisi');
            }
            return true;
        }),
    body('attachment_ids').optional().isArray({ max: 3 }).withMessage('Maksimal 3 lampiran file per pesan'),
    body('attachment_ids.*').optional().isUUID().withMessage('ID lampiran harus UUID'),
    body('history').optional().isArray({ max: 12 }).withMessage('Riwayat chat terlalu panjang'),
    body('conversation_id').optional({ nullable: true, checkFalsy: true }).isUUID().withMessage('conversation_id harus UUID'),
    body('combo_id').optional({ nullable: true, checkFalsy: true }).isUUID().withMessage('combo_id harus UUID'),
    body('provider_connection_id').optional({ nullable: true, checkFalsy: true }).isUUID().withMessage('provider_connection_id harus UUID'),
];

const dispatchValidation = [
    body('task_description').trim().notEmpty().withMessage('Deskripsi tugas wajib diisi').isLength({ max: 2000 }),
    body('divisi_id').optional({ nullable: true, checkFalsy: true }).isUUID().withMessage('divisi_id harus UUID'),
];

const gradeParamValidation = [
    param('userId').isUUID().withMessage('userId harus UUID'),
];

const providerValidation = [
    body('provider_id').trim().notEmpty().withMessage('provider_id wajib diisi'),
    body('label').trim().notEmpty().withMessage('Nama koneksi wajib diisi').isLength({ max: 80 }),
    body('base_url').trim().notEmpty().withMessage('Base URL wajib diisi'),
    body('default_model').optional({ checkFalsy: true }).trim().isLength({ max: 160 }),
    body('selected_models').optional().isArray({ max: 15 }).withMessage('Maksimal 15 model per provider'),
];

const comboValidation = [
    body('name').trim().notEmpty().withMessage('Nama Combo wajib diisi').isLength({ max: 60 }),
    body('steps').isArray({ min: 1, max: 6 }).withMessage('Combo membutuhkan 1 sampai 6 langkah'),
];

// Kapabilitas & daftar prompt sesuai izin peran user yang login (untuk seluruh user aktif).
router.get('/capabilities', authGuard, AiController.getCapabilities);
router.get('/preferences', authGuard, AiController.getPreferences);
router.put('/preferences', authGuard, AiController.updatePreferences);

// Chat Asisten Santri Media (multi-provider fallback + history 30 hari + tool calling + lampiran 14 hari)
router.post('/chat', authGuard, aiLimiter, validate(chatValidation), AiController.chat);
router.post('/attachments', authGuard, aiLimiter, uploadAiFile.single('file'), AiController.uploadAttachment);
router.delete('/attachments/:id', authGuard, validate(uuidParam), AiController.deleteAttachment);

// Daftar model & tes koneksi BYOK legacy
router.post('/models', authGuard, aiLimiter, AiController.listModels);
router.post('/test', authGuard, aiLimiter, AiController.testConnection);

// 9Router-style Multi-Provider Vault & OpenRouter OAuth PKCE
router.get('/providers', authGuard, AiController.listProviders);
router.post('/providers', authGuard, validate(providerValidation), AiController.saveProvider);
router.patch('/providers/reorder', authGuard, AiController.reorderProviders);
router.patch('/providers/:id/toggle', authGuard, validate(uuidParam), AiController.toggleProvider);
router.delete('/providers/:id', authGuard, validate(uuidParam), AiController.deleteProvider);
router.post('/providers/:id/test', authGuard, aiLimiter, validate(uuidParam), AiController.testSavedProvider);
router.get('/providers/:id/models', authGuard, aiLimiter, validate(uuidParam), AiController.listModelsForSavedProvider);
router.post('/oauth/openrouter/exchange', authGuard, aiLimiter, AiController.exchangeOpenRouterOAuth);

// 9Router-style Combos (Fallback Chains)
router.get('/combos', authGuard, AiController.listCombos);
router.post('/combos', authGuard, validate(comboValidation), AiController.saveCombo);
router.delete('/combos/:id', authGuard, validate(uuidParam), AiController.deleteCombo);

// Riwayat Percakapan AI (otomatis terhapus 30 hari sejak dibuat)
router.get('/conversations', authGuard, AiController.listConversations);
router.get('/conversations/:id', authGuard, validate(uuidParam), AiController.getConversation);
router.delete('/conversations/:id', authGuard, validate(uuidParam), AiController.deleteConversation);
router.delete('/conversations', authGuard, AiController.clearConversations);

// Konfirmasi / Pembatalan Aksi Tulis AI (Human-in-the-Loop)
router.post('/actions/:id/confirm', authGuard, validate(uuidParam), AiController.confirmAction);
router.post('/actions/:id/cancel', authGuard, validate(uuidParam), AiController.cancelAction);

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
