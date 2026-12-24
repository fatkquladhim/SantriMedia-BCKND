import { body } from 'express-validator';
import { BASE_ROLES } from '../../config/constants.js';

export const updateUserValidation = [
    body('full_name').optional({ nullable: true, checkFalsy: true }).isString().isLength({ max: 150 }).withMessage('Nama maksimal 150 karakter'),
    body('base_role').optional({ nullable: true, checkFalsy: true }).isIn(BASE_ROLES).withMessage('Role tidak valid'),
    body('divisi_id').optional({ nullable: true, checkFalsy: true }).isUUID().withMessage('Divisi ID harus UUID'),
    body('alamat').optional({ nullable: true, checkFalsy: true }).isString().isLength({ max: 500 }).withMessage('Alamat maksimal 500 karakter'),
    body('bio').optional({ nullable: true, checkFalsy: true }).isString().isLength({ max: 1000 }).withMessage('Bio maksimal 1000 karakter'),
    body('avatar_url').optional({ nullable: true, checkFalsy: true }).isURL({ require_protocol: true, protocols: ['http', 'https'] }).withMessage('URL avatar harus berupa link http/https yang valid'),
    body('no_hp')
        .optional({ nullable: true })
        .matches(/^(\+62|62|0)?[0-9]{8,13}$/)
        .withMessage('Format nomor HP tidak valid (contoh: 08123456789)'),
    body('has_seen_tour').optional().isBoolean().withMessage('has_seen_tour harus boolean'),
];

export const createUserValidation = [
    body('email').isEmail().withMessage('Email tidak valid'),
    body('password').isLength({ min: 8 }).withMessage('Password minimal 8 karakter'),
    body('full_name').optional().isString().isLength({ max: 150 }).withMessage('Nama maksimal 150 karakter'),
    body('base_role').optional().isIn(BASE_ROLES).withMessage('Role tidak valid'),
    body('divisi_id').optional({ nullable: true }).isUUID().withMessage('Divisi ID harus UUID'),
];

export const updateUserStatusValidation = [
    body('status').isIn(['active', 'inactive', 'banned']).withMessage('Status harus active, inactive, atau banned'),
    body('reason').optional({ nullable: true, checkFalsy: true }).isString().isLength({ max: 500 }).withMessage('Alasan maksimal 500 karakter'),
];
