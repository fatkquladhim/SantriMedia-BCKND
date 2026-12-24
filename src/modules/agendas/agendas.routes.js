import { Router } from 'express';
import * as AgendasController from './agendas.controller.js';
import { authGuard } from '../../middleware/authGuard.js';
import { permissionGuard } from '../../middleware/permissionGuard.js';
import { validate } from '../../middleware/validator.js';
import { createAgendaValidation, updateAgendaValidation } from './agendas.validation.js';

const router = Router();

router.get('/', authGuard, AgendasController.list);
router.post('/', authGuard, permissionGuard('ketua_divisi'), validate(createAgendaValidation), AgendasController.create);
router.put('/:id', authGuard, permissionGuard('ketua_divisi'), validate(updateAgendaValidation), AgendasController.update);
router.delete('/:id', authGuard, permissionGuard('ketua_divisi'), AgendasController.remove);

export default router;
