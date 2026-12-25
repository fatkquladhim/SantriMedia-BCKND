import { supabaseAdmin } from '../../config/supabase.js';
import { logger } from '../../shared/logger.js';
import { NotificationService } from '../notifications/notifications.service.js';
import { NotFoundError } from '../../shared/errors.js';
import { unwrapRpc } from '../../shared/rpcError.js';
import { sanitizePostgrestFilter } from '../../shared/sanitize.js';

const notificationService = new NotificationService();

const PROFIL_SINGLE_ID = '00000000-0000-0000-0000-000000000001';

function todayStr() {
    return new Date().toISOString().split('T')[0];
}

function daysBetween(fromStr, toStr) {
    const from = new Date(`${fromStr}T00:00:00Z`);
    const to = new Date(`${toStr}T00:00:00Z`);
    return Math.round((to.getTime() - from.getTime()) / (1000 * 60 * 60 * 24));
}

export class StaffAlatService {
    // Profil & Kas

    async getProfil() {
        const { data, error } = await supabaseAdmin
            .from('staff_alat_profil')
            .select('*')
            .eq('id', PROFIL_SINGLE_ID)
            .single();
        if (error) {
            if (error.code === 'PGRST116') {
                const { data: created, error: createError } = await supabaseAdmin
                    .from('staff_alat_profil')
                    .insert({ id: PROFIL_SINGLE_ID })
                    .select()
                    .single();
                if (createError) throw createError;
                return created;
            }
            throw error;
        }
        return data;
    }

    async updateProfil(updateData, userId) {
        // uang_alat diturunkan dari ledger; hanya izinkan field profil yang di-whitelist.
        if (updateData?.uang_alat !== undefined) {
            logger.warn({ userId, discarded: updateData.uang_alat }, 'updateProfil: uang_alat diabaikan (saldo datang dari ledger)');
        }
        const payload = { updated_by: userId, updated_at: new Date().toISOString() };
        for (const key of ['nama_staff', 'sejak', 'logo_url']) {
            if (updateData?.[key] !== undefined) payload[key] = updateData[key];
        }
        const { data, error } = await supabaseAdmin
            .from('staff_alat_profil')
            .update(payload)
            .eq('id', PROFIL_SINGLE_ID)
            .select()
            .single();
        if (error) throw error;
        return data;
    }

    /**
     * Sinkronkan cache saldo profil dengan ledger.
     * Bukan "hitung ulang dari status Lunas" lagi — ledger adalah sumbernya.
     */
    async recomputeUangAlat() {
        const data = unwrapRpc(await supabaseAdmin.rpc('kas_reconcile'));
        return Number(data.saldo) || 0;
    }

    // Ledger kas

    async listKas({ offset, limit, sumber, sewaId }) {
        let query = supabaseAdmin
            .from('staff_alat_kas')
            .select('*', { count: 'exact' })
            .order('occurred_at', { ascending: false })
            .order('created_at', { ascending: false });
        if (sumber) query = query.eq('sumber', sumber);
        if (sewaId) query = query.eq('sewa_id', sewaId);

        const { data, count, error } = await query.range(offset, offset + limit - 1);
        if (error) throw error;

        const saldo = await this.getKasSaldo();
        return { data: data || [], total: count, saldo };
    }

    async getKasSaldo() {
        const data = unwrapRpc(await supabaseAdmin.rpc('kas_balance'));
        return Number(data) || 0;
    }

    /** Mutasi manual: amount positif = masuk, negatif = keluar. Keterangan wajib. */
    async adjustKas({ amount, keterangan, occurredAt }, userId) {
        const data = unwrapRpc(await supabaseAdmin.rpc('kas_insert', {
            p_jumlah: Math.trunc(Number(amount)),
            p_keterangan: keterangan,
            p_sumber: 'penyesuaian',
            p_sewa_id: null,
            p_actor_id: userId,
            p_occurred_at: occurredAt ?? null,
        }), 'Mutasi kas gagal');
        return data;
    }

    /** Pembayaran bertahap satu sewa. Naik ke 'Lunas' otomatis saat lunas. */
    async recordSewaPayment(sewaId, { amount, keterangan }, userId) {
        const data = unwrapRpc(await supabaseAdmin.rpc('kas_record_sewa_payment', {
            p_sewa_id: sewaId,
            p_jumlah: Math.trunc(Number(amount)),
            p_keterangan: keterangan ?? null,
            p_actor_id: userId,
        }), 'Pembayaran sewa gagal');
        return data;
    }

