import { InventarisService } from './inventaris.service.js';
import { ApiResponse } from '../../shared/apiResponse.js';
import { parsePagination } from '../../shared/pagination.js';

const inventarisService = new InventarisService();

const isStaffAlat = (req) => req.user.base_role === 'admin' || req.user.dynamic_permissions.includes('staf_alat');

export const listAlat = async (req, res, next) => {
    try {
        const { page, limit, offset } = parsePagination(req.query);
        const { data, total } = await inventarisService.listAlat({ offset, limit, kategori: req.query.kategori, isAvailable: req.query.is_available });
        return ApiResponse.paginated(res, data, { page, limit, total });
    } catch (err) { next(err); }
};

export const createAlat = async (req, res, next) => {
    try { return ApiResponse.created(res, await inventarisService.createAlat(req.body), 'Alat berhasil ditambahkan'); }
    catch (err) { next(err); }
};

export const updateAlat = async (req, res, next) => {
    try { return ApiResponse.success(res, await inventarisService.updateAlat(req.params.id, req.body), 'Alat berhasil diupdate'); }
    catch (err) { next(err); }
};

export const deleteAlat = async (req, res, next) => {
    try {
        const result = await inventarisService.deleteAlat(req.params.id);
        return ApiResponse.success(
            res,
            result,
            result.archived ? 'Alat diarsipkan: riwayat peminjaman/sewa membuatnya tidak bisa dihapus' : 'Alat berhasil dihapus',
        );
    }
    catch (err) { next(err); }
};

export const listPeminjaman = async (req, res, next) => {
    try {
        const { page, limit, offset } = parsePagination(req.query);
        const userId = isStaffAlat(req) ? req.query.user_id : req.user.id;
        const { data, total } = await inventarisService.listPeminjaman({ offset, limit, userId, status: req.query.status });
        return ApiResponse.paginated(res, data, { page, limit, total });
    } catch (err) { next(err); }
};

export const requestBorrow = async (req, res, next) => {
    try {
        const data = await inventarisService.requestBorrow({ ...req.body, user_id: req.user.id });
        return ApiResponse.created(res, data, 'Peminjaman berhasil diajukan');
    } catch (err) { next(err); }
};

export const cancelBorrow = async (req, res, next) => {
    try {
        const loan = await inventarisService.cancelBorrow(req.params.id, req.user.id, { isStaff: isStaffAlat(req) });
        return ApiResponse.success(res, loan, 'Pengajuan peminjaman dibatalkan');
    } catch (err) { next(err); }
};

export const approveBorrow = async (req, res, next) => {
    try { return ApiResponse.success(res, await inventarisService.approveBorrow(req.params.id, req.user.id), 'Peminjaman disetujui'); }
    catch (err) { next(err); }
};

export const rejectBorrow = async (req, res, next) => {
    try { return ApiResponse.success(res, await inventarisService.rejectBorrow(req.params.id, req.user.id, req.body.catatan), 'Peminjaman ditolak'); }
    catch (err) { next(err); }
};

export const returnItem = async (req, res, next) => {
    try { return ApiResponse.success(res, await inventarisService.returnItem(req.params.id, req.user.id), 'Alat berhasil dikembalikan'); }
    catch (err) { next(err); }
};

export const stokOpname = async (req, res, next) => {
    try { return ApiResponse.success(res, await inventarisService.stokOpname()); }
    catch (err) { next(err); }
};

export const listKategori = async (req, res, next) => {
    try {
        const kategori = await inventarisService.listKategori({ activeOnly: !isStaffAlat(req) });
        return ApiResponse.success(res, { kategori }, 'Daftar kategori alat');
    } catch (err) { next(err); }
};

export const createKategori = async (req, res, next) => {
    try { return ApiResponse.created(res, await inventarisService.createKategori(req.body), 'Kategori berhasil ditambahkan'); }
    catch (err) { next(err); }
};

export const updateKategori = async (req, res, next) => {
    try { return ApiResponse.success(res, await inventarisService.updateKategori(req.params.id, req.body), 'Kategori berhasil diupdate'); }
    catch (err) { next(err); }
};

export const deleteKategori = async (req, res, next) => {
    try {
        await inventarisService.deleteKategori(req.params.id);
        return ApiResponse.success(res, null, 'Kategori berhasil dihapus');
    } catch (err) { next(err); }
};

/** Tarif untuk member: route staff-alat dikunci staf_alat, jadi dibaca lewat sini. */
export const listTarif = async (req, res, next) => {
    try {
        const tarif = await inventarisService.listTarif({ kategori: req.query.kategori });
        return ApiResponse.success(res, { tarif }, 'Daftar tarif sewa alat');
    } catch (err) { next(err); }
};

export const importAlat = async (req, res, next) => {
    try {
        if (!req.file) {
            return res.status(400).json({ success: false, message: 'File Excel/CSV wajib diunggah' });
        }
        const result = await inventarisService.importAlat(req.file.buffer, req.file.originalname);
        return ApiResponse.success(res, result, `Import selesai: ${result.imported.length} berhasil, ${result.failed} gagal`);
    } catch (err) { next(err); }
};
