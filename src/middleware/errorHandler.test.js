import test from 'node:test';
import assert from 'node:assert/strict';
import { validationResult } from 'express-validator';
import { errorHandler } from './errorHandler.js';
import { createIzinValidation } from '../modules/izin/izin.validation.js';

function createMockRes() {
    return {
        statusCode: 200,
        body: null,
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.body = payload; return this; },
    };
}

test('errorHandler maps PostgreSQL 22P02 invalid UUID (details: null) to HTTP 400', () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
        const res = createMockRes();
        errorHandler(
            { code: '22P02', message: 'invalid input syntax for type uuid: "bad"', details: null, hint: null },
            { method: 'GET', originalUrl: '/api/v1/tasks/bad', user: { id: 'u1' } },
            res,
            () => {}
        );
        assert.equal(res.statusCode, 400);
        assert.equal(res.body.success, false);
        assert.match(res.body.message, /Format ID/i);
    } finally {
        process.env.NODE_ENV = prevEnv;
    }
});

test('errorHandler maps PostgreSQL 23505 unique violation to HTTP 409', () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
        const res = createMockRes();
        errorHandler(
            { code: '23505', message: 'duplicate key', details: 'Key already exists' },
            { method: 'POST', originalUrl: '/api/v1/divisi', user: { id: 'u1' } },
            res,
            () => {}
        );
        assert.equal(res.statusCode, 409);
        assert.equal(res.body.success, false);
    } finally {
        process.env.NODE_ENV = prevEnv;
    }
});

test('createIzinValidation rejects oversized tujuan/alasan and non-chronological return time', async () => {
    const req = {
        body: {
            tujuan: 'A'.repeat(201),
            alasan: 'B'.repeat(1001),
            jam_keluar: '2026-12-29T18:00:00.000Z',
            estimasi_kembali: '2026-12-29T17:00:00.000Z',
        },
    };
    for (const rule of createIzinValidation) {
        await rule.run(req);
    }
    const errs = validationResult(req).array();
    assert.equal(errs.length, 3);
});