    async getSewaPaid(sewaId) {
        const data = unwrapRpc(await supabaseAdmin.rpc('kas_sewa_paid', { p_sewa_id: sewaId }));
        return Number(data) || 0;
    }

    // Harga Sewa (Tarif)

    async listHargaSewa({ offset, limit, kategori }) {
        let query = supabaseAdmin.from('harga_sewa_alat').select('*', { count: 'exact' });
        if (kategori) query = query.eq('kategori', kategori);
        const { data, count, error } = await query
            .order('nama_alat', { ascending: true })
            .range(offset, offset + limit - 1);
        if (error) throw error;
        return { data, total: count };
    }

    async createHargaSewa(hargaData) {
        const { data, error } = await supabaseAdmin
            .from('harga_sewa_alat')
            .insert({
                nama_alat: hargaData.nama_alat,
                kategori: hargaData.kategori || 'Umum',
                jumlah: hargaData.jumlah || 1,
                harga: hargaData.harga,
                alat_id: hargaData.alat_id || null,
            })
            .select()
            .single();
        if (error) throw error;
        return data;
    }

    async updateHargaSewa(id, updateData) {
        const payload = { updated_at: new Date().toISOString() };
        for (const key of ['alat_id', 'nama_alat', 'kategori', 'jumlah', 'harga']) {
            if (updateData?.[key] !== undefined) payload[key] = updateData[key];
        }
        const { data, error } = await supabaseAdmin
            .from('harga_sewa_alat')
            .update(payload)
            .eq('id', id)
            .select()
            .single();
        if (error) throw error;
        return data;
    }

    async deleteHargaSewa(id) {
        const { error } = await supabaseAdmin.from('harga_sewa_alat').delete().eq('id', id);
        if (error) throw error;
        return true;
    }

    /**
     * Cari tarif: alat spesifik dulu, baru nama alat dengan kategori tarif yang sama.
     * Fallback ketiga (nama saja, kategori diabaikan) dibuang: tanpa itu, tarif
     * 'Paket Santri' bisa terpakai untuk transaksi 'Umum'.
     */
    async findPrice(alat, kategori) {
        if (!alat) return null;
        let { data, error } = await supabaseAdmin
            .from('harga_sewa_alat')
            .select('*')
            .eq('alat_id', alat.id)
            .eq('kategori', kategori)
            .limit(1);
        if (error) throw error;
        if (data && data.length > 0) return data[0];

        ({ data, error } = await supabaseAdmin
            .from('harga_sewa_alat')
            .select('*')
            .eq('nama_alat', alat.nama)
            .eq('kategori', kategori)
            .limit(1));
        if (error) throw error;
        if (data && data.length > 0) return data[0];

        return null;
    }

    // Sewa / Peminjaman

    async listSewa({ offset, limit, status, statusPengembalian, jenis, search }) {
        let query = supabaseAdmin.from('sewa_alat')
            .select('*, items:sewa_alat_items(*, alat:alat_id(id, nama, gambar, kategori, kondisi, jumlah))', { count: 'exact' });
        if (status) query = query.eq('status', status);
        if (statusPengembalian) query = query.eq('status_pengembalian', statusPengembalian);
        if (jenis) query = query.eq('jenis', jenis);
        if (search) {
            const safeSearch = sanitizePostgrestFilter(search);
            if (safeSearch) query = query.ilike('nama_penyewa', `%${safeSearch}%`);
        }
        const { data, count, error } = await query
            .order('tanggal_penyewaan', { ascending: false })
            .range(offset, offset + limit - 1);
        if (error) throw error;
        return { data, total: count };
    }

    async getSewaById(id) {
        const { data, error } = await supabaseAdmin
            .from('sewa_alat')
            .select('*, items:sewa_alat_items(*, alat:alat_id(id, nama, gambar, kategori, kondisi, jumlah))')
            .eq('id', id)
            .single();
        if (error) throw error;
        if (!data) throw new NotFoundError('Transaksi sewa');
        return data;
    }

