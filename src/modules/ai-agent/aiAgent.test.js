import assert from 'node:assert/strict';
import test from 'node:test';
import { chatCompletionWithFallback } from '../../config/openrouter.js';
import { maskApiKey } from './aiRouter.service.js';
import { AI_HISTORY_RETENTION_DAYS, buildConversationTitle } from './aiHistory.service.js';
import { getAllowedToolsForUser, buildOpenAiToolSchemas, getToolDefinition } from './aiTools.service.js';
import { buildKangAhmadSystemPrompt, normalizeAiPreferences } from './assistant.service.js';
import { AI_ATTACHMENT_RETENTION_DAYS, isValidAiAttachmentFile } from './aiAttachment.service.js';
import { TasksService } from '../tasks/tasks.service.js';
import { getAuthAttemptKey } from '../../middleware/rateLimiter.js';
import { scoreToGrade, clampTaskPoints } from '../../shared/gradingUtils.js';

test('chatCompletionWithFallback fails over on 429 and skips cooling-down candidates first', async () => {
    const calls = [];
    const errors = [];
    const successes = [];

    const mockFetch = async (url, init) => {
        const body = JSON.parse(init.body);
        calls.push({ url, model: body.model });
        if (body.model === 'model-rate-limited') {
            return new Response(JSON.stringify({ error: { message: 'Rate limit exceeded' } }), {
                status: 429,
                headers: { 'content-type': 'application/json' },
            });
        }
        return new Response(JSON.stringify({
            model: body.model,
            choices: [{ message: { content: 'Halo dari backup!' }, finish_reason: 'stop' }],
        }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
        });
    };

    const res = await chatCompletionWithFallback(
        [{ role: 'user', content: 'Tes' }],
        [
            { id: 'c0', providerId: 'groq', label: 'Cooling Down', baseUrl: 'https://1.1.1.1/v1', apiKey: 'k0', model: 'model-cool', cooldownUntil: new Date(Date.now() + 60_000).toISOString() },
            { id: 'c1', providerId: 'gemini', label: 'Primary', baseUrl: 'https://1.1.1.1/v1', apiKey: 'k1', model: 'model-rate-limited', cooldownUntil: null },
            { id: 'c2', providerId: 'openrouter', label: 'Backup', baseUrl: 'https://1.1.1.1/v1', apiKey: 'k2', model: 'model-backup', cooldownUntil: null },
        ],
        {
            fetchFn: mockFetch,
            onCandidateError: (c, _e, status) => errors.push({ id: c.id, status }),
            onCandidateSuccess: (c) => successes.push(c.id),
        }
    );

    assert.equal(res.content, 'Halo dari backup!');
    assert.equal(res.used_provider.label, 'Backup');
    assert.deepEqual(calls.map((c) => c.model), ['model-rate-limited', 'model-backup']);
    assert.deepEqual(errors, [{ id: 'c1', status: 429 }]);
    assert.deepEqual(successes, ['c2']);
    assert.equal(res.fallback_attempts.length, 1);
});

test('chatCompletionWithFallback retries without tools when upstream rejects tool calling', async () => {
    let sawTools = false;
    let sawNoTools = false;

    const mockFetch = async (_url, init) => {
        const body = JSON.parse(init.body);
        if (body.tools) {
            sawTools = true;
            return new Response(JSON.stringify({ error: { message: 'This model does not support tool calling' } }), {
                status: 400,
                headers: { 'content-type': 'application/json' },
            });
        }
        sawNoTools = true;
        return new Response(JSON.stringify({
            model: body.model,
            choices: [{ message: { content: 'Jawaban tanpa tools' }, finish_reason: 'stop' }],
        }), { status: 200 });
    };

    const res = await chatCompletionWithFallback(
        [{ role: 'user', content: 'Halo' }],
        [{ id: 'c1', providerId: 'openrouter', label: 'Free', baseUrl: 'https://1.1.1.1/v1', apiKey: 'k1', model: 'free-model' }],
        {
            fetchFn: mockFetch,
            tools: [{ type: 'function', function: { name: 'list_my_tasks', parameters: { type: 'object', properties: {} } } }],
        }
    );

    assert.equal(sawTools, true);
    assert.equal(sawNoTools, true);
    assert.equal(res.tools_degraded, true);
    assert.equal(res.content, 'Jawaban tanpa tools');
});

