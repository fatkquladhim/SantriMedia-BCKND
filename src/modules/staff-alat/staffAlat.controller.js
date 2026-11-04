import { StaffAlatService } from './staffAlat.service.js';
import { ApiResponse } from '../../shared/apiResponse.js';
import { parsePagination } from '../../shared/pagination.js';

const staffAlatService = new StaffAlatService();

// ============================================================
// Profil & Kas
// ============================================================

export const getProfil = async (req, res, next) => {
    try {
        const profil = await staffAlatService.getProfil();
        return ApiResponse.success(res, profil, 'Profil staff alat');
    } catch (err) { next(err); }
};

export const updateProfil = async (req, res, next) => {
    try {
        const profil = await staffAlatService.updateProfil(req.body, req.user.id);
        return ApiResponse.success(res, profil, 'Profil berhasil diperbarui');
    } catch (err) { next(err); }
};

export const recomputeUangAlat = async (req, res, next) => {
    try {
        const saldo = await staffAlatService.recomputeUangAlat();
        return ApiResponse.success(res, { uang_alat: saldo, saldo }, 'Saldo kas disamakan dengan ledger');
    } catch (err) { next(err); }
};

/** Riwayat ledger kas + saldo. */
export const listKas = async (req, res, next) => {
    try {
        const { page, limit, offset } = parsePagination(req.query);
        const { data, total, saldo } = await staffAlatService.listKas({
            offset,
            limit,
            sumber: req.query.sumber,
            sewaId: req.query.sewa_id,
        });
        return ApiResponse.success(res, { items: data, page, limit, total, saldo }, 'Ledger kas');
    } catch (err) { next(err); }
};

/** Mutasi manual: amount negatif = keluar, keterangan wajib. */
export const adjustKas = async (req, res, next) => {
    try {
        const amount = Number(req.body.amount);
        if (!Number.isInteger(amount) || amount === 0) {
            return res.status(422).json({ success: false, message: 'Amount harus angka bulat dan bukan 0' });
        }
        const result = await staffAlatService.adjustKas(
            { amount, keterangan: req.body.keterangan, occurredAt: req.body.occurred_at },
            req.user.id
        );
        return ApiResponse.created(res, result, 'Mutasi kas tercatat');
    } catch (err) { next(err); }
};

/** Pembayaran (bertahap) satu transaksi sewa. */
export const recordSewaPayment = async (req, res, next) => {
    try {
        const result = await staffAlatService.recordSewaPayment(
            req.params.id,
            { amount: Number(req.body.amount), keterangan: req.body.keterangan },
            req.user.id
        );
        return ApiResponse.created(res, result, 'Pembayaran tercatat');
    } catch (err) { next(err); }
};

export const getSewaLedger = async (req, res, next) => {
    try {
        const [sewa, paid] = await Promise.all([
            staffAlatService.getSewaById(req.params.id),
            staffAlatService.getSewaPaid(req.params.id),
        ]);
        const { data: entries } = await staffAlatService.listKas({
            offset: 0, limit: 100, sewaId: req.params.id,
        });
        return ApiResponse.success(res, {
            sewa_id: sewa.id,
            harga_sewa: Number(sewa.harga_sewa) || 0,
            dibayar: paid,
            sisa: Math.max((Number(sewa.harga_sewa) || 0) - paid, 0),
            status: sewa.status,
            jenis: sewa.jenis,
            entries,
        });
    } catch (err) { next(err); }
};

// ============================================================
// Harga Sewa (Tarif)
// ============================================================

export const listHargaSewa = async (req, res, next) => {
    try {
        const { page, limit, offset } = parsePagination(req.query);
        const { data, total } = await staffAlatService.listHargaSewa({
            offset,
            limit,
            kategori: req.query.kategori,
        });
        return ApiResponse.paginated(res, data, { page, limit, total });
    } catch (err) { next(err); }
};

export const createHargaSewa = async (req, res, next) => {
    try {
        return ApiResponse.created(res, await staffAlatService.createHargaSewa(req.body), 'Tarif berhasil ditambahkan');
    } catch (err) { next(err); }
};

export const updateHargaSewa = async (req, res, next) => {
    try {
        return ApiResponse.success(res, await staffAlatService.updateHargaSewa(req.params.id, req.body), 'Tarif berhasil diupdate');
    } catch (err) { next(err); }
};

export const deleteHargaSewa = async (req, res, next) => {
    try {
        await staffAlatService.deleteHargaSewa(req.params.id);
        return ApiResponse.success(res, null, 'Tarif berhasil dihapus');
    } catch (err) { next(err); }
};

export const importHargaSewa = async (req, res, next) => {
    try {
        if (!req.file) {
            return res.status(400).json({ success: false, message: 'File Excel wajib diunggah' });
        }
        const result = await staffAlatService.importHargaSewa(req.body.items || []);
        return ApiResponse.success(res, result, `Import selesai: ${result.imported.length} berhasil, ${result.failed} gagal`);
    } catch (err) { next(err); }
};

// ============================================================
// Sewa / Peminjaman
// ============================================================

export const listSewa = async (req, res, next) => {
    try {
        const { page, limit, offset } = parsePagination(req.query);
        const { data, total } = await staffAlatService.listSewa({
            offset,
            limit,
            status: req.query.status,
            statusPengembalian: req.query.status_pengembalian,
            jenis: req.query.jenis,
            search: req.query.search,
        });
        return ApiResponse.paginated(res, data, { page, limit, total });
    } catch (err) { next(err); }
};

export const getSewa = async (req, res, next) => {
    try {
        return ApiResponse.success(res, await staffAlatService.getSewaById(req.params.id));
    } catch (err) { next(err); }
};

export const createSewa = async (req, res, next) => {
    try {
        const sewa = await staffAlatService.createSewa(req.body, req.user.id);
        return ApiResponse.created(res, sewa, 'Transaksi sewa berhasil dibuat');
    } catch (err) { next(err); }
};

export const updateSewa = async (req, res, next) => {
    try {
        const sewa = await staffAlatService.updateSewa(req.params.id, req.body, req.user.id);
        return ApiResponse.success(res, sewa, 'Transaksi berhasil diupdate');
    } catch (err) { next(err); }
};

export const deleteSewa = async (req, res, next) => {
    try {
        await staffAlatService.deleteSewa(req.params.id);
        return ApiResponse.success(res, null, 'Transaksi berhasil dihapus');
    } catch (err) { next(err); }
};

export const updateSewaStatus = async (req, res, next) => {
    try {
        const sewa = await staffAlatService.updateSewaStatus(req.params.id, req.body.status, req.user.id);
        return ApiResponse.success(res, sewa, 'Status pembayaran berhasil diupdate');
    } catch (err) { next(err); }
};

export const updateSewaReturnStatus = async (req, res, next) => {
    try {
        const sewa = await staffAlatService.updateSewaReturnStatus(req.params.id, req.body.status_pengembalian, req.user.id);
        return ApiResponse.success(res, sewa, 'Status pengembalian berhasil diupdate');
    } catch (err) { next(err); }
};

// ============================================================
// Dashboard stats
// ============================================================

export const getDashboardStats = async (req, res, next) => {
    try {
        return ApiResponse.success(res, await staffAlatService.getDashboardStats());
    } catch (err) { next(err); }
};

export const scanDeadlines = async (req, res, next) => {
    try {
        const notified = await staffAlatService.scanDeadlinesAndNotify();
        const updated = await staffAlatService.markOverdueTransactions();
        return ApiResponse.success(res, { notified, updated }, 'Scan deadline selesai');
    } catch (err) { next(err); }
};