    /**
     * Hitung harga_satuan per item dari tarif (auto-fill) + total header.
     * Jenis 'Peminjaman' selalu nol — peminjaman internal tidak menagih uang.
     * @param {Array} items — [{ alat_id, jumlah, harga_satuan? }]
     * @param {string} kategori — 'Umum' | 'Paket Santri'
     * @param {string} jenis — 'Penyewaan' | 'Peminjaman'
     */
    async resolveItemPrices(items, kategori, jenis, actorId = null) {
        const alatIds = items.map((i) => i.alat_id);
        const { data: alatList, error } = await supabaseAdmin
            .from('inventaris_alat')
            .select('id, nama, kategori, kondisi, jumlah')
            .in('id', alatIds);
        if (error) throw error;

        const found = new Set((alatList || []).map((a) => a.id));
        const missing = alatIds.filter((id) => !found.has(id));
        if (missing.length > 0) {
            throw new NotFoundError(`Alat tidak ditemukan: ${missing.join(', ')}`);
        }

        const alatMap = new Map((alatList || []).map((a) => [a.id, a]));

        // Batch-fetch semua tarif relevan sekali jalan (bebas N+1 query per item).
        const priceByAlatId = new Map();
        const priceByNama = new Map();
        if (jenis === 'Penyewaan' && alatList && alatList.length > 0) {
            const namaList = [...new Set(alatList.map((a) => a.nama).filter(Boolean))];
            const [byIdRes, byNamaRes] = await Promise.all([
                supabaseAdmin
                    .from('harga_sewa_alat')
                    .select('alat_id, nama_alat, harga')
                    .in('alat_id', alatIds)
                    .eq('kategori', kategori),
                namaList.length > 0
                    ? supabaseAdmin
                        .from('harga_sewa_alat')
                        .select('alat_id, nama_alat, harga')
                        .in('nama_alat', namaList)
                        .eq('kategori', kategori)
                    : Promise.resolve({ data: [], error: null }),
            ]);
            if (byIdRes.error) throw byIdRes.error;
            if (byNamaRes.error) throw byNamaRes.error;
            for (const row of byIdRes.data || []) {
                if (row.alat_id && !priceByAlatId.has(row.alat_id)) priceByAlatId.set(row.alat_id, row);
            }
            for (const row of byNamaRes.data || []) {
                if (row.nama_alat && !priceByNama.has(row.nama_alat)) priceByNama.set(row.nama_alat, row);
            }
        }

        const resolved = [];
        let total = 0;
        for (const item of items) {
            const alat = alatMap.get(item.alat_id);
            const qty = Number(item.jumlah) || 1;

            let unitPrice = 0;
            if (jenis === 'Penyewaan') {
                const price = priceByAlatId.get(alat.id) || priceByNama.get(alat.nama) || null;
                if (!price) {
                    logger.warn({ alatId: item.alat_id, alat: alat?.nama, kategori }, 'Sewa: tidak ada tarif cocok, harga dianggap 0');
                }
                unitPrice = price ? Number(price.harga) : 0;

                // Staf boleh menutupi tarif (diskon/negosiasi), tapi harus tercatat.
                const override = Number(item.harga_satuan);
                if (item.harga_satuan !== undefined && item.harga_satuan !== null && override > 0 && override !== unitPrice) {
                    logger.warn({ alatId: item.alat_id, alat: alat?.nama, tarif: unitPrice, override, actorId }, 'Sewa: harga satuan dit override manual');
                    unitPrice = override;
                }
            }

            resolved.push({
                alat_id: item.alat_id,
                nama_alat: alat ? alat.nama : null,
                jumlah: qty,
                harga_satuan: unitPrice,
            });
            total += unitPrice * qty;
        }
        return { resolved, total };
    }