test('AI write tools are strictly scoped by base_role and dynamic_permissions', () => {
    const memberTools = getAllowedToolsForUser({ base_role: 'user', dynamic_permissions: [] }).map((t) => t.name);
    assert.equal(memberTools.includes('update_my_task_status'), true);
    assert.equal(memberTools.includes('create_izin_malam'), true);
    assert.equal(memberTools.includes('create_task'), false);
    assert.equal(memberTools.includes('process_izin_malam'), false);
    assert.equal(memberTools.includes('process_peminjaman_alat'), false);
    assert.equal(memberTools.includes('update_sosmed_publication'), false);

    const ketuaTools = getAllowedToolsForUser({ base_role: 'user', dynamic_permissions: ['ketua_divisi'] }).map((t) => t.name);
    assert.equal(ketuaTools.includes('create_task'), true);
    assert.equal(ketuaTools.includes('review_task'), true);
    assert.equal(ketuaTools.includes('create_agenda'), true);
    assert.equal(ketuaTools.includes('process_izin_malam'), false);

    const adminSchemas = buildOpenAiToolSchemas({ base_role: 'admin', dynamic_permissions: [] });
    assert.ok(adminSchemas.length >= 30);

    const sdmTools = getAllowedToolsForUser({ base_role: 'user', dynamic_permissions: ['sdm'] }).map((t) => t.name);
    assert.equal(sdmTools.includes('list_sdm_summary'), true);
    assert.equal(sdmTools.includes('upsert_member_grade'), true);
    assert.equal(sdmTools.includes('publish_grades'), true);
    assert.equal(sdmTools.includes('process_registration'), false);

    const alatTools = getAllowedToolsForUser({ base_role: 'user', dynamic_permissions: ['staf_alat'] }).map((t) => t.name);
    assert.equal(alatTools.includes('create_alat'), true);
    assert.equal(alatTools.includes('record_sewa_payment'), true);
    assert.equal(alatTools.includes('adjust_kas_alat'), true);
    assert.equal(alatTools.includes('manage_user_permission'), false);

    const adminTools = getAllowedToolsForUser({ base_role: 'admin', dynamic_permissions: [] }).map((t) => t.name);
    assert.equal(adminTools.includes('process_registration'), true);
    assert.equal(adminTools.includes('manage_divisi'), true);
    assert.equal(adminTools.includes('manage_user_permission'), true);
    assert.equal(adminTools.includes('update_user_account'), true);
});

test('scoreToGrade and clampTaskPoints map 1-100 accurately to Grades A-E', () => {
    assert.equal(scoreToGrade(100), 'A');
    assert.equal(scoreToGrade(85), 'A');
    assert.equal(scoreToGrade(84), 'B');
    assert.equal(scoreToGrade(70), 'B');
    assert.equal(scoreToGrade(69), 'C');
    assert.equal(scoreToGrade(55), 'C');
    assert.equal(scoreToGrade(54), 'D');
    assert.equal(scoreToGrade(40), 'D');
    assert.equal(scoreToGrade(39), 'E');
    assert.equal(scoreToGrade(1), 'E');
    assert.equal(clampTaskPoints(250), 100);
    assert.equal(clampTaskPoints(-5), 1);
    assert.equal(clampTaskPoints(78.6), 79);
});

test('AI history retention is fixed to 30 days and helper formatters work safely', () => {
    assert.equal(AI_HISTORY_RETENTION_DAYS, 30);
    assert.equal(buildConversationTitle('   '), 'Percakapan Baru');
    assert.equal(buildConversationTitle('Buat agenda rapat mingguan divisi desain'), 'Buat agenda rapat mingguan divisi desain');
    assert.equal(maskApiKey('sk-or-v1-1234567890abcdef'), 'sk-or-...cdef');
    assert.equal(maskApiKey('short'), 'sho***rt');
});

test('normalizeAiPreferences validates enum values and sanitizes custom instructions', () => {
    const clean = normalizeAiPreferences({
        tone: 'eksekutif',
        format: 'poin',
        length: 'singkat',
        custom_instructions: '  Selalu awali dengan ringkasan 1 kalimat.  ',
    });
    assert.deepEqual(clean, {
        tone: 'eksekutif',
        format: 'poin',
        length: 'singkat',
        custom_instructions: 'Selalu awali dengan ringkasan 1 kalimat.',
    });

    const fallback = normalizeAiPreferences({ tone: 'invalid', format: 'bad', length: 'huge' });
    assert.equal(fallback.tone, 'santri_ramah');
    assert.equal(fallback.format, 'otomatis');
    assert.equal(fallback.length, 'sedang');
});

test('AI attachment retention is 14 days and validates magic bytes strictly', () => {
    assert.equal(AI_ATTACHMENT_RETENTION_DAYS, 14);

    const pngBuf = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00]);
    assert.equal(
        isValidAiAttachmentFile({ originalname: 'desain.png', mimetype: 'image/png', buffer: pngBuf }),
        true
    );
    assert.equal(
        isValidAiAttachmentFile({ originalname: 'palsu.png', mimetype: 'image/png', buffer: Buffer.from('not-a-png') }),
        false
    );
    assert.equal(
        isValidAiAttachmentFile({ originalname: 'catatan.txt', mimetype: 'text/plain', buffer: Buffer.from('Halo santri') }),
        true
    );
    assert.equal(
        isValidAiAttachmentFile({ originalname: 'malware.exe', mimetype: 'application/octet-stream', buffer: Buffer.from('MZ') }),
        false
    );
});

