import assert from 'node:assert/strict';
import test from 'node:test';
import { supabaseAdmin } from '../../config/supabase.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../../shared/errors.js';
import { MAX_AKTIF_PINJAMAN_PER_USER } from '../../config/constants.js';
import { NotificationService } from '../notifications/notifications.service.js';
import { InventarisService } from './inventaris.service.js';

const loan = {
    id: 'loan-id',
    alat_id: 'alat-id',
    user_id: 'user-id',
    status: 'approved',
};

test('inventory writes map the manual availability field to is_enabled', async (t) => {
    const originalFrom = supabaseAdmin.from;
    const originalRpc = supabaseAdmin.rpc;
    const writes = [];
    const rpcCalls = [];

    const alatChain = {
        select() { return alatChain; },
        eq() { return alatChain; },
        insert(values) { writes.push(values); return alatChain; },
        update(values) { writes.push(values); return alatChain; },
        single: async () => ({ data: { id: 'alat-id', jumlah_tersedia: 2 }, error: null }),
        maybeSingle: async () => ({ data: { id: 'alat-id', jumlah: 2, jumlah_tersedia: 2, is_enabled: true }, error: null }),
        then: (resolve) => resolve({ data: null, error: null }),
    };

    supabaseAdmin.from = (table) => {
        if (table === 'kategori_alat') {
            return {
                select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { nama: 'Kamera' }, error: null }) }) }),
            };
        }
        assert.equal(table, 'inventaris_alat');
        return alatChain;
    };
    supabaseAdmin.rpc = async (name, args) => {
        rpcCalls.push({ name, args });
        return { data: [], error: null };
    };
    t.after(() => {
        supabaseAdmin.from = originalFrom;
        supabaseAdmin.rpc = originalRpc;
    });

    const service = new InventarisService();
    await service.createAlat({ nama: 'Kamera', kategori: 'Kamera', is_available: false });
    await service.updateAlat('alat-id', { is_enabled: true, is_available: false });

    assert.equal(writes[0].is_enabled, false);
    assert.equal('is_available' in writes[0], false);
    assert.equal(writes[1].is_enabled, true);
    assert.equal('is_available' in writes[1], false);
    // jumlah_tersedia tidak pernah dihitung di Node setelah update; DB yang menurunkan ulang.
    assert.equal('jumlah_tersedia' in writes[1], false);
    assert.deepEqual(rpcCalls.map(call => call.name), ['recalc_alat_stock']);
    assert.deepEqual(rpcCalls[0].args, { p_alat_ids: ['alat-id'] });
});

test('inventory write rejects a kategori that is not in the dictionary', async (t) => {
    const originalFrom = supabaseAdmin.from;
    const writes = [];

    supabaseAdmin.from = (table) => {
        if (table === 'kategori_alat') {
            return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
        }
        if (table === 'inventaris_alat') {
            return {
                insert(values) { writes.push(values); return this; },
                select: () => ({ single: async () => ({ data: values, error: null }) }),
            };
        }
        throw new Error(`Query tak terduga ke tabel ${table}`);
    };
    t.after(() => { supabaseAdmin.from = originalFrom; });

    await assert.rejects(
        new InventarisService().createAlat({ nama: 'Kamera', kategori: 'Bulan' }),
        error => error instanceof ConflictError && /kamus kategori/i.test(error.message)
    );
    assert.equal(writes.length, 0);
});