    /**
     * Header + item ditulis lewat RPC sewa_create: satu transaksi Postgres, jadi
     * tidak ada lagi header yatim atau stok tertahan tanpa transaksi. Guard stok
     * dan pencatatan kas (trigger 'Lunas') dijalankan database.
     */
    async createSewa(payload, userId) {
        const jenis = payload.jenis || 'Penyewaan';
        const kategori = payload.kategori || 'Umum';
        const { resolved, total } = await this.resolveItemPrices(payload.items, kategori, jenis, userId);

        const header = {
            nama_penyewa: payload.nama_penyewa,
            jenis,
            kategori,
            tanggal_penyewaan: payload.tanggal_penyewaan,
            tanggal_pengembalian: payload.tanggal_pengembalian,
            harga_sewa: jenis === 'Peminjaman'
                ? 0
                : (payload.harga_sewa !== undefined && payload.harga_sewa !== null ? payload.harga_sewa : total),
            status: payload.status || 'Belum Lunas',
            status_pengembalian: payload.status_pengembalian || 'Belum Mengembalikan',
            catatan: payload.catatan || null,
            jaminan: payload.jaminan || null,
            created_by: userId,
            updated_by: userId,
        };

        const result = unwrapRpc(await supabaseAdmin.rpc('sewa_create', {
            p_header: header,
            p_items: resolved,
        }), 'Transaksi sewa gagal dibuat');

        await this.notifyDeadlineForSewa(result.sewa);
        return this.getSewaById(result.sewa.id);
    }

    async updateSewa(id, payload, userId) {
        const existing = await this.getSewaById(id);
        const jenis = payload.jenis ?? existing.jenis;

        let resolved = null;
        let total = null;
        if (payload.items && Array.isArray(payload.items) && payload.items.length > 0) {
            const result = await this.resolveItemPrices(
                payload.items,
                payload.kategori ?? existing.kategori,
                jenis,
                userId
            );
            resolved = result.resolved;
            total = result.total;
        }

        // Item + harga ditulis atomik lebih dulu (guard stok ikut jalan), baru
        // field header yang lain. Tanpa items, harga tetap dari payload/terdahulu.
        if (resolved) {
            const hargaBaru = payload.harga_sewa !== undefined && payload.harga_sewa !== null
                ? Number(payload.harga_sewa)
                : total;
            unwrapRpc(await supabaseAdmin.rpc('sewa_replace_items', {
                p_sewa_id: id,
                p_items: resolved,
                p_harga_sewa: jenis === 'Peminjaman' ? 0 : hargaBaru,
            }), 'Item transaksi gagal diganti');
        }

        const updateData = {
            ...(payload.nama_penyewa !== undefined && { nama_penyewa: payload.nama_penyewa }),
            ...(payload.jenis !== undefined && { jenis: payload.jenis }),
            ...(payload.kategori !== undefined && { kategori: payload.kategori }),
            ...(payload.tanggal_penyewaan !== undefined && { tanggal_penyewaan: payload.tanggal_penyewaan }),
            ...(payload.tanggal_pengembalian !== undefined && { tanggal_pengembalian: payload.tanggal_pengembalian }),
            ...(payload.catatan !== undefined && { catatan: payload.catatan || null }),
            ...(payload.jaminan !== undefined && { jaminan: payload.jaminan || null }),
            ...(payload.status !== undefined && { status: payload.status }),
            ...(payload.status_pengembalian !== undefined && { status_pengembalian: payload.status_pengembalian }),
            updated_at: new Date().toISOString(),
            updated_by: userId,
        };
        if (!resolved && payload.harga_sewa !== undefined && payload.harga_sewa !== null) {
            updateData.harga_sewa = jenis === 'Peminjaman' ? 0 : Number(payload.harga_sewa);
        }
        if (jenis === 'Peminjaman') {
            updateData.harga_sewa = 0;
        }

        if (Object.keys(updateData).length > 2) {
            const { error } = await supabaseAdmin
                .from('sewa_alat')
                .update(updateData)
                .eq('id', id);
            if (error) throw error;
        }

        const updated = await this.getSewaById(id);
        await this.notifyDeadlineForSewa(updated);
        return updated;
    }

    /**
     * Menghapus transaksi. Database yang melepas stok (trigger item) dan
     * mencatat balik kas (trigger delete) — Node tidak boleh menghitung uang.
     */
    async deleteSewa(id) {
        const { data, error } = await supabaseAdmin
            .from('sewa_alat')
            .delete()
            .eq('id', id)
            .select('id');
        if (error) throw error;
        if (!data || data.length === 0) throw new NotFoundError('Transaksi sewa');
        return true;
    }

    /** Update status pembayaran (PATCH /sewa/:id/status). Kas dijaga trigger. */
    async updateSewaStatus(id, newStatus, userId) {
        const { data, error } = await supabaseAdmin
            .from('sewa_alat')
            .update({ status: newStatus, updated_at: new Date().toISOString(), updated_by: userId })
            .eq('id', id)
            .select()
            .single();
        if (error) throw error;
        if (!data) throw new NotFoundError('Transaksi sewa');
        return data;
    }

