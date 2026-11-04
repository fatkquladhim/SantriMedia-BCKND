import { Router } from 'express';
import * as RbacController from './rbac.controller.js';
import { authGuard } from '../../middleware/authGuard.js';
import { roleGuard } from '../../middleware/roleGuard.js';
import { validate } from '../../middleware/validator.js';
import { grantPermissionValidation, revokePermissionValidation, setBaseRoleValidation } from './rbac.validation.js';

const router = Router();

// All RBAC routes require admin.
// Catatan: endpoint /whitelist sudah dihapus. Konsep whitelist digantikan
// oleh alur approval pendaftaran (status pending -> active), dan tabel
// allowed_registrations sudah dibuang di skema v2.
router.get('/:userId/permissions', authGuard, roleGuard('admin'), RbacController.getUserPermissions);
router.post('/:userId/permissions', authGuard, roleGuard('admin'), validate(grantPermissionValidation), RbacController.grantPermission);
router.delete('/:userId/permissions', authGuard, roleGuard('admin'), validate(revokePermissionValidation), RbacController.revokePermission);
router.put('/:userId/role', authGuard, roleGuard('admin'), validate(setBaseRoleValidation), RbacController.setBaseRole);

export default router;
