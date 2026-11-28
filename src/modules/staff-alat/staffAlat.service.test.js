import assert from 'node:assert/strict';
import test from 'node:test';
import { supabaseAdmin } from '../../config/supabase.js';
import { StaffAlatService } from './staffAlat.service.js';

test('dashboard reads every page, fetches only unreturned rentals, and uses the ledger balance', async (t) => {
    const tools = Array.from({ length: 201 }, (_, index) => ({ id: index }));
    const rentals = [
        { id: 1, status_pengembalian: 'Belum Mengembalikan' },
        { id: 2, status_pengembalian: 'Sudah Mengembalikan' },
    ];
    t.mock.method(supabaseAdmin, 'from', (table) => {
        let rows = table === 'inventaris_alat' ? tools : rentals;
        return {
            select() { return this; },
            eq(field, value) { rows = rows.filter(row => row[field] === value); return this; },
            order(column) { assert.equal(column, 'id'); return this; },
            async range(start, end) { return { data: rows.slice(start, end + 1), error: null }; },
        };
    });
    t.mock.method(supabaseAdmin, 'rpc', async (name) => {
        assert.equal(name, 'kas_balance');
        return { data: 42000, error: null };
    });

    const stats = await new StaffAlatService().getDashboardStats();
    assert.equal(stats.alat.length, 201);
    assert.deepEqual(stats.sewa, [rentals[0]]);
    assert.equal(stats.uangAlat, 42000);
});

test('dashboard propagates read failures instead of showing empty totals', async (t) => {
    const failure = new Error('database unavailable');
    t.mock.method(supabaseAdmin, 'from', () => ({
        select() { return this; },
        eq() { return this; },
        order() { return this; },
        async range() { return { data: null, error: failure }; },
    }));
    t.mock.method(supabaseAdmin, 'rpc', async () => ({ data: 0, error: null }));
    await assert.rejects(new StaffAlatService().getDashboardStats(), failure);
});

test('rental reuses a tariff lookup across duplicate items and preserves manual overrides', async (t) => {
    const service = new StaffAlatService();
    const calls = [];
    t.mock.method(supabaseAdmin, 'from', () => ({
        select() { return this; },
        async in(_field, ids) {
            assert.deepEqual(ids, ['a', 'b']);
            return { data: ids.map(id => ({ id, nama: id })), error: null };
        },
    }));
    t.mock.method(service, 'findPrice', async (tool, category) => {
        assert.equal(category, 'Umum');
        calls.push(tool.id);
        return { harga: 1000 };
    });
    const result = await service.resolveItemPrices([
        { alat_id: 'a', jumlah: 2 },
        { alat_id: 'a', jumlah: 1, harga_satuan: 750 },
        { alat_id: 'b', jumlah: 1 },
    ], 'Umum', 'Penyewaan');
    assert.deepEqual(calls, ['a', 'b']);
    assert.deepEqual(result.resolved.map(item => item.harga_satuan), [1000, 750, 1000]);
    assert.equal(result.total, 3750);
});
