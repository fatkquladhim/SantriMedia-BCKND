import assert from 'node:assert/strict';
import test from 'node:test';
import { supabaseAdmin } from '../../config/supabase.js';
import { TasksService } from './tasks.service.js';

test('paginasi + pencarian tugas dikirim ke server, bukan disaring di memori', async (t) => {
    const originalFrom = supabaseAdmin.from;
    const filters = [];
    const chain = {};
    for (const method of ['select', 'eq', 'in', 'ilike', 'order', 'range']) {
        chain[method] = (...args) => {
            if (method !== 'select') filters.push([method, ...args]);
            return chain;
        };
    }
    chain.then = (resolve) => resolve({ data: [{ id: 't1' }], count: 137, error: null });
    supabaseAdmin.from = () => chain;
    t.after(() => {
        supabaseAdmin.from = originalFrom;
    });

    const { data, total } = await new TasksService().list({
        offset: 100, limit: 50, status: 'done', search: 'poster',
    });

    assert.equal(data.length, 1);
    assert.equal(total, 137);
    assert.deepEqual(filters, [
        ['eq', 'status', 'done'],
        ['ilike', 'judul', '%poster%'],
        ['order', 'created_at', { ascending: false }],
        ['range', 100, 149],
    ]);
});
