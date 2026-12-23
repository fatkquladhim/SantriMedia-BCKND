import { Router } from 'express';
import * as TasksController from './tasks.controller.js';
import { authGuard } from '../../middleware/authGuard.js';
import { permissionGuard } from '../../middleware/permissionGuard.js';
import { validate } from '../../middleware/validator.js';
import {
    createTaskValidation,
    updateTaskValidation,
    updateStatusValidation,
    submitEvidenceValidation,
    createTaskCommentValidation,
    updateSocialMediaValidation,
} from './tasks.validation.js';

const router = Router();

router.get('/', authGuard, TasksController.list);
router.get('/karya', authGuard, TasksController.listGallery);
router.get('/:id', authGuard, TasksController.getById);
router.post('/', authGuard, permissionGuard('ketua_divisi'), validate(createTaskValidation), TasksController.create);
router.patch('/:id/status', authGuard, validate(updateStatusValidation), TasksController.updateStatus);
router.patch('/:id/social-media', authGuard, permissionGuard('staf_sosmed'), validate(updateSocialMediaValidation), TasksController.updateSocialMedia);
router.put('/:id', authGuard, permissionGuard('ketua_divisi'), validate(updateTaskValidation), TasksController.update);
router.delete('/:id', authGuard, permissionGuard('ketua_divisi'), TasksController.remove);
router.put('/:id/evidence', authGuard, validate(submitEvidenceValidation), TasksController.submitEvidence);
router.get('/:id/comments', authGuard, TasksController.listComments);
router.post('/:id/comments', authGuard, validate(createTaskCommentValidation), TasksController.createComment);

export default router;
