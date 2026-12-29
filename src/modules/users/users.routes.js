import { Router } from 'express';
import * as UsersController from './users.controller.js';
import { authGuard } from '../../middleware/authGuard.js';
import { roleGuard } from '../../middleware/roleGuard.js';
import { validate } from '../../middleware/validator.js';
import { createUserValidation, updateUserValidation, updateUserStatusValidation } from './users.validation.js';

const router = Router();

// Daftar/detail profil memuat PII (email, no_hp, nomor_induk) — hanya admin,
// SDM, atau pimpinan yang boleh membacanya.
const pimpinanOrSdm = (req, res, next) => {
    const isPimpinan = req.user.dynamic_permissions?.some(p => p === 'ketua_divisi');
    const isSdm = req.user.dynamic_permissions?.some(p => p === 'sdm');
    if (req.user.base_role === 'admin' || isSdm || isPimpinan) {
        return next();
    }
    return res.status(403).json({ success: false, message: 'Akses ditolak. Butuh otoritas pimpinan atau SDM.' });
};

router.get('/', authGuard, pimpinanOrSdm, UsersController.list);
router.get('/leaderboard', authGuard, UsersController.leaderboard);
router.post('/', authGuard, roleGuard('admin'), validate(createUserValidation), UsersController.create);
router.get('/:id', authGuard, pimpinanOrSdm, UsersController.getById);
router.patch('/me', authGuard, validate(updateUserValidation), UsersController.updateMe);
router.put('/:id', authGuard, roleGuard('admin'), validate(updateUserValidation), UsersController.update);
router.patch('/:id/status', authGuard, roleGuard('admin'), validate(updateUserStatusValidation), UsersController.updateStatus);
router.post('/:id/reset-password', authGuard, roleGuard('admin'), UsersController.generatePasswordResetLink);
router.delete('/:id', authGuard, roleGuard('admin'), UsersController.remove);

export default router;
