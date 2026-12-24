import { supabaseAdmin } from '../../config/supabase.js';
import { logger } from '../../shared/logger.js';
import { NotificationService } from '../notifications/notifications.service.js';
import { readInventorySpreadsheet } from './spreadsheet.js';
import { AppError, ConflictError, ForbiddenError, NotFoundError } from '../../shared/errors.js';
import { unwrapRpc, toRpcError } from '../../shared/rpcError.js';
import {
    MAX_AKTIF_PINJAMAN_PER_USER,
    PINJAM_ACTIVE_STATUSES,
} from '../../config/constants.js';

const notificationService = new NotificationService();

const ALAT_UPDATE_FIELDS = [
    'nama', 'kategori', 'serial_number', 'kondisi', 'jumlah',
    'lokasi_penyimpanan', 'gambar', 'keterangan',
    'last_maintenance', 'next_maintenance', 'is_enabled',
];

function mapAvailabilityWrite(data) {
    const { is_available, is_enabled, ...rest } = data;
    const enabled = is_enabled ?? is_available;
    return {
        ...rest,
        ...(enabled === undefined ? {} : { is_enabled: enabled }),
    };
}

export class InventarisService {
    async listAlat({ offset, limit, kategori, isAvailable }) {
        let query = supabaseAdmin.from('inventaris_alat').select('*', { count: 'exact' });
        if (kategori) query = query.eq('kategori', kategori);
        if (isAvailable !== undefined) query = query.eq('is_available', isAvailable);
        const { data, count, error } = await query.order('nama').range(offset, offset + limit - 1);
        if (error) throw error;
        return { data, total: count };
    }

    async createAlat(alatData) {
        const mapped = mapAvailabilityWrite(alatData);
        const data = {};
        for (const key of ALAT_UPDATE_FIELDS) {
            if (mapped[key] !== undefined) data[key] = mapped[key];
        }
        await this.assertKategori(data.kategori);
        // Stok tersedia awal = total jumlah, bukan default DB (1), agar tidak under-report stok.
        if (data.jumlah !== undefined) {
            data.jumlah_tersedia = Number(data.jumlah);
        }
        const { data: created, error } = await supabaseAdmin.from('inventaris_alat')
            .insert(data)
            .select()
            .single();
        if (error) throw toRpcError(error) || error;
        return created;
    }

    async getAlat(id) {
        const { data, error } = await supabaseAdmin
            .from('inventaris_alat')
            .select('id, nama, kategori, jumlah, jumlah_tersedia, is_enabled')
            .eq('id', id)
            .maybeSingle();
        if (error) throw error;
        if (!data) throw new NotFoundError('Alat');
        return data;
    }

    /** Unit yang sedang ditahan: peminjaman approved/terlambat + item sewa yang belum dikembalikan. */
    async heldUnits(alatId) {
        const held = unwrapRpc(await supabaseAdmin.rpc('alat_units_held', { p_alat_id: alatId }));
        return Number(held) || 0;
    }

    /**
     * Kategori harus ada di kamus kategori_alat; tanpa cek ini Postgres menolak
     * dengan 23503 mentah. Kategori non-allowed for a NEW write is still rejected
     * by the picker only — disabling a category hides it, it does not free tools.
     */
    async assertKategori(nama) {
        if (nama === undefined || nama === null) return;
        const trimmed = String(nama).trim();
        const { data, error } = await supabaseAdmin
            .from('kategori_alat')
            .select('nama')
            .eq('nama', trimmed)
            .maybeSingle();
        if (error) throw error;
        if (!data) throw new ConflictError(`Kategori "${trimmed}" belum terdaftar di kamus kategori.`);
    }

    async updateAlat(id, updateData) {
        const mapped = mapAvailabilityWrite(updateData);
        const payload = {};
        for (const field of ALAT_UPDATE_FIELDS) {
            if (mapped[field] !== undefined) payload[field] = mapped[field];
        }
        if (Object.keys(payload).length === 0) return this.getAlat(id);

        if (payload.kategori !== undefined) await this.assertKategori(payload.kategori);

        if (payload.jumlah !== undefined) {
            const ditahan = await this.heldUnits(id);
            const newJumlah = Number(payload.jumlah);
            if (newJumlah < ditahan) {
                throw new ConflictError(`Jumlah baru (${newJumlah}) lebih kecil dari ${ditahan} unit yang sedang ditahan (peminjaman aktif + sewa belum kembali).`);
            }
        }

        const { error } = await supabaseAdmin.from('inventaris_alat')
            .update({ ...payload, updated_at: new Date().toISOString() })
            .eq('id', id);
        if (error) throw toRpcError(error) || error;

        // jumlah_tersedia selalu diturunkan ulang oleh DB, bukan dihitung dari angka lama di Node.
        unwrapRpc(await supabaseAdmin.rpc('recalc_alat_stock', { p_alat_ids: [id] }));
        return this.getAlat(id);
    }

