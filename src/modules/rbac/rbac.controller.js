import { RbacService } from './rbac.service.js';
import { ApiResponse } from '../../shared/apiResponse.js';

const rbacService = new RbacService();

export const getUserPermissions = async (req, res, next) => {
    try {
        const data = await rbacService.getUserPermissions(req.params.userId);
        return ApiResponse.success(res, data);
    } catch (err) { next(err); }
};

export const grantPermission = async (req, res, next) => {
    try {
        const data = await rbacService.grantPermission(
            req.params.userId,
            req.body.permission,
            req.user.id,
            req.body.target_id
        );
        return ApiResponse.success(res, data, 'Permission berhasil diberikan');
    } catch (err) { next(err); }
};

export const revokePermission = async (req, res, next) => {
    try {
        await rbacService.revokePermission(
            req.params.userId,
            req.body.permission,
            req.body.target_id,
            req.user.id
        );
        return ApiResponse.success(res, null, 'Permission berhasil dicabut');
    } catch (err) { next(err); }
};

export const setBaseRole = async (req, res, next) => {
    try {
        const data = await rbacService.setBaseRole(req.params.userId, req.body.role, req.user.id);
        return ApiResponse.success(res, data, 'Base role berhasil diubah');
    } catch (err) { next(err); }
};
