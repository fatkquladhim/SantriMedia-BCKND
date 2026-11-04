import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import express from 'express';
import staffAlatRoutes from './staffAlat.routes.js';

const app = express();
app.use((req, res, next) => {
    const actor = req.get('x-test-actor');
    req.user = {
        base_role: actor === 'admin' ? 'admin' : 'user',
        dynamic_permissions: actor === 'staf_alat' ? ['staf_alat'] : [],
    };
    next();
});
app.use('/api/v1/staff-alat', staffAlatRoutes);
app.use((req, res) => res.sendStatus(404));

let server;
let baseUrl;

before(async () => {
    server = app.listen(0);
    await new Promise((resolve, reject) => {
        server.once('listening', resolve);
        server.once('error', reject);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
    if (server) {
        await new Promise((resolve, reject) => {
            server.close(error => error ? reject(error) : resolve());
        });
    }
});

test('staff alat router rejects users without staf_alat permission', async () => {
    const response = await fetch(`${baseUrl}/api/v1/staff-alat/nonexistent`, {
        headers: { 'x-test-actor': 'active_user' },
    });

    assert.equal(response.status, 403);
});

test('staff alat permission and admin bypass reach the router', async () => {
    for (const actor of ['staf_alat', 'admin']) {
        const response = await fetch(`${baseUrl}/api/v1/staff-alat/nonexistent`, {
            headers: { 'x-test-actor': actor },
        });

        assert.equal(response.status, 404);
    }
});