    /**
     * Update status pengembalian (PATCH /sewa/:id/return).
     * Mengubah status_pengembalian memicu trigger recalc: unit yang kembali ke
     * gudang langsung tersedia lagi untuk dipinjam/disewa.
     */
    async updateSewaReturnStatus(id, newStatus, userId) {
        const { data, error } = await supabaseAdmin
            .from('sewa_alat')
            .update({ status_pengembalian: newStatus, updated_at: new Date().toISOString(), updated_by: userId })
            .eq('id', id)
            .select()
            .single();
        if (error) throw error;
        if (!data) throw new NotFoundError('Transaksi sewa');
        return data;
    }

    // Notifikasi deadline

    /** Notifikasi ke semua user staf_alat untuk transaksi dengan deadline <= 1 hari. */
    async notifyDeadlineForSewa(sewa) {
        try {
            if (sewa.status_pengembalian === 'Sudah Mengembalikan') return;
            const daysLeft = daysBetween(todayStr(), sewa.tanggal_pengembalian);
            if (daysLeft > 1) return;

            const { data: staffUsers } = await supabaseAdmin
                .from('user_permissions')
                .select('user_id')
                .eq('permission', 'staf_alat');
            const userIds = [...new Set((staffUsers || []).map((s) => s.user_id))];

            const isOverdue = daysLeft < 0 || sewa.status === 'Terlambat';
            const title = isOverdue
                ? '⏰ Sewa Alat Terlambat Dikembalikan'
                : '📦 Deadline Pengembalian Alat Mendekat';
            const message = `${sewa.nama_penyewa} — ${sewa.jenis === 'Peminjaman' ? 'peminjaman' : 'sewa'} harus dikembalikan ${isOverdue ? `${Math.abs(daysLeft)} hari yang lalu (${sewa.tanggal_pengembalian})` : `besok/hari ini (${sewa.tanggal_pengembalian})`}.`;

            // Dedup 24 jam: scan harian tidak mengirim spam yang sama ke orang yang sama.
            const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
            const { data: recent } = await supabaseAdmin
                .from('notifications')
                .select('user_id')
                .eq('title', title)
                .eq('message', message)
                .gte('created_at', since24h);
            const alreadyNotified = new Set((recent || []).map((n) => n.user_id));

            for (const userId of userIds) {
                if (alreadyNotified.has(userId)) continue;
                await notificationService.create({
                    userId,
                    title,
                    message,
                    type: isOverdue ? 'error' : 'warning',
                    link: '/dashboard/admin/staff-alat?tab=sewa',
                });
            }
        } catch (err) {
            logger.error({ err, sewaId: sewa.id }, 'Failed to send deadline notification');
        }
    }

    /** Scan semua transaksi aktif, kirim notifikasi secara bulk (bebas N+1) untuk yang overdue/besok. */
    async scanDeadlinesAndNotify() {
        const { data: sewaList, error } = await supabaseAdmin
            .from('sewa_alat')
            .select('id, nama_penyewa, jenis, tanggal_pengembalian, status, status_pengembalian')
            .neq('status_pengembalian', 'Sudah Mengembalikan')
            .limit(500);
        if (error) throw error;

        const dueItems = (sewaList || [])
            .map((sewa) => ({ sewa, daysLeft: daysBetween(todayStr(), sewa.tanggal_pengembalian) }))
            .filter(({ daysLeft }) => daysLeft <= 1);
        if (dueItems.length === 0) return 0;

        const { data: staffUsers } = await supabaseAdmin
            .from('user_permissions')
            .select('user_id')
            .eq('permission', 'staf_alat');
        const userIds = [...new Set((staffUsers || []).map((s) => s.user_id))];
        if (userIds.length === 0) return 0;

        const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
        const { data: recent } = await supabaseAdmin
            .from('notifications')
            .select('user_id, title, message')
            .in('user_id', userIds)
            .gte('created_at', since24h);
        const dedupSet = new Set((recent || []).map((n) => `${n.user_id}|${n.title}|${n.message}`));

        const nowIso = new Date().toISOString();
        const rowsToInsert = [];
        for (const { sewa, daysLeft } of dueItems) {
            const isOverdue = daysLeft < 0 || sewa.status === 'Terlambat';
            const title = isOverdue
                ? '⏰ Sewa Alat Terlambat Dikembalikan'
                : '📦 Deadline Pengembalian Alat Mendekat';
            const message = `${sewa.nama_penyewa} - ${sewa.jenis === 'Peminjaman' ? 'peminjaman' : 'sewa'} harus dikembalikan ${isOverdue ? `${Math.abs(daysLeft)} hari yang lalu (${sewa.tanggal_pengembalian})` : `besok/hari ini (${sewa.tanggal_pengembalian})`}.`;
            for (const userId of userIds) {
                const key = `${userId}|${title}|${message}`;
                if (dedupSet.has(key)) continue;
                dedupSet.add(key);
                rowsToInsert.push({
                    user_id: userId,
                    title,
                    message,
                    type: isOverdue ? 'error' : 'warning',
                    link: '/dashboard/admin/staff-alat?tab=sewa',
                    is_read: false,
                    created_at: nowIso,
                });
            }
        }

        if (rowsToInsert.length > 0) {
            await supabaseAdmin.from('notifications').insert(rowsToInsert);
        }
        logger.info({ notified: dueItems.length, inserted: rowsToInsert.length }, 'Staff alat: deadline scan completed');
        return dueItems.length;
    }

