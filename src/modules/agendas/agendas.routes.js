import { Router } from 'express';
import * as AgendasController from './agendas.controller.js';
import { authGuard } from '../../middleware/authGuard.js';
import { permissionGuard } from '../../middleware/permissionGuard.js';
import { validate } from '../../middleware/validator.js';
import { createAgendaValidation, updateAgendaValidation } from './agendas.validation.js';

const router = Router();

const AGENDA_MANAGER_PERMS = ['ketua_divisi', 'staf_kantor', 'staf_alat', 'sdm', 'staf_sosmed'];

router.get('/', authGuard, AgendasController.list);
router.post('/', authGuard, permissionGuard(...AGENDA_MANAGER_PERMS), validate(createAgendaValidation), AgendasController.create);
router.put('/:id', authGuard, permissionGuard(...AGENDA_MANAGER_PERMS), validate(updateAgendaValidation), AgendasController.update);
router.delete('/:id', authGuard, permissionGuard(...AGENDA_MANAGER_PERMS), AgendasController.remove);

export default router;