test('buildKangAhmadSystemPrompt enforces natural greetings, consistent naming, and zero em dash', () => {
    const prompt = buildKangAhmadSystemPrompt(
        { role_label: 'Ketua Divisi', scope_summary: 'Data divisi Anda' },
        { tone: 'santri_ramah', format: 'otomatis', length: 'sedang', custom_instructions: '' }
    );
    assert.match(prompt, /Kang Nur/);
    assert.match(prompt, /Wa'alaikumussalam/);
    assert.match(prompt, /Bapak\/Ibu/);
    assert.match(prompt, /em dash/i);
    assert.equal(prompt.includes('\u2014'), false);
});

test('chatCompletionWithFallback degrades multimodal image payload for text-only models', async () => {
    let sawArrayContent = false;
    let sawStringContent = false;

    const mockFetch = async (_url, init) => {
        const body = JSON.parse(init.body);
        const userMsg = body.messages[0];
        if (Array.isArray(userMsg.content)) {
            sawArrayContent = true;
            return new Response(JSON.stringify({ error: { message: 'This model does not support image input' } }), {
                status: 400,
                headers: { 'content-type': 'application/json' },
            });
        }
        sawStringContent = true;
        return new Response(JSON.stringify({
            model: body.model,
            choices: [{ message: { content: 'Balasan teks fallback' }, finish_reason: 'stop' }],
        }), { status: 200 });
    };

    const res = await chatCompletionWithFallback(
        [{ role: 'user', content: [{ type: 'text', text: 'Cek gambar' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }] }],
        [{ id: 'c1', providerId: 'groq', label: 'Groq', baseUrl: 'https://1.1.1.1/v1', apiKey: 'k1', model: 'llama-3.3-70b' }],
        { fetchFn: mockFetch }
    );

    assert.equal(sawArrayContent, true);
    assert.equal(sawStringContent, true);
    assert.equal(res.vision_degraded, true);
    assert.equal(res.content, 'Balasan teks fallback');
});

test('AI tools enforce state-machine and block self-approval (SEC-01 & SEC-02)', async () => {
    const origGetById = TasksService.prototype.getById;
    const taskUuid = '11111111-1111-4111-8111-111111111111';
    const ketuaUser = {
        id: '22222222-2222-4222-8222-222222222222',
        base_role: 'user',
        divisi_id: '33333333-3333-4333-8333-333333333333',
        dynamic_permissions: ['ketua_divisi'],
    };

    try {
        // SEC-01: completed task must not transition back to review
        TasksService.prototype.getById = async () => ({
            id: taskUuid,
            judul: 'Tugas Selesai',
            assigned_to: ketuaUser.id,
            divisi_id: ketuaUser.divisi_id,
            status: 'done',
        });
        const updateTool = getToolDefinition('update_my_task_status');
        await assert.rejects(
            () => updateTool.execute(ketuaUser, { task_id: taskUuid, status: 'review' }),
            /tidak dapat diubah lagi/i
        );

        // SEC-02: ketua_divisi must not approve their own assigned task
        TasksService.prototype.getById = async () => ({
            id: taskUuid,
            judul: 'Tugas Milik Ketua',
            assigned_to: ketuaUser.id,
            divisi_id: ketuaUser.divisi_id,
            status: 'review',
        });
        const reviewTool = getToolDefinition('review_task');
        await assert.rejects(
            () => reviewTool.execute(ketuaUser, { task_id: taskUuid, decision: 'approve' }),
            /tidak dapat menyetujui atau merevisi tugas milik sendiri/i
        );

        // SEC-03: AI create_task blocks assigning tasks to Admin and blocks Ketua self-assignment
        const origGetAssignee = TasksService.prototype.getAssignee;
        try {
            const createTool = getToolDefinition('create_task');
            const adminUuid = '44444444-4444-4444-8444-444444444444';
            TasksService.prototype.getAssignee = async () => ({
                id: adminUuid,
                divisi_id: ketuaUser.divisi_id,
                base_role: 'admin',
            });
            await assert.rejects(
                () => createTool.execute(ketuaUser, { judul: 'Tugas Admin', assigned_to: adminUuid }),
                /Admin tidak dapat menerima penugasan/i
            );

            TasksService.prototype.getAssignee = async () => ({
                id: ketuaUser.id,
                divisi_id: ketuaUser.divisi_id,
                base_role: 'user',
            });
            await assert.rejects(
                () => createTool.execute(ketuaUser, { judul: 'Tugas Diri Sendiri', assigned_to: ketuaUser.id }),
                /tidak dapat menugaskan tugas baru ke diri sendiri/i
            );

            await assert.rejects(
                () => updateTool.execute({ id: adminUuid, base_role: 'admin' }, { task_id: taskUuid, status: 'in_progress' }),
                /Admin tidak mengerjakan penugasan/i
            );
        } finally {
            TasksService.prototype.getAssignee = origGetAssignee;
        }
    } finally {
        TasksService.prototype.getById = origGetById;
    }
});

test('authLimiter keys by IP + normalized email so shared NAT users do not collide', () => {
    const k1 = getAuthAttemptKey({ ip: '203.0.113.10', body: { email: 'Santri1@gmail.com' } });
    const k2 = getAuthAttemptKey({ ip: '203.0.113.10', body: { email: 'santri2@gmail.com' } });
    const k1Again = getAuthAttemptKey({ ip: '203.0.113.10', body: { email: '  santri1@gmail.com ' } });
    assert.notEqual(k1, k2);
    assert.equal(k1, k1Again);
});