    /**
     * Alat dengan riwayat transaksi tidak bisa dihapus (FK RESTRICT menjaga histori
     * sewa & peminjaman). Yang tersisa: arsipkan dengan is_enabled = false.
     */
    async deleteAlat(id) {
        const alat = await this.getAlat(id);

        const { count: activeCount, error: activeError } = await supabaseAdmin
            .from('peminjaman_alat')
            .select('id', { count: 'exact', head: true })
            .eq('alat_id', id)
            .in('status', [...PINJAM_ACTIVE_STATUSES]);
        if (activeError) throw activeError;
        if (activeCount > 0) {
            throw new ConflictError(`Alat "${alat.nama}" masih punya ${activeCount} pengajuan/peminjaman aktif. Selesaikan dulu.`);
        }

        const { count: historyLoans, error: loanError } = await supabaseAdmin
            .from('peminjaman_alat').select('id', { count: 'exact', head: true }).eq('alat_id', id);
        if (loanError) throw loanError;

        const { count: historyItems, error: itemError } = await supabaseAdmin
            .from('sewa_alat_items').select('id', { count: 'exact', head: true }).eq('alat_id', id);
        if (itemError) throw itemError;

        if (historyLoans > 0 || historyItems > 0) {
            await this.archiveAlat(id);
            return { deleted: false, archived: true, riwayat_peminjaman: historyLoans, riwayat_sewa: historyItems };
        }

        const { error } = await supabaseAdmin.from('inventaris_alat').delete().eq('id', id);
        if (error) {
            // Rujukan lain (tarif harga_sewa_alat, alat_id self-reference) juga menahan baris ini.
            if (error.code === '23503') {
                await this.archiveAlat(id);
                return { deleted: false, archived: true, riwayat_peminjaman: 0, riwayat_sewa: 0 };
            }
            throw error;
        }
        return { deleted: true, archived: false, riwayat_peminjaman: 0, riwayat_sewa: 0 };
    }

    /** Arsipkan = nonaktifkan; stok tersedia ikut dinolkan oleh trigger recalc. */
    async archiveAlat(id) {
        const { error } = await supabaseAdmin
            .from('inventaris_alat')
            .update({ is_enabled: false, updated_at: new Date().toISOString() })
            .eq('id', id);
        if (error) throw error;
        unwrapRpc(await supabaseAdmin.rpc('recalc_alat_stock', { p_alat_ids: [id] }));
    }

    async listPeminjaman({ offset, limit, userId, status }) {
        let query = supabaseAdmin.from('peminjaman_alat')
            .select('*, alat:alat_id(id, nama, kategori), user:user_id(id, full_name, avatar_url), approver:approved_by(id, full_name, avatar_url)', { count: 'exact' });
        if (userId) query = query.eq('user_id', userId);
        if (status) {
            query = status.includes(',')
                ? query.in('status', status.split(',').map((s) => s.trim()))
                : query.eq('status', status);
        }
        const { data, count, error } = await query.order('created_at', { ascending: false }).range(offset, offset + limit - 1);
        if (error) throw error;
        return { data, total: count };
    }

