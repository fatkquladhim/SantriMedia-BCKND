import test from 'node:test';
import assert from 'node:assert/strict';
import { supabaseAdmin } from '../../config/supabase.js';
import { IzinService } from './izin.service.js';
import { ConflictError, ForbiddenError } from '../../shared/errors.js';

const izinService = new IzinService();

function mockFrom(handler) {
    const original = supabaseAdmin.from;
    supabaseAdmin.from = handler;
    return () => { supabaseAdmin.from = original; };
}

test('IzinService.create forces status=pending and ignores injected status/approved_by', async () => {
    let inserted = null;
    const restore = mockFrom(() => ({
        insert(payload) {
            inserted = payload;
            return {
                select() {
                    return {
                        single: async () => ({ data: { id: 'izin-1', ...payload }, error: null }),
                    };
                },
            };
        },
    }));

    try {
        const res = await izinService.create({
            alasan: 'Liputan',
            tujuan: 'Aula',
            jam_keluar: '2026-12-21T20:00:00Z',
            estimasi_kembali: '2026-12-21T22:00:00Z',
            user_id: 'user-1',
            status: 'approved',
            approved_by: 'admin-1',
        });
        assert.equal(inserted.status, 'pending');
        assert.equal('approved_by' in inserted, false);
        assert.equal(res.status, 'pending');
    } finally {
        restore();
    }
});

test('IzinService.approve and reject block self-action and non-pending records', async () => {
    const staf = { id: 'staf-1', base_role: 'user', dynamic_permissions: ['staf_kantor'] };

    // Self-approve blocked
    let restore = mockFrom(() => ({
        select: () => ({
            eq: () => ({
                maybeSingle: async () => ({ data: { status: 'pending', user_id: 'staf-1' }, error: null }),
            }),
        }),
    }));
    try {
        await assert.rejects(izinService.approve('izin-1', staf, 'ok'), ForbiddenError);
        await assert.rejects(izinService.reject('izin-1', staf, 'no'), ForbiddenError);
    } finally {
        restore();
    }

    // Already approved cannot be rejected
    restore = mockFrom(() => ({
        select: () => ({
            eq: () => ({
                maybeSingle: async () => ({ data: { status: 'approved', user_id: 'santri-2' }, error: null }),
            }),
        }),
    }));
    try {
        await assert.rejects(izinService.approve('izin-1', staf, 'ok'), ConflictError);
        await assert.rejects(izinService.reject('izin-1', staf, 'no'), ConflictError);
    } finally {
        restore();
    }

    // Expired pending izin cannot be approved and gets auto-expired
    let expiredUpdate = null;
    restore = mockFrom(() => ({
        select: () => ({
            eq: () => ({
                maybeSingle: async () => ({
                    data: { status: 'pending', user_id: 'santri-2', estimasi_kembali: '2020-01-01T00:00:00Z' },
                    error: null,
                }),
            }),
        }),
        update(payload) {
            expiredUpdate = payload;
            return {
                eq: () => ({ eq: async () => ({ error: null }) }),
            };
        },
    }));
    try {
        await assert.rejects(izinService.approve('izin-old', staf, 'ok'), ConflictError);
        assert.equal(expiredUpdate?.status, 'rejected');
    } finally {
        restore();
    }
});
