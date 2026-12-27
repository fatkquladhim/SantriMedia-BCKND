import assert from 'node:assert/strict';
import test from 'node:test';
import { chatCompletionWithFallback } from '../../config/openrouter.js';
import { maskApiKey } from './aiRouter.service.js';
import { AI_HISTORY_RETENTION_DAYS, buildConversationTitle } from './aiHistory.service.js';
import { getAllowedToolsForUser, buildOpenAiToolSchemas } from './aiTools.service.js';
import { normalizeAiPreferences } from './assistant.service.js';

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
    assert.ok(adminSchemas.length >= 16);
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
