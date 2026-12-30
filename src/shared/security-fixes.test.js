import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizePostgrestFilter } from './sanitize.js';
import { shouldFallbackToAuthApi } from './jwtVerify.js';
import { supabaseAdmin } from '../config/supabase.js';
import { getById, updateMe } from '../modules/users/users.controller.js';
import { upsert as upsertGrade } from '../modules/grading/grading.controller.js';
import { GradingAssistantService } from '../modules/ai-agent/gradingAssistant.service.js';
import { validateAiBaseUrl } from '../config/openrouter.js';
import { remove as removeTask, updateStatus as updateTaskStatus, submitEvidence as submitTaskEvidence } from '../modules/tasks/tasks.controller.js';
import { TasksService } from '../modules/tasks/tasks.service.js';
import { DriveService } from '../modules/drive/drive.service.js';
import { NotificationService } from '../modules/notifications/notifications.service.js';
import { create as createAgenda, update as updateAgenda, remove as removeAgenda } from '../modules/agendas/agendas.controller.js';
import { UsersService } from '../modules/users/users.service.js';
import { accountActive } from '../middleware/accountActive.js';
import { AppError, ConflictError, ForbiddenError, NotFoundError } from './errors.js';
import { flushAudit } from './audit.js';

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

test('UsersService.generatePasswordResetLink returns SSR token_hash recovery link and rejects missing users', async () => {
    const originalFrom = supabaseAdmin.from;
    const originalGenerateLink = supabaseAdmin.auth.admin.generateLink;
    let profileResult = { data: { id: 'u1', email: 'santri@pesantren.id', full_name: 'Ahmad' }, error: null };

    supabaseAdmin.from = (table) => {
        if (table === 'audit_log') {
            return { insert: async () => ({ error: null }) };
        }
        return {
            select: () => ({
                eq: () => ({
                    maybeSingle: async () => profileResult,
                }),
            }),
        };
    };
    supabaseAdmin.auth.admin.generateLink = async ({ type, email }) => {
        assert.equal(type, 'recovery');
        assert.equal(email, 'santri@pesantren.id');
        return {
            data: {
                properties: {
                    hashed_token: 'tok_abc123',
                    action_link: 'https://supabase.example/verify?token=tok_abc123',
                },
            },
            error: null,
        };
    };

    try {
        const svc = new UsersService();
        const res = await svc.generatePasswordResetLink('u1', 'admin-1');
        assert.equal(res.email, 'santri@pesantren.id');
        assert.match(res.action_link, /\/auth\/callback\?token_hash=tok_abc123&type=recovery&next=\/reset-password$/);
        await flushAudit();

        profileResult = { data: null, error: null };
        await assert.rejects(
            svc.generatePasswordResetLink('missing', 'admin-1'),
            err => err instanceof NotFoundError
        );
    } finally {
        supabaseAdmin.from = originalFrom;
        supabaseAdmin.auth.admin.generateLink = originalGenerateLink;
    }
});

test('accountActive blocks inactive and banned accounts with distinct codes and reasons', () => {
    const run = (user) => {
        let statusCode = 200;
        let body = null;
        let nextCalled = false;
        accountActive(
            { user },
            {
                status(c) { statusCode = c; return this; },
                json(b) { body = b; return this; },
            },
            () => { nextCalled = true; }
        );
        return { statusCode, body, nextCalled };
    };

    const banned = run({ id: 'u1', status: 'banned', status_reason: 'Pelanggaran berat' });
    assert.equal(banned.statusCode, 403);
    assert.equal(banned.body.code, 'ACCOUNT_BANNED');
    assert.match(banned.body.message, /Pelanggaran berat/);
    assert.equal(banned.nextCalled, false);

    const inactive = run({ id: 'u2', status: 'inactive', status_reason: 'Alumni 2026' });
    assert.equal(inactive.statusCode, 403);
    assert.equal(inactive.body.code, 'ACCOUNT_INACTIVE');
    assert.match(inactive.body.message, /Alumni 2026/);
    assert.equal(inactive.nextCalled, false);
});

test('UsersService.updateStatus blocks self-ban and syncs Auth ban_duration', async () => {
    const svc = new UsersService();
    await assert.rejects(
        svc.updateStatus('admin-1', { status: 'banned' }, 'admin-1'),
        err => err instanceof ConflictError
    );

    const originalFrom = supabaseAdmin.from;
    const originalUpdateAuth = supabaseAdmin.auth.admin.updateUserById;
    const authCalls = [];

    supabaseAdmin.from = (table) => {
        if (table === 'audit_log') return { insert: async () => ({ error: null }) };
        return {
            select: () => ({
                eq: () => ({
                    maybeSingle: async () => ({ data: { id: 'u9', email: 'u9@pesantren.id', full_name: 'U9', status: 'active' }, error: null }),
                }),
            }),
            update: (payload) => ({
                eq: () => ({
                    select: () => ({
                        single: async () => ({ data: { id: 'u9', ...payload }, error: null }),
                    }),
                }),
            }),
        };
    };
    supabaseAdmin.auth.admin.updateUserById = async (uid, attrs) => {
        authCalls.push([uid, attrs]);
        return { data: {}, error: null };
    };

    try {
        await svc.updateStatus('u9', { status: 'banned', reason: 'Spam' }, 'admin-1');
        await svc.updateStatus('u9', { status: 'active' }, 'admin-1');
        assert.deepEqual(authCalls, [
            ['u9', { ban_duration: '876000h' }],
            ['u9', { ban_duration: 'none' }],
        ]);
        await flushAudit();
    } finally {
        supabaseAdmin.from = originalFrom;
        supabaseAdmin.auth.admin.updateUserById = originalUpdateAuth;
    }
});

