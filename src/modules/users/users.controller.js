import { UsersService } from './users.service.js';
import { ApiResponse } from '../../shared/apiResponse.js';
import { ForbiddenError } from '../../shared/errors.js';
import { parsePagination } from '../../shared/pagination.js';
import { invalidateUserCache } from '../../middleware/authGuard.js';

const usersService = new UsersService();

function getScopedDivisionId(user) {
    const permTarget = (user?.permissions || []).find(
        (p) => p.permission === 'ketua_divisi' && p.target_id
    )?.target_id;
    return permTarget || user?.divisi_id || null;
}

export const leaderboard = async (req, res, next) => {
    try {
        const { page, limit } = parsePagination(req.query);
        const { timeframe, from, to, divisi_id, grade, search } = req.query;
        const result = await usersService.getLeaderboard({
            timeframe: timeframe || 'all',
            from: from || null,
            to: to || null,
            divisiId: divisi_id || null,
            grade: grade || null,
            search: search || null,
            page,
            limit,
            requesterId: req.user?.base_role === 'admin' ? null : req.user?.id,
        });
        return ApiResponse.success(res, result);
    } catch (err) { next(err); }
};

export const list = async (req, res, next) => {
    try {
        const { page, limit, offset } = parsePagination(req.query);
        const { search, role } = req.query;
        const status = req.user.base_role === 'admin' && req.query.status ? String(req.query.status) : 'active';
        let { divisi_id } = req.query;

        // Scoping ditentukan server, bukan oleh parameter klien: selain admin/SDM
        // (rute ini sudah membatasi pimpinan) hanya boleh melihat divisinya sendiri.
        const isSdm = req.user.dynamic_permissions?.some(p => p === 'sdm');
        if (req.user.base_role !== 'admin' && !isSdm) {
            const scopedDiv = getScopedDivisionId(req.user);
            if (!scopedDiv) {
                return ApiResponse.paginated(res, [], { page, limit, total: 0 });
            }
            divisi_id = scopedDiv;
        }

        const { data, total } = await usersService.list({ page, limit, offset, search, role, divisiId: divisi_id, status });
        return ApiResponse.paginated(res, data, { page, limit, total });
    } catch (err) { next(err); }
};

export const create = async (req, res, next) => {
    try {
        const user = await usersService.create(req.body, req.user?.id);
        return ApiResponse.created(res, user, 'User berhasil dibuat secara manual oleh admin');
    } catch (err) { next(err); }
};

export const getById = async (req, res, next) => {
    try {
        const data = await usersService.getById(req.params.id);
        const isSdm = req.user.dynamic_permissions?.some(p => p === 'sdm');
        if (req.user.base_role !== 'admin' && !isSdm) {
            const scopedDiv = getScopedDivisionId(req.user);
            if (!scopedDiv || data.divisi_id !== scopedDiv) {
                return res.status(403).json({
                    success: false,
                    message: 'Akses ditolak. Ketua divisi hanya dapat melihat anggota divisinya sendiri.',
                });
            }
        }
        return ApiResponse.success(res, data);
    } catch (err) { next(err); }
};

/**
 * Field yang boleh diubah admin lewat PUT /users/:id.
 * Sengaja dibatasi: mencegah mass assignment ke kolom sensitif
 * (status, nomor_induk, total_poin, approved_by, email, id).
 */
const ADMIN_EDITABLE_FIELDS = [
    'full_name', 'bio', 'avatar_url', 'divisi_id',
    'alamat', 'no_hp', 'base_role',
];

function pickAllowed(body, allowed) {
    const out = {};
    for (const key of allowed) {
        if (Object.prototype.hasOwnProperty.call(body, key)) {
            out[key] = body[key] === '' ? null : body[key];
        }
    }
    return out;
}

export const update = async (req, res, next) => {
    try {
        const data = await usersService.update(
            req.params.id,
            pickAllowed(req.body, ADMIN_EDITABLE_FIELDS)
        );
        invalidateUserCache(req.params.id);
        return ApiResponse.success(res, data, 'User berhasil diupdate');
    } catch (err) { next(err); }
};

export const remove = async (req, res, next) => {
    try {
        await usersService.remove(req.params.id);
        return ApiResponse.success(res, null, 'User berhasil dihapus');
    } catch (err) { next(err); }
};

export const generatePasswordResetLink = async (req, res, next) => {
    try {
        const result = await usersService.generatePasswordResetLink(req.params.id, req.user.id);
        return ApiResponse.success(res, result, 'Tautan reset kata sandi berhasil dibuat');
    } catch (err) { next(err); }
};

export const updateStatus = async (req, res, next) => {
    try {
        const data = await usersService.updateStatus(
            req.params.id,
            { status: req.body.status, reason: req.body.reason },
            req.user.id
        );
        return ApiResponse.success(res, data, 'Status akun berhasil diperbarui');
    } catch (err) { next(err); }
};

export const updateMe = async (req, res, next) => {
    try {
        const { full_name, bio, avatar_url, divisi_id, alamat, no_hp, has_seen_tour } = req.body;

        // Cegah user non-admin memindahkan divisinya sendiri setelah onboarding selesai (mencegah eskalasi lintas divisi).
        const canChangeDivisi = req.user.base_role === 'admin' || !req.user.is_profile_complete;
        if (!canChangeDivisi && divisi_id !== undefined && String(divisi_id || '') !== String(req.user.divisi_id || '')) {
            throw new ForbiddenError('Perubahan divisi hanya dapat dilakukan oleh Admin.');
        }
        const effectiveDivisiId = canChangeDivisi
            ? (divisi_id === undefined ? req.user.divisi_id : (divisi_id || null))
            : req.user.divisi_id;

        // Admin selalu dianggap lengkap; anggota dianggap lengkap bila keempat field wajib terisi.
        const merged = {
            full_name: full_name ?? req.user.full_name,
            divisi_id: effectiveDivisiId,
            no_hp: no_hp ?? req.user.no_hp,
            alamat: alamat ?? req.user.alamat,
        };
        const isProfileComplete = req.user.base_role === 'admin' || Object.values(merged).every(Boolean);

        const data = await usersService.update(req.user.id, {
            full_name: full_name === undefined ? undefined : (full_name || null),
            bio: bio === undefined ? undefined : (bio || null),
            avatar_url: avatar_url === undefined ? undefined : (avatar_url || null),
            divisi_id: canChangeDivisi && divisi_id !== undefined ? (divisi_id || null) : undefined,
            alamat: alamat === undefined ? undefined : (alamat || null),
            no_hp: no_hp === undefined ? undefined : (no_hp || null),
            has_seen_tour: typeof has_seen_tour === 'boolean' ? has_seen_tour : undefined,
            is_profile_complete: isProfileComplete,
        });
        invalidateUserCache(req.user.id);
        return ApiResponse.success(res, data, 'Profil berhasil diperbarui');
    } catch (err) { next(err); }
};
