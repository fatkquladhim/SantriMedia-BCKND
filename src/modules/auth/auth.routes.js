import { Router } from 'express';
import * as AuthController from './auth.controller.js';
import { validate } from '../../middleware/validator.js';
import { authGuard } from '../../middleware/authGuard.js';
import { accountActive } from '../../middleware/accountActive.js';
import { authLimiter } from '../../middleware/rateLimiter.js';
import {
    registerValidation,
    loginValidation,
    completeProfileValidation,
} from './auth.validation.js';

const router = Router();

// ===== Publik =====
router.post('/register', authLimiter, validate(registerValidation), AuthController.register);
router.post('/login', authLimiter, validate(loginValidation), AuthController.login);

// ===== Terautentikasi =====
// /me dan /onboarding-data TIDAK memakai accountActive supaya akun
// pending/rejected tetap bisa=statusnya (layar tunggu).
router.get('/me', authGuard, AuthController.getMe);
router.get('/onboarding-data', authGuard, accountActive, AuthController.getOnboardingData);

router.post('/complete-profile',
    authGuard, accountActive, validate(completeProfileValidation), AuthController.completeProfile);

export default router;