test('borrow requests are always inserted as pending without changing inventory stock', async (t) => {
    const originalFrom = supabaseAdmin.from;
    const originalRpc = supabaseAdmin.rpc;
    let inserted;
    const writes = [];
    const rpcCalls = [];

    const loanChain = {
        inserted: null,
        select() { return loanChain; },
        eq() { return loanChain; },
        in() { return loanChain; },
        insert(values) { inserted = values; writes.push({ table: 'peminjaman_alat', values }); return loanChain; },
        maybeSingle: async () => ({ data: null, error: null }),
        single: async () => ({ data: { ...inserted, id: 'loan-id', alat: { nama: 'Kamera' } }, error: null }),
        then: (resolve) => resolve({ data: null, count: 0, error: null }),
    };

    supabaseAdmin.rpc = async (name, args) => {
        rpcCalls.push({ name, args });
        if (name === 'alat_units_held') return { data: 0, error: null };
        return { data: null, error: null };
    };
    supabaseAdmin.from = (table) => {
        if (table === 'inventaris_alat') {
            return {
                select: () => ({
                    eq: () => ({
                        maybeSingle: async () => ({
                            data: { id: 'alat-id', nama: 'Kamera', jumlah: 2, jumlah_tersedia: 2, is_enabled: true },
                            error: null,
                        }),
                    }),
                }),
            };
        }
        if (table === 'user_permissions') {
            return { select: () => ({ eq: async () => ({ data: [], error: null }) }) };
        }
        assert.equal(table, 'peminjaman_alat');
        return loanChain;
    };
    t.after(() => {
        supabaseAdmin.from = originalFrom;
        supabaseAdmin.rpc = originalRpc;
    });

    const service = new InventarisService();
    await service.requestBorrow({
        alat_id: 'alat-id',
        user_id: 'user-id',
        estimasi_kembali: '2026-10-17T00:00:00.000Z',
        status: 'approved',
        approved_by: 'attacker-id',
    });

    assert.equal(inserted.status, 'pending');
    assert.equal('approved_by' in inserted, false);
    assert.equal(writes.length, 1);
    assert.deepEqual([...new Set(rpcCalls.map(call => call.name))], ['alat_units_held']);
});

test('approval reports a no-stock database conflict without a separate stock write', async (t) => {
    const originalRpc = supabaseAdmin.rpc;
    const calls = [];
    supabaseAdmin.rpc = async (...args) => {
        calls.push(args);
        return { data: null, error: { code: 'P0001', message: 'Stok alat tidak tersedia' } };
    };
    t.after(() => { supabaseAdmin.rpc = originalRpc; });

    const service = new InventarisService();
    await assert.rejects(
        service.approveBorrow('loan-id', 'staff-id'),
        error => error instanceof ConflictError && error.statusCode === 409
    );
    assert.deepEqual(calls, [[
        'transition_peminjaman_alat',
        {
            p_peminjaman_id: 'loan-id',
            p_action: 'approve',
            p_actor_id: 'staff-id',
            p_catatan: null,
        },
    ]]);
});

test('concurrent approvals of one pending loan yield at most one successful transition', async (t) => {
    const originalRpc = supabaseAdmin.rpc;
    const originalCreate = NotificationService.prototype.create;
    let status = 'pending';
    let available = 1;
    let calls = 0;

    supabaseAdmin.rpc = async (_name, args) => {
        calls += 1;
        await new Promise(resolve => setImmediate(resolve));
        if (args.p_action !== 'approve' || status !== 'pending' || available < 1) {
            return { data: null, error: { code: 'P0001', message: 'Peminjaman sudah diproses' } };
        }
        status = 'approved';
        available -= 1;
        return {
            data: { loan: { ...loan, status }, user_id: loan.user_id, alat_nama: 'Kamera' },
            error: null,
        };
    };
    NotificationService.prototype.create = async () => {};
    t.after(() => {
        supabaseAdmin.rpc = originalRpc;
        NotificationService.prototype.create = originalCreate;
    });

    const service = new InventarisService();
    const results = await Promise.allSettled([
        service.approveBorrow('loan-id', 'staff-a'),
        service.approveBorrow('loan-id', 'staff-b'),
    ]);

    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(results.filter(result => result.status === 'rejected' && result.reason instanceof ConflictError).length, 1);
    assert.equal(status, 'approved');
    assert.equal(available, 0);
    assert.equal(calls, 2);
});

