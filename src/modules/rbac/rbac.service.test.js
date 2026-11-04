import assert from 'node:assert/strict';
import test from 'node:test';
import { supabaseAdmin } from '../../config/supabase.js';
import { RbacService } from './rbac.service.js';

test('RBAC detail returns the profile and permissions in one frontend contract', async (t) => {
    const originalFrom = supabaseAdmin.from;
    const profile = {
        id: 'user-id',
        full_name: 'Admin Test',
        email: 'admin@example.com',
        base_role: 'admin',
    };
    const permissions = [{
        id: 'permission-id',
        permission: 'ketua_divisi',
        target_id: 'division-id',
    }];
    const divisions = [{ id: 'division-id', nama: 'Multimedia' }];

    supabaseAdmin.from = (table) => {
        const query = {
            select() { return this; },
            eq() { return this; },
            single: async () => ({ data: profile, error: null }),
            then(resolve, reject) {
                const data = table === 'user_permissions' ? permissions : divisions;
                return Promise.resolve({ data, error: null }).then(resolve, reject);
            },
        };
        return query;
    };
    t.after(() => { supabaseAdmin.from = originalFrom; });

    const result = await new RbacService().getUserPermissions('user-id');

    assert.deepEqual(result, {
        ...profile,
        dynamic_permissions: [{
            ...permissions[0],
            target_name: 'Multimedia',
        }],
    });
});