    /**
     * Pengajuan pinjam. Cek di sini hanya supaya pesannya jelas — stok sebenarnya
     * dijaga trigger guard + RPC approve, karena status pending tidak menahan unit.
     */
    async requestBorrow({ alat_id, user_id, estimasi_kembali, catatan }) {
        const alat = await this.getAlat(alat_id);
        if (!alat.is_enabled) {
            throw new ConflictError(`Alat "${alat.nama}" sedang tidak tersedia untuk dipinjam.`);
        }

        const ditahan = await this.heldUnits(alat_id);
        if (Number(alat.jumlah) - ditahan < 1) {
            throw new ConflictError(`Semua unit ${alat.nama} sedang ditahan (${ditahan} dari ${alat.jumlah}). Ajukan lagi setelah alat kembali.`);
        }

        const { data: pendingLama, error: pendingError } = await supabaseAdmin
            .from('peminjaman_alat')
            .select('id')
            .eq('user_id', user_id)
            .eq('alat_id', alat_id)
            .eq('status', 'pending')
            .maybeSingle();
        if (pendingError) throw pendingError;
        if (pendingLama) {
            throw new ConflictError('Pengajuan alat ini sudah ada dan belum diproses staff.');
        }

        const { count: aktif, error: aktifError } = await supabaseAdmin
            .from('peminjaman_alat')
            .select('id', { count: 'exact', head: true })
            .eq('user_id', user_id)
            .in('status', [...PINJAM_ACTIVE_STATUSES]);
        if (aktifError) throw aktifError;
        if ((aktif || 0) >= MAX_AKTIF_PINJAMAN_PER_USER) {
            throw new ConflictError(`Kuota ${MAX_AKTIF_PINJAMAN_PER_USER} peminjaman aktif sudah terpakai. Kembalikan alat dulu sebelum mengajukan lagi.`);
        }

        const { data, error } = await supabaseAdmin.from('peminjaman_alat')
            .insert({ alat_id, user_id, estimasi_kembali, catatan, status: 'pending' })
            .select('*, alat:alat_id(nama)')
            .single();
        if (error) throw error;

        // Notify Staff
        try {
            // Find staff users (logic simplified: send to admin/staff users)
            // For now, we rely on the client-side list, but ideally, we find the exact staff
            // For MVP, we can notify 'admins' or just log it. 
            // Better: We notify all users with 'staf_alat' permission.
            const { data: staffMembers } = await supabaseAdmin.from('user_permissions').select('user_id').eq('permission', 'staf_alat');
            if (staffMembers) {
                for (const staff of staffMembers) {
                    await notificationService.create({
                        userId: staff.user_id,
                        title: 'Permohonan Pinjam Alat 🛠️',
                        message: `Ada permohonan baru untuk: ${data.alat.nama}. Mohon cek gudang.`,
                        type: 'info',
                        link: '/dashboard/admin/inventaris'
                    });
                }
            }
        } catch (notifErr) {
            logger.error({ notifErr }, 'Failed to notify staff about borrow request');
        }

        logger.info({ pinjamanId: data.id }, 'Borrow request created');
        return data;
    }

    async transitionBorrow(id, action, actorId, catatan = null) {
        const data = unwrapRpc(await supabaseAdmin.rpc('transition_peminjaman_alat', {
            p_peminjaman_id: id,
            p_action: action,
            p_actor_id: actorId,
            p_catatan: catatan,
        }), 'Transisi peminjaman gagal');
        if (!data?.loan) {
            throw new AppError('Respons transisi peminjaman tidak valid.', 500);
        }
        return data;
    }

    /** Batalkan pengajuan yang belum diproses. Milik sendiri, atau staff/admin boleh membatalkan milik siapa pun. */
    async cancelBorrow(id, userId, { isStaff = false } = {}) {
        const { data, error } = await supabaseAdmin
            .from('peminjaman_alat')
            .select('id, user_id, status')
            .eq('id', id)
            .maybeSingle();
        if (error) throw error;
        if (!data) throw new NotFoundError('Peminjaman');
        if (!isStaff && data.user_id !== userId) throw new ForbiddenError('Peminjaman ini bukan milik Anda.');

        const result = await this.transitionBorrow(id, 'cancel', userId);
        try {
            if (data.user_id !== userId) {
                await notificationService.create({
                    userId: data.user_id,
                    title: 'Pengajuan Dibatalkan Staff ❌',
                    message: 'Salah satu pengajuan pinjam alat dibatalkan oleh staff.',
                    type: 'info',
                    link: '/dashboard/inventaris',
                });
            }
        } catch (err) { logger.error({ err }, 'Gagal mengirim notifikasi pembatalan peminjaman'); }

        return result.loan;
    }

    async approveBorrow(id, approvedBy) {
        const result = await this.transitionBorrow(id, 'approve', approvedBy);
        const { loan: data, user_id: userId, alat_nama: alatNama } = result;

        // Notify Student
        try {
            await notificationService.create({
                userId,
                title: 'Alat Siap Diambil! ✅',
                message: `Peminjaman "${alatNama}" disetujui. Silakan ambil di gudang alat.`,
                type: 'success',
                link: '/dashboard/inventaris'
            });
        } catch (err) { logger.error(err); }

        return data;
    }

    async rejectBorrow(id, approvedBy, catatan) {
        const result = await this.transitionBorrow(id, 'reject', approvedBy, catatan || null);
        const { loan: data, user_id: userId, alat_nama: alatNama } = result;

        // Notify Student
        try {
            await notificationService.create({
                userId,
                title: 'Peminjaman Ditolak ⚠️',
                message: `Maaf, peminjaman ${alatNama} belum bisa disetujui. alasan: ${catatan || '-'}`,
                type: 'error',
                link: '/dashboard/inventaris'
            });
        } catch (err) { logger.error(err); }

        return data;
    }