test('TasksService.updateSocialMedia rejects tasks that are not done yet', async () => {
    const svc = new TasksService();
    const originalFrom = supabaseAdmin.from;
    supabaseAdmin.from = () => ({
        select: () => ({
            eq: () => ({
                single: async () => ({ data: { id: 't2', status: 'review' }, error: null }),
            }),
        }),
    });

    try {
        await assert.rejects(
            svc.updateSocialMedia('t2', { status: 'sudah_tayang', url: 'https://instagram.com/p/1' }, 'sosmed-1'),
            err => err instanceof ConflictError
        );
    } finally {
        supabaseAdmin.from = originalFrom;
    }
});

test('TasksService._purgeTaskRevisionImages removes storage files and marks comments archived', async () => {
    const svc = new TasksService();
    const originalFrom = supabaseAdmin.from;
    const originalStorageFrom = supabaseAdmin.storage.from;
    let removedPaths = [];
    let updatedPayload = null;
    let updatedIds = [];

    supabaseAdmin.from = () => ({
        select: () => ({
            eq: () => ({
                not: async () => ({
                    data: [
                        { id: 'c1', attachment_storage_path: 'revisions/t1/1.webp' },
                        { id: 'c2', attachment_storage_path: 'revisions/t1/2.webp' },
                    ],
                    error: null,
                }),
            }),
        }),
        update: (payload) => {
            updatedPayload = payload;
            return {
                in: async (_col, ids) => {
                    updatedIds = ids;
                    return { error: null };
                },
            };
        },
    });
    supabaseAdmin.storage.from = (bucket) => {
        assert.equal(bucket, 'task-revisions');
        return {
            remove: async (paths) => {
                removedPaths = paths;
                return { error: null };
            },
        };
    };

    try {
        const count = await svc._purgeTaskRevisionImages('t1');
        assert.equal(count, 2);
        assert.deepEqual(removedPaths, ['revisions/t1/1.webp', 'revisions/t1/2.webp']);
        assert.deepEqual(updatedIds, ['c1', 'c2']);
        assert.equal(updatedPayload.attachment_archived, true);
        assert.equal(updatedPayload.attachment_url, null);
        assert.equal(updatedPayload.attachment_storage_path, null);
    } finally {
        supabaseAdmin.from = originalFrom;
        supabaseAdmin.storage.from = originalStorageFrom;
    }
});

test('TasksController blocks starting or submitting a task scheduled in the future', async () => {
    const originalFrom = supabaseAdmin.from;
    const futureIso = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    supabaseAdmin.from = () => ({
        select: () => ({
            eq: () => ({
                single: async () => ({
                    data: {
                        id: 't-future',
                        status: 'todo',
                        assigned_to: 'u1',
                        divisi_id: 'div-1',
                        scheduled_at: futureIso,
                    },
                    error: null,
                }),
            }),
        }),
    });

    try {
        let startErr = null;
        await updateTaskStatus(
            {
                params: { id: 't-future' },
                body: { status: 'in_progress' },
                user: { id: 'u1', base_role: 'user', divisi_id: 'div-1', permissions: [] },
            },
            { status: () => ({ json: () => {} }) },
            (err) => { startErr = err; }
        );
        assert.ok(startErr instanceof ConflictError);

        let submitErr = null;
        await submitTaskEvidence(
            {
                params: { id: 't-future' },
                body: { evidence_url: 'https://drive.google.com/file/d/abc/view' },
                user: { id: 'u1', base_role: 'user', divisi_id: 'div-1', permissions: [] },
            },
            { status: () => ({ json: () => {} }) },
            (err) => { submitErr = err; }
        );
        assert.ok(submitErr instanceof ConflictError);
    } finally {
        supabaseAdmin.from = originalFrom;
    }
});

test('NotificationService.deleteAll respects onlyRead flag when deleting read notifications', async () => {
    const originalFrom = supabaseAdmin.from;
    const eqCalls = [];
    const chain = {
        delete() { return chain; },
        eq(col, val) { eqCalls.push([col, val]); return chain; },
        then(resolve) { return resolve({ error: null }); },
    };
    supabaseAdmin.from = () => chain;

    try {
        await new NotificationService().deleteAll('u1', { onlyRead: true });
        assert.deepEqual(eqCalls, [['user_id', 'u1'], ['is_read', true]]);
    } finally {
        supabaseAdmin.from = originalFrom;
    }
});

