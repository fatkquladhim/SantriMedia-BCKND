import assert from 'node:assert/strict';
import test from 'node:test';
import { supabaseAdmin } from '../../config/supabase.js';
import { RegistrationsService } from '../admin-registrations/registrations.service.js';
import { buildVerificationNotice } from '../../shared/email.service.js';

test('RegistrationsService.approve auto-confirms unverified email before activating via RPC', async () => {
    const service = new RegistrationsService();
    const calls = [];

    const origGetById = service.getById;
    const origUpdateUserById = supabaseAdmin.auth.admin.updateUserById;
    const origRpc = supabaseAdmin.rpc;

    service.getById = async (id) => ({
        id,
        email: 'santri-baru@example.com',
        full_name: null,
        status: 'pending',
        email_verified: false,
    });

    supabaseAdmin.auth.admin.updateUserById = async (uid, payload) => {
        calls.push({ op: 'updateUserById', uid, payload });
        return { data: { user: { id: uid } }, error: null };
    };

    supabaseAdmin.rpc = async (fn, params) => {
        calls.push({ op: 'rpc', fn, params });
        return {
            data: [{ id: params.p_user_id, nomor_induk: 'SM-2026-009', email: 'santri-baru@example.com', full_name: null }],
            error: null,
        };
    };

    try {
        const res = await service.approve('user-1', 'admin-1');
        assert.equal(res.verified_by_admin, true);
        assert.equal(res.nomor_induk, 'SM-2026-009');
        assert.equal(calls[0].op, 'updateUserById');
        assert.equal(calls[0].payload.email_confirm, true);
        assert.equal(calls[1].op, 'rpc');
        assert.equal(calls[1].fn, 'approve_registration');
        assert.equal(calls[2].op, 'updateUserById');
        assert.equal(calls[2].payload.user_metadata.account_status, 'active');
    } finally {
        service.getById = origGetById;
        supabaseAdmin.auth.admin.updateUserById = origUpdateUserById;
        supabaseAdmin.rpc = origRpc;
    }
});

import { AuthService } from './auth.service.js';

test('buildVerificationNotice differentiates sent vs rate-limited email states', () => {
    assert.match(buildVerificationNotice(true), /folder Spam/i);
    assert.match(buildVerificationNotice(false), /Kirim Ulang|Admin/i);
});

test('AuthService.register returns uniform neutral response for already-registered email (anti-enumeration)', async () => {
    const service = new AuthService();
    const origCheck = service.checkLeakedPassword;
    const origFrom = supabaseAdmin.from;

    service.checkLeakedPassword = async () => {};
    supabaseAdmin.from = (table) => {
        if (table === 'profiles') {
            return {
                select: () => ({
                    eq: () => ({
                        maybeSingle: async () => ({ data: { id: 'existing-id', status: 'active' }, error: null }),
                    }),
                }),
            };
        }
        return origFrom.call(supabaseAdmin, table);
    };

    try {
        const res = await service.register({ email: 'sudah-ada@example.com', password: 'StrongPassword99!' });
        assert.equal(res.email, 'sudah-ada@example.com');
        assert.equal(res.status, 'pending');
        assert.equal(res.email_sent, true);
        assert.equal(res.notice, buildVerificationNotice(true));
    } finally {
        service.checkLeakedPassword = origCheck;
        supabaseAdmin.from = origFrom;
    }
});