    async returnItem(id, actorId) {
        const result = await this.transitionBorrow(id, 'return', actorId);
        const { loan: data, user_id: userId, alat_nama: alatNama } = result;

        // Notify Student (Acknowledgment) — wording menghormati keterlambatan aktual.
        try {
            const actual = data.actual_kembali ? new Date(data.actual_kembali) : new Date();
            const estimasi = data.estimasi_kembali ? new Date(data.estimasi_kembali) : null;
            const terlambat = estimasi && actual.getTime() > estimasi.getTime();
            await notificationService.create({
                userId,
                title: 'Alat Dikembalikan 📦',
                message: terlambat
                    ? `Pengembalian ${alatNama} tercatat (melewati estimasi kembali).`
                    : `Terima kasih telah mengembalikan ${alatNama} tepat waktu.`,
                type: terlambat ? 'warning' : 'info',
                link: '/dashboard/inventaris'
            });
        } catch (err) { logger.error(err); }

        return data;
    }

    /** Tandai peminjaman yang lewat estimasi_kembali (approved -> terlambat). Dipanggil cron. */
    async markOverduePeminjaman() {
        const { data, error } = await supabaseAdmin.rpc('mark_overdue_peminjaman');
        if (error) throw error;
        const updated = Number(data) || 0;

        if (updated > 0) {
            try {
                const { data: staffMembers } = await supabaseAdmin
                    .from('user_permissions').select('user_id').eq('permission', 'staf_alat');
                const userIds = [...new Set((staffMembers || []).map((s) => s.user_id))];
                for (const userId of userIds) {
                    await notificationService.create({
                        userId,
                        title: '⚠️ Peminjaman Alat Terlambat',
                        message: `${updated} peminjaman melewati estimasi kembali. Mohon tagih ke peminjam.`,
                        type: 'error',
                        link: '/dashboard/admin/inventaris',
                    });
                }
            } catch (err) {
                logger.error({ err }, 'Failed to notify overdue peminjaman');
            }
        }
        logger.info({ updated }, 'Peminjaman: overdue marked as terlambat');
        return updated;
    }

    /** Selisih stok tersimpan vs seharusnya dihitung langsung di DB (read-only). */
    async stokOpname() {
        return unwrapRpc(await supabaseAdmin.rpc('alat_stock_report'));
    }

    /** Kamus kategori alat — sumber tunggal nama kategori untuk form, filter, dan import. */
    async listKategori({ activeOnly = false } = {}) {
        let query = supabaseAdmin
            .from('kategori_alat')
            .select('id, nama, is_enabled, keterangan')
            .order('nama');
        if (activeOnly) query = query.eq('is_enabled', true);
        const { data, error } = await query;
        if (error) throw error;
        return data || [];
    }

    async createKategori({ nama, keterangan }) {
        const { data, error } = await supabaseAdmin
            .from('kategori_alat')
            .insert({ nama: String(nama).trim(), keterangan: keterangan?.trim() || null })
            .select('id, nama, is_enabled, keterangan')
            .single();
        if (error) {
            if (error.code === '23505') throw new ConflictError(`Kategori "${String(nama).trim()}" sudah ada.`);
            throw error;
        }
        return data;
    }

    async updateKategori(id, updateData) {
        const payload = { updated_at: new Date().toISOString() };
        if (updateData.nama !== undefined) payload.nama = String(updateData.nama).trim();
        if (updateData.is_enabled !== undefined) payload.is_enabled = updateData.is_enabled;
        if (updateData.keterangan !== undefined) payload.keterangan = updateData.keterangan?.trim() || null;

        const { data, error } = await supabaseAdmin
            .from('kategori_alat')
            .update(payload)
            .eq('id', id)
            .select('id, nama, is_enabled, keterangan')
            .maybeSingle();
        if (error) {
            if (error.code === '23505') throw new ConflictError(`Kategori "${payload.nama}" sudah ada.`);
            throw error;
        }
        if (!data) throw new NotFoundError('Kategori');
        return data;
    }

    async deleteKategori(id) {
        const kategori = await this.getKategori(id);
        const { count: dipakai, error: countError } = await supabaseAdmin
            .from('inventaris_alat')
            .select('id', { count: 'exact', head: true })
            .eq('kategori', kategori.nama);
        if (countError) throw countError;
        if ((dipakai || 0) > 0) {
            throw new ConflictError(`Kategori "${kategori.nama}" masih dipakai ${dipakai} alat. Nonaktifkan saja, jangan hapus.`);
        }
        const { error } = await supabaseAdmin.from('kategori_alat').delete().eq('id', id);
        if (error) {
            if (error.code === '23503') throw new ConflictError(`Kategori "${kategori.nama}" masih dipakai data lain.`);
            throw error;
        }
        return true;
    }

