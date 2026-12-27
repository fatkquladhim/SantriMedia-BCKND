import { body } from 'express-validator';

export const registerValidation = [
    body('email')
        .isEmail()
        .normalizeEmail({ gmail_remove_dots: false })
        .withMessage('Email tidak valid'),
    body('password')
        .isLength({ min: 8, max: 72 })
        .withMessage('Kata sandi minimal 8 karakter'),
];

export const resendVerificationValidation = [
    body('email')
        .isEmail()
        .normalizeEmail({ gmail_remove_dots: false })
        .withMessage('Email tidak valid'),
];

export const loginValidation = [
    body('email')
        .isEmail()
        .normalizeEmail({ gmail_remove_dots: false })
        .withMessage('Email tidak valid'),
    body('password').notEmpty().withMessage('Kata sandi wajib diisi'),
];

export const completeProfileValidation = [
    body('full_name')
        .trim()
        .notEmpty()
        .isLength({ min: 2, max: 120 })
        .withMessage('Nama lengkap wajib diisi (2-120 karakter)'),
    body('divisi_id')
        .isUUID()
        .withMessage('Divisi wajib dipilih'),
    body('no_hp')
        .matches(/^\+?[0-9]{8,15}$/)
        .withMessage('Nomor HP tidak valid (contoh: 08123456789)'),
    body('alamat')
        .trim()
        .notEmpty()
        .isLength({ min: 5, max: 300 })
        .withMessage('Alamat wajib diisi (5-300 karakter)'),
];
