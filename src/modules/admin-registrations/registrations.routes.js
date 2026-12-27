import { Router } from 'express';
import * as C from './registrations.controller.js';
import { authGuard } from '../../middleware/authGuard.js';
import { roleGuard } from '../../middleware/roleGuard.js';
import { validate } from '../../middleware/validator.js';
import {
    listRegistrationsValidation,
    registrationIdParamValidation,
    approveValidation,
    rejectValidation,
} from './registrations.validation.js';

/**
 * Antrean persetujuan pendaftaran.
 * Semua rute khusus admin aktif. Accoun pending/rejected sudah
 * diblokir lebih dulu oleh middleware accountActive di app.js.
 */
const router = Router();

router.use(authGuard, roleGuard('admin'));

router.get('/', validate(listRegistrationsValidation), C.list);
router.get('/:id', validate(registrationIdParamValidation), C.getById);
router.post('/:id/approve', validate(approveValidation), C.approve);
router.post('/:id/resend-verification', validate(registrationIdParamValidation), C.resendVerification);
router.post('/:id/reject', validate(rejectValidation), C.reject);
router.post('/:id/reinstate', validate(registrationIdParamValidation), C.reinstate);
router.delete('/:id', validate(registrationIdParamValidation), C.removeRejected);

export default router;
