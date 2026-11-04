import { body, param, query } from 'express-validator';
import { ACCOUNT_STATUSES } from '../../config/constants.js';

export const listRegistrationsValidation = [
    query('status')
        .optional()
        .isIn(ACCOUNT_STATUSES)
        .withMessage(`Status tidak valid. Pilihan: ${ACCOUNT_STATUSES.join(', ')}`),
    query('email_verified')
        .optional()
        .isBoolean()
        .withMessage('email_verified harus true atau false'),
    query('search')
        .optional()
        .trim()
        .isLength({ min: 1, max: 120 })
        .withMessage('Pencarian maksimal 120 karakter'),
];

export const registrationIdParamValidation = [
    param('id').isUUID().withMessage('ID pendaftaran harus UUID valid'),
];

export const approveValidation = registrationIdParamValidation;

export const rejectValidation = [
    ...registrationIdParamValidation,
    body('reason')
        .optional()
        .trim()
        .isLength({ min: 3, max: 300 })
        .withMessage('Alasan penolakan 3-300 karakter'),
];
