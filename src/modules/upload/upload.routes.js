import { Router } from 'express';
import multer from 'multer';
import * as UploadController from './upload.controller.js';
import { authGuard } from '../../middleware/authGuard.js';
import { profileComplete } from '../../middleware/profileComplete.js';
import { permissionGuard } from '../../middleware/permissionGuard.js';

const router = Router();
const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024 },
});

const uploadRevision = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 2 * 1024 * 1024 },
});

// /avatar sengaja tanpa profileComplete — dipakai saat onboarding.
router.post('/avatar', authGuard, upload.single('file'), UploadController.uploadAvatar);
router.post('/evidence', authGuard, profileComplete, upload.single('file'), UploadController.uploadEvidence);
router.post('/revision-image', authGuard, profileComplete, uploadRevision.single('file'), UploadController.uploadRevisionImage);
router.post('/alat-image', authGuard, profileComplete, permissionGuard('staf_alat'), upload.single('file'), UploadController.uploadAlatImage);

export default router;
