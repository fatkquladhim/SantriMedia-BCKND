import { RegistrationsService } from './registrations.service.js';
import { ApiResponse } from '../../shared/apiResponse.js';
import { parsePagination } from '../../shared/pagination.js';

const registrationsService = new RegistrationsService();

export const list = async (req, res, next) => {
    try {
        const { page, limit, offset } = parsePagination(req.query);
        const { data, total } = await registrationsService.list({
            offset,
            limit,
            status: req.query.status,
            emailVerified: req.query.email_verified === undefined
                ? undefined
                : req.query.email_verified === 'true',
            search: req.query.search,
        });
        return ApiResponse.paginated(res, data, { page, limit, total });
    } catch (err) { next(err); }
};

export const getById = async (req, res, next) => {
    try {
        return ApiResponse.success(res, await registrationsService.getById(req.params.id));
    } catch (err) { next(err); }
};

export const approve = async (req, res, next) => {
    try {
        const result = await registrationsService.approve(req.params.id, req.user.id);
        return ApiResponse.success(res, result, 'Pendaftaran disetujui dan NIS telah dibuat.');
    } catch (err) { next(err); }
};

export const resendVerification = async (req, res, next) => {
    try {
        const result = await registrationsService.resendVerification(req.params.id, req.user.id);
        const msg = result.sent
            ? `Email verifikasi berhasil dikirim ulang ke ${result.email}.`
            : `Email verifikasi gagal dikirim (${result.reason || 'batas kirim tercapai'}). Anda bisa langsung klik Verifikasi & Setujui.`;
        return ApiResponse.success(res, result, msg);
    } catch (err) { next(err); }
};

export const reject = async (req, res, next) => {
    try {
        const result = await registrationsService.reject(
            req.params.id,
            req.user.id,
            req.body?.reason
        );
        return ApiResponse.success(res, result, 'Pendaftaran ditolak.');
    } catch (err) { next(err); }
};

export const reinstate = async (req, res, next) => {
    try {
        const result = await registrationsService.reinstate(req.params.id, req.user.id);
        return ApiResponse.success(res, result, 'Pendaftaran dikembalikan ke antrean.');
    } catch (err) { next(err); }
};

export const removeRejected = async (req, res, next) => {
    try {
        const result = await registrationsService.removeRejected(req.params.id, req.user.id);
        return ApiResponse.success(res, result, 'Data pendaftaran yang ditolak berhasil dihapus permanen.');
    } catch (err) { next(err); }
};