test('concurrent returns of one approved loan increment stock only once', async (t) => {
    const originalRpc = supabaseAdmin.rpc;
    const originalCreate = NotificationService.prototype.create;
    let status = 'approved';
    let returns = 0;

    supabaseAdmin.rpc = async (_name, args) => {
        await new Promise(resolve => setImmediate(resolve));
        if (args.p_action !== 'return' || status !== 'approved') {
            return { data: null, error: { code: 'P0001', message: 'Hanya peminjaman yang disetujui dapat dikembalikan' } };
        }
        status = 'dikembalikan';
        returns += 1;
        return {
            data: {
                loan: { ...loan, status, actual_kembali: '2026-10-16T00:00:00.000Z' },
                user_id: loan.user_id,
                alat_nama: 'Kamera',
            },
            error: null,
        };
    };
    NotificationService.prototype.create = async () => {};
    t.after(() => {
        supabaseAdmin.rpc = originalRpc;
        NotificationService.prototype.create = originalCreate;
    });

    const service = new InventarisService();
    const results = await Promise.allSettled([
        service.returnItem('loan-id'),
        service.returnItem('loan-id'),
    ]);

    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(results.filter(result => result.status === 'rejected' && result.reason instanceof ConflictError).length, 1);
    assert.equal(status, 'dikembalikan');
    assert.equal(returns, 1);
});

test('return transition uses the database default for the optional actor argument', async (t) => {
    const originalRpc = supabaseAdmin.rpc;
    const originalCreate = NotificationService.prototype.create;
    let rpcArgs;
    supabaseAdmin.rpc = async (...args) => {
        rpcArgs = args;
        return {
            data: {
                loan: { ...loan, status: 'dikembalikan' },
                user_id: loan.user_id,
                alat_nama: 'Kamera',
            },
            error: null,
        };
    };
    NotificationService.prototype.create = async () => {};
    t.after(() => {
        supabaseAdmin.rpc = originalRpc;
        NotificationService.prototype.create = originalCreate;
    });

    await new InventarisService().returnItem('loan-id');

    assert.equal(rpcArgs[0], 'transition_peminjaman_alat');
    assert.equal(rpcArgs[1].p_action, 'return');
    assert.equal(rpcArgs[1].p_peminjaman_id, 'loan-id');
    assert.equal(rpcArgs[1].p_actor_id, undefined);
});

test('rejection is delegated to the atomic transition without stock-side API writes', async (t) => {
    const originalRpc = supabaseAdmin.rpc;
    const originalCreate = NotificationService.prototype.create;
    const calls = [];
    supabaseAdmin.rpc = async (...args) => {
        calls.push(args);
        return {
            data: { loan: { ...loan, status: 'rejected' }, user_id: loan.user_id, alat_nama: 'Kamera' },
            error: null,
        };
    };
    NotificationService.prototype.create = async () => {};
    t.after(() => {
        supabaseAdmin.rpc = originalRpc;
        NotificationService.prototype.create = originalCreate;
    });

    const service = new InventarisService();
    const rejected = await service.rejectBorrow('loan-id', 'staff-id', 'Tidak tersedia');

    assert.equal(rejected.status, 'rejected');
    assert.equal(calls.length, 1);
    assert.equal(calls[0][1].p_action, 'reject');
    assert.equal(calls[0][1].p_catatan, 'Tidak tersedia');
});

/** Dunia query requestBorrow: satu alat, isinya pengajuan yang sudah ada, dan unit yang ditahan. */
function mockBorrowWorld(t, { alat, ditahan = 0, pendingLama = null, aktif = 0 }) {
    const originalFrom = supabaseAdmin.from;
    const originalRpc = supabaseAdmin.rpc;
    const writes = [];

    const loanChain = {
        select() { return loanChain; },
        eq() { return loanChain; },
        in() { return loanChain; },
        insert(values) { writes.push(values); return loanChain; },
        maybeSingle: async () => ({ data: pendingLama, error: null }),
        single: async () => ({ data: { ...writes.at(-1), id: 'loan-id', alat: { nama: alat.nama } }, error: null }),
        then: (resolve) => resolve({ data: null, count: aktif, error: null }),
    };

    supabaseAdmin.rpc = async (name) => {
        if (name === 'alat_units_held') return { data: ditahan, error: null };
        return { data: null, error: null };
    };
    supabaseAdmin.from = (table) => {
        if (table === 'inventaris_alat') {
            return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: alat, error: null }) }) }) };
        }
        if (table === 'user_permissions') {
            return { select: () => ({ eq: async () => ({ data: [], error: null }) }) };
        }
        assert.equal(table, 'peminjaman_alat');
        return loanChain;
    };
    t.after(() => {
        supabaseAdmin.from = originalFrom;
        supabaseAdmin.rpc = originalRpc;
    });

    return { writes };
}

