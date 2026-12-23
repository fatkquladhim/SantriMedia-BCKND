import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizePostgrestFilter } from './sanitize.js';
import { shouldFallbackToAuthApi } from './jwtVerify.js';
import { supabaseAdmin } from '../config/supabase.js';
import { getById } from '../modules/users/users.controller.js';
import { upsert as upsertGrade } from '../modules/grading/grading.controller.js';
import { GradingAssistantService } from '../modules/ai-agent/gradingAssistant.service.js';
import { remove as removeTask } from '../modules/tasks/tasks.controller.js';
import { UsersService } from '../modules/users/users.service.js';
import { AppError, ConflictError } from './errors.js';

test('sanitizePostgrestFilter strips .or() syntax delimiters and escapes LIKE wildcards', () => {
    assert.equal(sanitizePostgrestFilter('ahmad,id.not.is.null'), 'ahmadid.not.is.null');
    assert.equal(sanitizePostgrestFilter('foo(bar)*%test_1'), 'foobar\\%test\\_1');
    assert.equal(sanitizePostgrestFilter('  user@pesantren.id  '), 'user@pesantren.id');
});

test('shouldFallbackToAuthApi rejects definitive JWT errors and allows JWKS/network errors', () => {
    assert.equal(shouldFallbackToAuthApi({ code: 'ERR_JWT_EXPIRED' }), false);
    assert.equal(shouldFallbackToAuthApi({ code: 'ERR_JWS_INVALID' }), false);
    assert.equal(shouldFallbackToAuthApi({ code: 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED' }), false);
    assert.equal(shouldFallbackToAuthApi({ code: 'ERR_JWKS_TIMEOUT' }), true);
    assert.equal(shouldFallbackToAuthApi(new Error('fetch failed')), true);
});

test('UsersController.getById blocks ketua_divisi from viewing another division profile', async () => {
    const originalFrom = supabaseAdmin.from;
    supabaseAdmin.from = (table) => {
        if (table === 'profiles') {
            return {
                select: () => ({
                    eq: () => ({
                        single: async () => ({ data: { id: 'u2', divisi_id: 'div-B', full_name: 'Lain' }, error: null }),
                    }),
                }),
            };
        }
        return {
            select: () => ({
                eq: async () => ({ data: [], error: null }),
            }),
        };
    };

    try {
        let statusCode = 200;
        let payload = null;
        const res = {
            status(code) { statusCode = code; return this; },
            json(body) { payload = body; return this; },
        };
        const req = {
            params: { id: 'u2' },
            user: { id: 'k1', base_role: 'user', divisi_id: 'div-A', dynamic_permissions: ['ketua_divisi'] },
        };
        await getById(req, res, (err) => { throw err; });
        assert.equal(statusCode, 403);
        assert.equal(payload.success, false);
    } finally {
        supabaseAdmin.from = originalFrom;
    }
});

test('GradingController.upsert strips is_published and published_by from req.body', async () => {
    const originalFrom = supabaseAdmin.from;
    let captured = null;
    supabaseAdmin.from = () => ({
        upsert(data) {
            captured = data;
            return {
                select: () => ({
                    single: async () => ({ data: { id: 'g1', ...data }, error: null }),
                }),
            };
        },
    });

    try {
        let statusCode = 200;
        const res = {
            status(code) { statusCode = code; return this; },
            json() { return this; },
        };
        const req = {
            body: {
                user_id: 'u1',
                periode: '2026-12',
                skor_teknis: 90,
                grade: 'A',
                is_published: true,
                published_by: 'attacker',
            },
        };
        await upsertGrade(req, res, (err) => { throw err; });
        assert.equal(statusCode, 200);
        assert.equal(captured.grade, 'A');
        assert.equal('is_published' in captured, false);
        assert.equal('published_by' in captured, false);
    } finally {
        supabaseAdmin.from = originalFrom;
    }
});

test('GradingAssistantService.recommendGrade rejects invalid periode format before querying DB', async () => {
    const svc = new GradingAssistantService();
    await assert.rejects(
        svc.recommendGrade('u1', 'invalid-periode', { apiKey: 'sk-test' }),
        err => err instanceof AppError && err.statusCode === 400
    );
    await assert.rejects(
        svc.recommendGrade('u1', '2026-13', { apiKey: 'sk-test' }),
        err => err instanceof AppError && err.statusCode === 400
    );
});

test('TasksController.remove blocks hard-deleting a done task to preserve portfolio', async () => {
    const originalFrom = supabaseAdmin.from;
    supabaseAdmin.from = () => ({
        select: () => ({
            eq: () => ({
                single: async () => ({ data: { id: 't1', status: 'done', divisi_id: 'div-1' }, error: null }),
            }),
        }),
    });

    try {
        let forwardedErr = null;
        await removeTask(
            { params: { id: 't1' }, user: { id: 'admin-1', base_role: 'admin', dynamic_permissions: [] } },
            { status: () => ({ json: () => {} }) },
            (err) => { forwardedErr = err; }
        );
        assert.ok(forwardedErr instanceof ConflictError);
    } finally {
        supabaseAdmin.from = originalFrom;
    }
});

test('UsersService.list defaults to filtering status=active so rejected accounts do not leak', async () => {
    const originalFrom = supabaseAdmin.from;
    const eqCalls = [];
    const chain = {
        select() { return chain; },
        eq(col, val) { eqCalls.push([col, val]); return chain; },
        order() { return chain; },
        range: async () => ({ data: [], count: 0, error: null }),
    };
    supabaseAdmin.from = () => chain;

    try {
        await new UsersService().list({ limit: 20, offset: 0 });
        assert.deepEqual(eqCalls, [['status', 'active']]);
    } finally {
        supabaseAdmin.from = originalFrom;
    }
});
