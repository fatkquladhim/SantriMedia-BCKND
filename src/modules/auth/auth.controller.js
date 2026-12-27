import { AuthService } from './auth.service.js';
import { ApiResponse } from '../../shared/apiResponse.js';

const authService = new AuthService();

export const register = async (req, res, next) => {
    try {
        const result = await authService.register({
            email: req.body.email,
            password: req.body.password,
        });
        return ApiResponse.created(res, result, result.notice);
    } catch (err) { next(err); }
};

export const resendVerification = async (req, res, next) => {
    try {
        const result = await authService.resendVerification({ email: req.body.email });
        const msg = result.sent
            ? 'Jika email terdaftar dan belum terverifikasi, tautan verifikasi baru telah dikirim. Cek kotak masuk atau folder Spam.'
            : 'Pengiriman email sedang dibatasi oleh server email. Silakan coba beberapa menit lagi atau hubungi Admin untuk verifikasi langsung.';
        return ApiResponse.success(res, result, msg);
    } catch (err) { next(err); }
};

export const login = async (req, res, next) => {
    try {
        const result = await authService.login({
            email: req.body.email,
            password: req.body.password,
            metadata: {
                ip: req.ip,
                user_agent: req.get('user-agent') || null,
            },
        });
        return ApiResponse.success(res, result, 'Login berhasil');
    } catch (err) { next(err); }
};

export const getMe = async (req, res, next) => {
    try {
        const profile = await authService.getMe(req.user.id);
        return ApiResponse.success(res, profile);
    } catch (err) { next(err); }
};

export const completeProfile = async (req, res, next) => {
    try {
        const data = await authService.completeProfile(req.user.id, req.body);
        return ApiResponse.success(res, data, 'Profil berhasil dilengkapi');
    } catch (err) { next(err); }
};

export const getOnboardingData = async (req, res, next) => {
    try {
        return ApiResponse.success(res, await authService.getOnboardingData());
    } catch (err) { next(err); }
};

export const heartbeat = async (req, res, next) => {
    try {
        const data = await authService.recordHeartbeat(req.user.id);
        return ApiResponse.success(res, data);
    } catch (err) { next(err); }
};
