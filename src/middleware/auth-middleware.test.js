import assert from 'node:assert/strict';
import test from 'node:test';
import { accountActive } from './accountActive.js';
import { permissionGuard } from './permissionGuard.js';
import { profileComplete } from './profileComplete.js';
import { roleGuard } from './roleGuard.js';

function runMiddleware(middleware, user) {
    const result = { status: null, body: null, passed: false };
    const req = { user };
    const res = {
        status(status) {
            result.status = status;
            return this;
        },
        json(body) {
            result.body = body;
            return this;
        },
    };

    middleware(req, res, () => {
        result.passed = true;
    });

    return result;
}

test('account gate allows active users and rejects pending or rejected accounts', () => {
    assert.equal(runMiddleware(accountActive, { status: 'active' }).passed, true);

    const pending = runMiddleware(accountActive, { status: 'pending' });
    assert.equal(pending.status, 403);
    assert.equal(pending.body.code, 'ACCOUNT_PENDING');

    const rejected = runMiddleware(accountActive, {
        status: 'rejected',
        rejection_reason: 'Data tidak sesuai',
    });
    assert.equal(rejected.status, 403);
    assert.equal(rejected.body.code, 'ACCOUNT_REJECTED');
    assert.match(rejected.body.message, /Data tidak sesuai/);

    // Gate-nya whitelist: status NULL atau asing tidak boleh lolos.
    for (const status of [null, undefined, 'unknown']) {
        const odd = runMiddleware(accountActive, { status });
        assert.equal(odd.status, 403, `status ${status} must be denied`);
        assert.equal(odd.body.code, 'ACCOUNT_PENDING');
    }
});

test('profile gate permits complete members and admins, but blocks incomplete members', () => {
    assert.equal(runMiddleware(profileComplete, {
        base_role: 'user',
        is_profile_complete: true,
    }).passed, true);
    assert.equal(runMiddleware(profileComplete, {
        base_role: 'admin',
        is_profile_complete: false,
    }).passed, true);

    const incomplete = runMiddleware(profileComplete, {
        base_role: 'user',
        is_profile_complete: false,
    });
    assert.equal(incomplete.status, 403);
    assert.equal(incomplete.body.code, 'PROFILE_INCOMPLETE');
});

test('base roles are isolated, with admin override for admin-only routes', () => {
    assert.equal(runMiddleware(roleGuard('user'), {
        base_role: 'user',
    }).passed, true);
    assert.equal(runMiddleware(roleGuard('admin'), {
        base_role: 'user',
    }).status, 403);
    assert.equal(runMiddleware(roleGuard('admin'), {
        base_role: 'admin',
    }).passed, true);
});

test('dynamic permissions grant only the requested special access', () => {
    const actors = [
        ['ketua_divisi', 'ketua_divisi'],
        ['staf_kantor', 'staf_kantor'],
        ['staf_alat', 'staf_alat'],
        ['sdm', 'sdm'],
    ];

    for (const [permission, actor] of actors) {
        assert.equal(runMiddleware(permissionGuard(permission), {
            base_role: 'user',
            dynamic_permissions: [actor],
        }).passed, true, `${actor} should access its own permission scope`);
        assert.equal(runMiddleware(permissionGuard(permission), {
            base_role: 'user',
            dynamic_permissions: [],
        }).status, 403, `user without ${permission} must be denied`);
    }

    assert.equal(runMiddleware(permissionGuard('staf_alat'), {
        base_role: 'admin',
        dynamic_permissions: [],
    }).passed, true);
});

test('role and permission gates reject requests without an authenticated user', () => {
    for (const gate of [roleGuard('admin'), permissionGuard('sdm')]) {
        const result = runMiddleware(gate, null);
        assert.equal(result.status, 401);
        assert.equal(result.passed, false);
    }
});