    async getKategori(id) {
        const { data, error } = await supabaseAdmin
            .from('kategori_alat')
            .select('id, nama, is_enabled, keterangan')
            .eq('id', id)
            .maybeSingle();
        if (error) throw error;
        if (!data) throw new NotFoundError('Kategori');
        return data;
    }

    /** Tarif sewa yang boleh dilihat member (peminjaman tetap gratis). */
    async listTarif({ kategori } = {}) {
        let query = supabaseAdmin
            .from('harga_sewa_alat')
            .select('id, nama_alat, kategori, jumlah, harga, alat_id');
        if (kategori) query = query.eq('kategori', kategori);
        const { data, error } = await query.order('nama_alat');
        if (error) throw error;
        return data || [];
    }

    async importAlat(fileBuffer, fileName) {
        const ALLOWED_KONDISI = new Set(['baik', 'rusak_ringan', 'rusak_berat', 'maintenance', 'hilang']);
        // Kategori diambil dari kamus (pencocokan case-insensitive) agar data import konsisten.
        const allowedKategoriMap = new Map(
            (await this.listKategori({ activeOnly: true })).map((k) => [k.nama.trim().toLowerCase(), k.nama])
        );
        const KONDISI_ALIASES = {
            baik: 'baik',
            rusak_ringan: 'rusak_ringan',
            'rusak_bisa_digunakan': 'rusak_ringan',
            rusak_berat: 'rusak_berat',
            'rusak_tidak_bisa_digunakan': 'rusak_berat',
            maintenance: 'maintenance',
            perbaikan: 'maintenance',
        };
        const rows = await readInventorySpreadsheet(fileBuffer, fileName);

        const imported = [];
        const errors = [];

        for (let i = 0; i < rows.length; i++) {
            const row = rows[i];
            const rowNum = i + 2;
            const nama = String(row.nama || row['nama alat'] || '').trim();
            const rawKategori = String(row.kategori || '').trim();
            const kategori = allowedKategoriMap.get(rawKategori.toLowerCase()) || '';
            const serial_number = row.serial_number || row.serialnumber || row['serial number'] || row.sn || null;
            const is_enabled = row.is_enabled ?? row.isenabled ?? row.is_available ?? row.isavailable;
            const kondisi = row.kondisi || 'baik';
            const lokasi = row.lokasi || row.lokasi_penyimpanan || row['lokasi penyimpanan'] || null;
            const rawJumlah = row.jumlah ?? row['jumlah total'];
            const jumlah = Math.max(1, Number.parseInt(String(rawJumlah ?? ''), 10) || 1);
            const keterangan = row.keterangan || null;

            if (!nama) {
                errors.push({ row: rowNum, error: 'Kolom nama wajib diisi' });
                continue;
            }
            if (!kategori) {
                errors.push({ row: rowNum, error: `Kategori tidak valid: ${rawKategori || '(kosong)'}. Pilihan: ${[...allowedKategoriMap.values()].join(', ') || '(kamus kategori masih kosong)'}` });
                continue;
            }
            const kondisiKey = String(kondisi).trim().toLowerCase().replace(/\s+/g, '_');
            const kondisiNormalized = KONDISI_ALIASES[kondisiKey] || kondisiKey;
            if (!ALLOWED_KONDISI.has(kondisiNormalized)) {
                errors.push({ row: rowNum, error: `Kondisi tidak valid: ${kondisi}. Pilihan: ${[...ALLOWED_KONDISI].join(', ')}` });
                continue;
            }

            try {
                const { data, error } = await supabaseAdmin
                    .from('inventaris_alat')
                    .insert({
                        nama,
                        kategori,
                        serial_number: serial_number ? String(serial_number).trim() : null,
                        jumlah,
                        jumlah_tersedia: jumlah,
                        keterangan: keterangan ? String(keterangan).trim() : null,
                        is_enabled: is_enabled !== undefined ? !['false', '0', 'tidak'].includes(String(is_enabled).toLowerCase()) : true,
                        kondisi: kondisiNormalized,
                        lokasi_penyimpanan: lokasi ? String(lokasi).trim() : null,
                    })
                    .select()
                    .single();
                if (error) throw error;
                imported.push(data);
            } catch (err) {
                errors.push({ row: rowNum, error: err.message || 'Gagal insert' });
            }
        }

        return { imported, failed: errors.length, errors };
    }
}
