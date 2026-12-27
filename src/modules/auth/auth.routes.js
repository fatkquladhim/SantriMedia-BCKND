import { Router } from 'express';
import * as AuthController from './auth.controller.js';
import { validate } from '../../middleware/validator.js';
import { authGuard } from '../../middleware/authGuard.js';
import { accountActive } from '../../middleware/accountActive.js';
import { authLimiter } from '../../middleware/rateLimiter.js';
import {
    registerValidation,
    resendVerificationValidation,
    loginValidation,
    completeProfileValidation,
} from './auth.validation.js';

const router = Router();

router.post('/register', authLimiter, validate(registerValidation), AuthController.register);
router.post('/resend-verification', authLimiter, validate(resendVerificationValidation), AuthController.resendVerification);
router.post('/login', authLimiter, validate(loginValidation), AuthController.login);

// /me tidak memakai accountActive agar akun pending/rejected tetap bisa memeriksa statusnya di layar tunggu.
router.get('/me', authGuard, AuthController.getMe);
router.get('/onboarding-data', authGuard, accountActive, AuthController.getOnboardingData);

router.post('/complete-profile',
    authGuard, accountActive, validate(completeProfileValidation), AuthController.completeProfile);
router.post('/heartbeat', authGuard, accountActive, AuthController.heartbeat);

export default router;