    /** Auto-update status Terlambat untuk transaksi lewat deadline dalam 1 bulk update. */
    async markOverdueTransactions() {
        const { data: sewaList, error } = await supabaseAdmin
            .from('sewa_alat')
            .select('id, tanggal_pengembalian, status')
            .eq('status', 'Belum Lunas')
            .neq('status_pengembalian', 'Sudah Mengembalikan')
            .limit(500);
        if (error) throw error;

        const overdueIds = (sewaList || [])
            .filter((sewa) => daysBetween(todayStr(), sewa.tanggal_pengembalian) < 0 && sewa.status !== 'Terlambat')
            .map((sewa) => sewa.id);

        if (overdueIds.length > 0) {
            const { error: updErr } = await supabaseAdmin
                .from('sewa_alat')
                .update({ status: 'Terlambat', updated_at: new Date().toISOString() })
                .in('id', overdueIds);
            if (updErr) throw updErr;
            logger.info({ updated: overdueIds.length }, 'Staff alat: overdue transactions marked as Terlambat');
        }
        return overdueIds.length;
    }

    /** Statistik untuk dashboard staff alat. */
    async getDashboardStats() {
        const [{ data: alat }, { data: sewa }, profil] = await Promise.all([
            supabaseAdmin
                .from('inventaris_alat')
                .select('id, nama, gambar, kategori, kondisi, jumlah, jumlah_tersedia, is_available, is_enabled')
                .limit(500),
            supabaseAdmin
                .from('sewa_alat')
                .select('*, items:sewa_alat_items(*, alat:alat_id(id, nama, gambar, kategori, kondisi, jumlah))')
                .order('created_at', { ascending: false })
                .limit(500),
            this.getProfil(),
        ]);
        return { alat: alat || [], sewa: sewa || [], uangAlat: Number(profil.uang_alat) || 0 };
    }

    /** Helper lokal untuk dipakai dashboard. */
    async listAlatForModule() {
        const { data, error } = await supabaseAdmin
            .from('inventaris_alat')
            .select('*')
            .order('nama', { ascending: true });
        if (error) throw error;
        return data || [];
    }

    // Import tarif (Excel): batch upsert

    async importHargaSewa(items) {
        const validRows = [];
        const errors = [];
        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            const rowNum = i + 2;
            const nama = String(item.nama_alat || item.nama || '').trim();
            if (!nama) {
                errors.push({ row: rowNum, error: 'Nama alat wajib diisi' });
                continue;
            }
            const kategori = item.kategori === 'Paket Santri' ? 'Paket Santri' : 'Umum';
            const jumlah = Math.max(1, Number(item.jumlah) || 1);
            const harga = Math.max(0, Number(item.harga) || 0);
            validRows.push({ nama_alat: nama, kategori, jumlah, harga });
        }

        if (validRows.length === 0) {
            return { imported: [], failed: errors.length, errors };
        }

        const { data, error } = await supabaseAdmin
            .from('harga_sewa_alat')
            .insert(validRows)
            .select();
        if (error) throw error;
        return { imported: data || [], failed: errors.length, errors };
    }
}
