import test from 'node:test';
import assert from 'node:assert/strict';
import { getUserAiCapabilities, resolveKetuaDivisiIds } from '../src/modules/ai-agent/assistant.service.js';

test('getUserAiCapabilities grants chat to regular anggota with zero specialist tools', () => {
    const caps = getUserAiCapabilities({
        id: 'u-1',
        base_role: 'user',
        dynamic_permissions: [],
        permissions: [],
    });
    assert.equal(caps.role_label, 'Anggota');
    assert.equal(caps.tools.length, 0);
    assert.ok(caps.quick_prompts.length >= 3);
});

test('getUserAiCapabilities grants strictly role-matched specialist tools', () => {
    const ketuaCaps = getUserAiCapabilities({
        base_role: 'user',
        dynamic_permissions: ['ketua_divisi'],
        permissions: [{ permission: 'ketua_divisi', target_id: 'div-cyber' }],
    });
    assert.deepEqual(ketuaCaps.tools.map((t) => t.id), ['task-dispatch']);

    const alatCaps = getUserAiCapabilities({
        base_role: 'user',
        dynamic_permissions: ['staf_alat'],
        permissions: [{ permission: 'staf_alat', target_id: null }],
    });
    assert.deepEqual(alatCaps.tools.map((t) => t.id), ['inventory-anomaly']);

    const adminCaps = getUserAiCapabilities({
        base_role: 'admin',
        dynamic_permissions: [],
        permissions: [],
    });
    assert.deepEqual(adminCaps.tools.map((t) => t.id), ['task-dispatch', 'grade-recommend', 'inventory-anomaly']);
});

test('resolveKetuaDivisiIds prioritizes target_id from permissions over profile divisi_id', () => {
    const ids = resolveKetuaDivisiIds({
        divisi_id: 'div-own',
        permissions: [{ permission: 'ketua_divisi', target_id: 'div-delegated' }],
    });
    assert.deepEqual(ids, ['div-delegated']);
});
