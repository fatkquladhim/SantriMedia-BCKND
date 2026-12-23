import assert from 'node:assert/strict';
import test from 'node:test';
import { validateAiBaseUrl, assertPublicAiHost, extractAiConfig, chatCompletion, isSupportedChatModel } from './openrouter.js';
import { AppError } from '../shared/errors.js';

test('validateAiBaseUrl rejects non-https, internal IPs, credentials, and strips chat/completions suffix', () => {
    assert.equal(validateAiBaseUrl('https://openrouter.ai/api/v1/', 'production'), 'https://openrouter.ai/api/v1');
    assert.equal(validateAiBaseUrl('https://openrouter.ai/api/v1/chat/completions', 'production'), 'https://openrouter.ai/api/v1');
    assert.equal(validateAiBaseUrl('http://localhost:11434/v1/', 'development'), 'http://localhost:11434/v1');

    for (const bad of [
        'http://openrouter.ai/api/v1',
        'https://127.0.0.1/v1',
        'https://169.254.169.254/latest/meta-data',
        'https://10.0.0.1/v1',
        'https://192.168.1.5/v1',
        'https://user:pass@openrouter.ai/api/v1',
        'not-a-url',
    ]) {
        assert.throws(() => validateAiBaseUrl(bad, 'production'), AppError, `Expected rejection for ${bad}`);
    }
});

test('isSupportedChatModel excludes decision, embedding, and non-text models', () => {
    assert.equal(isSupportedChatModel({ id: 'openrouter/free', architecture: { output_modalities: ['text'] } }), true);
    assert.equal(isSupportedChatModel({ id: 'google/gemini-2.0-flash-001' }), true);
    assert.equal(isSupportedChatModel({ id: 'antdigital/lingdt-decision-fast-1.0:free' }), false);
    assert.equal(isSupportedChatModel({ id: 'openai/text-embedding-3-small' }), false);
    assert.equal(isSupportedChatModel({ id: 'foo/image-gen', architecture: { output_modalities: ['image'] } }), false);
});

test('extractAiConfig reads BYOK headers and chatCompletion requires user API key', async () => {
    const cfg = extractAiConfig({
        headers: {
            'x-ai-base-url': 'https://api.openai.com/v1',
            'x-ai-api-key': 'sk-test-123',
            'x-ai-model': 'gpt-4o-mini',
        },
        body: {},
    });
    assert.deepEqual(cfg, {
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-test-123',
        model: 'gpt-4o-mini',
    });

    await assert.rejects(
        chatCompletion([{ role: 'user', content: 'hi' }], { aiConfig: { baseUrl: 'https://openrouter.ai/api/v1', apiKey: '' } }),
        error => error instanceof AppError && error.statusCode === 400
    );
});

test('assertPublicAiHost blocks hostnames that resolve to private or loopback IPs', async () => {
    const publicLookup = async () => [{ address: '104.18.2.115', family: 4 }];
    const privateLookup = async () => [{ address: '169.254.169.254', family: 4 }];
    const loopbackLookup = async () => [{ address: '127.0.0.1', family: 4 }];

    assert.equal(
        await assertPublicAiHost('https://api.example.com/v1', 'production', publicLookup),
        'https://api.example.com/v1'
    );
    await assert.rejects(
        assertPublicAiHost('https://rebind.example.com/v1', 'production', privateLookup),
        error => error instanceof AppError && error.statusCode === 400
    );
    await assert.rejects(
        assertPublicAiHost('https://local.example.com/v1', 'production', loopbackLookup),
        error => error instanceof AppError && error.statusCode === 400
    );
});
