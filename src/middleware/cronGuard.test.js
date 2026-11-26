import assert from 'node:assert/strict';
import test from 'node:test';
import { cronGuard } from './cronGuard.js';

function runGuard(authorization) {
    const result = { status: null, body: null, passed: false };
    const req = { get: (name) => (name === 'authorization' ? authorization : undefined) };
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

    cronGuard(req, res, () => {
        result.passed = true;
    });

    return result;
}

test('cron guard hanya menerima Bearer CRON_SECRET yang benar', () => {
    const asli = process.env.CRON_SECRET;
    process.env.CRON_SECRET = 'rahasia-ujian';
    try {
        assert.equal(runGuard('Bearer rahasia-ujian').passed, true);
        assert.equal(runGuard('Bearer salah').status, 401);
        assert.equal(runGuard(undefined).status, 401);
    } finally {
        if (asli === undefined) delete process.env.CRON_SECRET;
        else process.env.CRON_SECRET = asli;
    }
});

test('cron guard gagal-tertutup saat CRON_SECRET belum diisi', () => {
    delete process.env.CRON_SECRET;
    const result = runGuard('Bearer apa-pun');
    assert.equal(result.status, 401);
    assert.equal(result.passed, false);
});