test('AgendasController blocks ketua_divisi from mutating global or other-division agendas', async () => {
    const originalFrom = supabaseAdmin.from;
    supabaseAdmin.from = () => ({
        select: () => ({
            eq: () => ({
                maybeSingle: async () => ({
                    data: {
                        id: 'ag-global',
                        judul: 'Rapat Akbar Pesantren',
                        divisi_id: null,
                        mulai_at: new Date().toISOString(),
                        selesai_at: null,
                    },
                    error: null,
                }),
            }),
        }),
    });

    const ketuaUser = { id: 'k1', base_role: 'user', divisi_id: 'div-a', dynamic_permissions: ['ketua_divisi'] };
    try {
        let createErr = null;
        await createAgenda(
            { body: { judul: 'Rapat Divisi B', divisi_id: 'div-b', mulai_at: new Date().toISOString() }, user: ketuaUser },
            { status: () => ({ json: () => {} }) },
            (err) => { createErr = err; }
        );
        assert.ok(createErr instanceof ForbiddenError);

        let updateErr = null;
        await updateAgenda(
            { params: { id: 'ag-global' }, body: { judul: 'Ubah Global' }, user: ketuaUser },
            { json: () => {} },
            (err) => { updateErr = err; }
        );
        assert.ok(updateErr instanceof ForbiddenError);

        let deleteErr = null;
        await removeAgenda(
            { params: { id: 'ag-global' }, user: ketuaUser },
            { json: () => {} },
            (err) => { deleteErr = err; }
        );
        assert.ok(deleteErr instanceof ForbiddenError);
    } finally {
        supabaseAdmin.from = originalFrom;
    }
});

test('AgendasController allows cross-division staff (staf_kantor/sdm/staf_alat/staf_sosmed) to create division-targeted agendas', async () => {
    const originalFrom = supabaseAdmin.from;
    let insertedPayload = null;
    supabaseAdmin.from = (table) => {
        if (table === 'agendas') {
            return {
                insert: (payload) => {
                    insertedPayload = payload;
                    return {
                        select: () => ({
                            single: async () => ({
                                data: { id: 'ag-cyber', ...payload, divisi: { id: 'div-cyber', nama: 'Cyber' } },
                                error: null,
                            }),
                        }),
                    };
                },
            };
        }
        return { select: () => ({ eq: () => ({ neq: () => ({ eq: async () => ({ data: [], error: null }) }) }) }) };
    };

    const stafKantorUser = { id: 'staf-1', base_role: 'user', divisi_id: 'div-video', dynamic_permissions: ['staf_kantor'] };
    let statusCode = null;
    let responseBody = null;
    try {
        await createAgenda(
            {
                body: {
                    judul: 'Kumpul Anggota Cyber di MM',
                    divisi_id: 'div-cyber',
                    mulai_at: '2027-01-01T15:00:00.000Z',
                    lokasi: 'MM',
                    notify_members: false,
                },
                user: stafKantorUser,
            },
            {
                status(code) { statusCode = code; return this; },
                json(body) { responseBody = body; return this; },
            },
            (err) => { throw err; }
        );
        assert.equal(statusCode, 201);
        assert.equal(insertedPayload.divisi_id, 'div-cyber');
        assert.equal(responseBody?.data?.divisi?.nama, 'Cyber');
    } finally {
        supabaseAdmin.from = originalFrom;
    }
});


test('UsersController.updateMe blocks self-service divisi_id change after onboarding', async () => {
    let errCaught = null;
    await updateMe(
        {
            body: { divisi_id: 'div-b' },
            user: {
                id: 'u1',
                base_role: 'user',
                is_profile_complete: true,
                divisi_id: 'div-a',
                full_name: 'Santri',
                no_hp: '08123456789',
                alamat: 'Asrama',
            },
        },
        { status: () => ({ json: () => {} }) },
        (err) => { errCaught = err; }
    );
    assert.ok(errCaught instanceof ForbiddenError);
});

test('validateAiBaseUrl blocks IPv4-mapped IPv6 hex SSRF addresses', () => {
    assert.throws(() => validateAiBaseUrl('https://[::ffff:127.0.0.1]/v1', 'production'));
    assert.throws(() => validateAiBaseUrl('https://[::ffff:169.254.169.254]/latest', 'production'));
    assert.throws(() => validateAiBaseUrl('https://[fe90::1]/v1', 'production'));
    assert.equal(validateAiBaseUrl('https://openrouter.ai/api/v1/chat/completions', 'production'), 'https://openrouter.ai/api/v1');
});

test('DriveService.saveUserConfig validates Google Client ID format and rejects malformed secrets', async () => {
    const svc = new DriveService();
    await assert.rejects(() => svc.saveUserConfig('u1', { clientId: 'invalid-id', clientSecret: 'GOCSPX-12345678' }));
    await assert.rejects(() => svc.saveUserConfig('u1', { clientId: '1234567890.apps.googleusercontent.com', clientSecret: 'short' }));
});