const Kamera = { id: 'alat-id', nama: 'Kamera', jumlah: 2, jumlah_tersedia: 2, is_enabled: true };
const pinjamanBaru = { alat_id: 'alat-id', user_id: 'user-id', estimasi_kembali: '2026-11-01T00:00:00.000Z' };

test('borrow request refuses a tool that is switched off, before touching anything', async (t) => {
    const { writes } = mockBorrowWorld(t, { alat: { ...Kamera, is_enabled: false } });

    await assert.rejects(
        new InventarisService().requestBorrow(pinjamanBaru),
        error => error instanceof ConflictError && /tidak tersedia/i.test(error.message)
    );
    assert.equal(writes.length, 0);
});

test('borrow request refuses when every unit is already held', async (t) => {
    const { writes } = mockBorrowWorld(t, { alat: Kamera, ditahan: 2 });

    await assert.rejects(
        new InventarisService().requestBorrow(pinjamanBaru),
        error => error instanceof ConflictError && /ditahan \(2 dari 2\)/.test(error.message)
    );
    assert.equal(writes.length, 0);
});

test('borrow request refuses a duplicate pending request for the same tool', async (t) => {
    const { writes } = mockBorrowWorld(t, { alat: Kamera, pendingLama: { id: 'loan-lama' } });

    await assert.rejects(
        new InventarisService().requestBorrow(pinjamanBaru),
        error => error instanceof ConflictError && /sudah ada/i.test(error.message)
    );
    assert.equal(writes.length, 0);
});

test('borrow request refuses once the active quota is used up', async (t) => {
    const { writes } = mockBorrowWorld(t, { alat: Kamera, aktif: MAX_AKTIF_PINJAMAN_PER_USER });

    await assert.rejects(
        new InventarisService().requestBorrow(pinjamanBaru),
        error => error instanceof ConflictError && new RegExp(String(MAX_AKTIF_PINJAMAN_PER_USER)).test(error.message)
    );
    assert.equal(writes.length, 0);
});

/** Peminjaman milik orang lain, dibaca lewat from('peminjaman_alat').select().eq().maybeSingle(). */
function mockLoanRead(t, row) {
    const originalFrom = supabaseAdmin.from;
    const originalRpc = supabaseAdmin.rpc;
    const calls = [];

    supabaseAdmin.from = () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }) });
    supabaseAdmin.rpc = async (...args) => {
        calls.push(args);
        return { data: { loan: { ...loan, status: 'rejected', catatan: 'Dibatalkan oleh peminjam' } }, error: null };
    };
    t.after(() => {
        supabaseAdmin.from = originalFrom;
        supabaseAdmin.rpc = originalRpc;
    });
    return { calls };
}

test('member cannot cancel a loan that belongs to someone else', async (t) => {
    const { calls } = mockLoanRead(t, { id: 'loan-id', user_id: 'user-lain', status: 'pending' });

    await assert.rejects(
        new InventarisService().cancelBorrow('loan-id', 'user-id', { isStaff: false }),
        error => error instanceof ForbiddenError && error.statusCode === 403
    );
    assert.equal(calls.length, 0);
});

test('cancelling an unknown loan reports not found', async (t) => {
    mockLoanRead(t, null);

    await assert.rejects(
        new InventarisService().cancelBorrow('loan-id', 'user-id', { isStaff: false }),
        error => error instanceof NotFoundError && error.statusCode === 404
    );
});

test('owner cancel goes through the atomic transition without writing stock', async (t) => {
    const originalCreate = NotificationService.prototype.create;
    NotificationService.prototype.create = async () => {};
    const { calls } = mockLoanRead(t, { id: 'loan-id', user_id: 'user-id', status: 'pending' });
    t.after(() => { NotificationService.prototype.create = originalCreate; });

    const result = await new InventarisService().cancelBorrow('loan-id', 'user-id', { isStaff: false });

    assert.equal(result.status, 'rejected');
    assert.equal(calls[0][0], 'transition_peminjaman_alat');
    assert.equal(calls[0][1].p_action, 'cancel');
    assert.equal(calls[0][1].p_actor_id, 'user-id');
});

/** Dunia query deleteAlat: riwayat peminjaman/sewa per alat, plus penulisan arsip. */
function mockDeleteWorld(t, { alat = Kamera, aktif = 0, riwayat = 0, riwayatSewa = 0, deleteError = null } = {}) {
    const originalFrom = supabaseAdmin.from;
    const originalRpc = supabaseAdmin.rpc;
    const writes = [];
    const state = { deleted: false, lastOp: null, queryPeminjaman: 0 };

    const loanChain = {
        select() { return loanChain; },
        eq() { return loanChain; },
        in() { return loanChain; },
        then: (resolve) => resolve({
            data: null,
            count: state.queryPeminjaman++ === 0 ? aktif : riwayat,
            error: null,
        }),
    };
    const alatChain = {
        select() { return alatChain; },
        eq() { return alatChain; },
        update(values) { writes.push(values); state.lastOp = 'update'; return alatChain; },
        delete() { state.deleted = true; state.lastOp = 'delete'; return alatChain; },
        maybeSingle: async () => ({ data: alat, error: null }),
        then: (resolve) => resolve({ data: null, error: state.lastOp === 'delete' ? deleteError : null }),
    };

    supabaseAdmin.from = (table) => {
        if (table === 'peminjaman_alat') return loanChain;
        if (table === 'sewa_alat_items') {
            return { select: () => ({ eq: async () => ({ data: null, count: riwayatSewa, error: null }) }) };
        }
        assert.equal(table, 'inventaris_alat');
        return alatChain;
    };
    supabaseAdmin.rpc = async () => ({ data: [], error: null });
    t.after(() => {
        supabaseAdmin.from = originalFrom;
        supabaseAdmin.rpc = originalRpc;
    });

    return { writes, isDeleted: () => state.deleted };
}

test('delete refuses while a peminjaman is still active', async (t) => {
    const { writes, isDeleted } = mockDeleteWorld(t, { aktif: 1 });

    await assert.rejects(
        new InventarisService().deleteAlat('alat-id'),
        error => error instanceof ConflictError && /masih punya 1 pengajuan\/peminjaman aktif/.test(error.message)
    );
    assert.equal(writes.length, 0);
    assert.equal(isDeleted(), false);
});

test('delete refuses when the tool itself is unknown', async (t) => {
    mockDeleteWorld(t, { alat: null });

    await assert.rejects(
        new InventarisService().deleteAlat('alat-id'),
        error => error instanceof NotFoundError && error.statusCode === 404
    );
});

test('delete archives a tool that still has transaction history', async (t) => {
    const { writes, isDeleted } = mockDeleteWorld(t, { riwayat: 3 });

    const result = await new InventarisService().deleteAlat('alat-id');

    assert.equal(result.archived, true);
    assert.equal(result.deleted, false);
    assert.equal(result.riwayat_peminjaman, 3);
    assert.deepEqual(writes.map(write => write.is_enabled), [false]);
    assert.equal(isDeleted(), false);
});

test('delete archives a tool still referenced by a tariff instead of failing raw', async (t) => {
    const { writes } = mockDeleteWorld(t, { deleteError: { code: '23503', message: 'violates foreign key constraint' } });

    const result = await new InventarisService().deleteAlat('alat-id');

    assert.equal(result.archived, true);
    assert.equal(writes.at(-1).is_enabled, false);
});

test('delete removes a tool that has no history at all', async (t) => {
    const { isDeleted } = mockDeleteWorld(t);

    const result = await new InventarisService().deleteAlat('alat-id');

    assert.equal(result.deleted, true);
    assert.equal(result.archived, false);
    assert.equal(isDeleted(), true);
});
