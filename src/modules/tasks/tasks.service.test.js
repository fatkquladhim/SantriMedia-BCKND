import assert from 'node:assert/strict';
import test from 'node:test';
import { validationResult } from 'express-validator';
import { supabaseAdmin } from '../../config/supabase.js';
import { AppError, ConflictError, ForbiddenError } from '../../shared/errors.js';
import * as TasksController from './tasks.controller.js';
import { TasksService } from './tasks.service.js';
import { canViewTask, isTaskAssigneeInDivision } from './taskAccess.js';
import { createTaskValidation, updateTaskValidation, submitEvidenceValidation } from './tasks.validation.js';

async function getValidationErrors(validations, body) {
    const req = { body };
    await Promise.all(validations.map(validation => validation.run(req)));
    return validationResult(req).array();
}

test('completion uses the atomic database RPC and conflicts if no task is transitioned', async (t) => {
    const originalRpc = supabaseAdmin.rpc;
    const calls = [];
    supabaseAdmin.rpc = async (...args) => {
        calls.push(args);
        return { data: [], error: null };
    };
    t.after(() => {
        supabaseAdmin.rpc = originalRpc;
    });

    const service = new TasksService();
    service.getById = async () => ({ id: 'task-id', status: 'review' });

    await assert.rejects(
        service.updateStatus('task-id', 'done', 'admin-id'),
        ConflictError
    );
    assert.deepEqual(calls, [[
        'complete_task_and_credit_points',
        { p_task_id: 'task-id' },
    ]]);
});

test('completion surfaces database RPC errors without falling back to separate point updates', async (t) => {
    const originalRpc = supabaseAdmin.rpc;
    const rpcError = new Error('RPC unavailable');
    const calls = [];
    supabaseAdmin.rpc = async (...args) => {
        calls.push(args);
        return { data: null, error: rpcError };
    };
    t.after(() => {
        supabaseAdmin.rpc = originalRpc;
    });

    const service = new TasksService();
    service.getById = async () => ({ id: 'task-id', status: 'review' });

    await assert.rejects(
        service.updateStatus('task-id', 'done', 'admin-id'),
        error => error instanceof AppError && error.statusCode === 500
    );
    assert.deepEqual(calls, [[
        'complete_task_and_credit_points',
        { p_task_id: 'task-id' },
    ]]);
});

test('task assignment grants access only within the task division', () => {
    const user = { id: 'member-id', base_role: 'user', divisi_id: 'division-a' };

    assert.equal(isTaskAssigneeInDivision(user, 'division-a'), true);
    assert.equal(isTaskAssigneeInDivision(user, 'division-b'), false);
    assert.equal(canViewTask(user, {
        assigned_to: user.id,
        created_by: 'other-user',
        divisi_id: 'division-b',
    }), false);
});

test('task points are optional, positive integers, and normalized from form input', async () => {
    const validCreateBody = {
        judul: 'Dokumentasi acara',
        divisi_id: '00000000-0000-4000-8000-000000000001',
        poin: '25',
    };

    assert.deepEqual(await getValidationErrors(createTaskValidation, validCreateBody), []);
    assert.equal(validCreateBody.poin, 25);
    assert.deepEqual(await getValidationErrors(updateTaskValidation, {}), []);

    for (const poin of ['0', '-1', '1.5', 'abc']) {
        assert.equal(
            (await getValidationErrors(updateTaskValidation, { poin })).length,
            1,
            `Expected ${poin} to be rejected`
        );
    }
});

test('task creation persists the configured points, division, and scheduled_at', async (t) => {
    const originalCreate = TasksService.prototype.create;
    let createdTask;
    TasksService.prototype.create = async task => {
        createdTask = task;
        return task;
    };
    t.after(() => {
        TasksService.prototype.create = originalCreate;
    });

    const response = {
        statusCode: null,
        body: null,
        status(statusCode) {
            this.statusCode = statusCode;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        },
    };

    await TasksController.create({
        body: {
            judul: 'Dokumentasi acara bulan depan',
            divisi_id: '00000000-0000-4000-8000-000000000001',
            poin: 25,
            scheduled_at: '2026-12-25T08:00:00.000Z',
            deadline: '2026-12-30T17:00:00.000Z',
        },
        user: { id: 'admin-id', base_role: 'admin' },
    }, response, error => {
        throw error;
    });

    assert.equal(response.statusCode, 201);
    assert.equal(createdTask.divisi_id, '00000000-0000-4000-8000-000000000001');
    assert.equal(createdTask.poin, 25);
    assert.equal(createdTask.scheduled_at, '2026-12-25T08:00:00.000Z');
});

test('scheduled_at accepts future dates and rejects deadline earlier than scheduled_at', async () => {
    const validScheduled = {
        judul: 'Liputan bulan depan',
        divisi_id: '00000000-0000-4000-8000-000000000001',
        scheduled_at: '2026-12-25T08:00:00.000Z',
        deadline: '2026-12-30T17:00:00.000Z',
    };
    assert.deepEqual(await getValidationErrors(createTaskValidation, validScheduled), []);

    const invalidRange = {
        judul: 'Jadwal terbalik',
        divisi_id: '00000000-0000-4000-8000-000000000001',
        scheduled_at: '2026-12-30T08:00:00.000Z',
        deadline: '2026-12-25T17:00:00.000Z',
    };
    const errors = await getValidationErrors(createTaskValidation, invalidRange);
    assert.equal(errors.length, 1);
    assert.match(errors[0].msg, /Deadline tidak boleh lebih awal/i);
});

test('update blocks clearing assigned_to when task is active or done', async (t) => {
    const originalGetById = TasksService.prototype.getById;
    TasksService.prototype.getById = async () => ({
        id: 'task-done',
        status: 'done',
        assigned_to: '00000000-0000-4000-8000-000000000002',
        divisi_id: '00000000-0000-4000-8000-000000000001',
    });
    t.after(() => {
        TasksService.prototype.getById = originalGetById;
    });

    let forwardedError = null;
    await TasksController.update({
        params: { id: 'task-done' },
        body: { assigned_to: null },
        user: { id: 'admin-id', base_role: 'admin' },
    }, { status: () => ({ json: () => {} }) }, err => {
        forwardedError = err;
    });

    assert.ok(forwardedError instanceof ConflictError);
});

test('submitEvidenceValidation requires a valid Drive URL and accepts metadata', async () => {
    assert.equal((await getValidationErrors(submitEvidenceValidation, {})).length, 1);
    assert.deepEqual(await getValidationErrors(submitEvidenceValidation, {
        evidence_url: 'https://drive.google.com/file/d/1AbC_dEfG/view',
        evidence_type: 'desain',
        show_in_portfolio: true,
        evidence_note: 'Revisi versi 2 sudah diperbaiki',
    }), []);
});

test('ketua divisi can start a task assigned to them and is blocked from self-approving it', async (t) => {
    const originalGetById = TasksService.prototype.getById;
    const originalUpdateStatus = TasksService.prototype.updateStatus;

    let currentMockTask = {
        id: 'task-ketua',
        status: 'todo',
        assigned_to: 'ketua-id',
        divisi_id: 'div-media',
    };

    TasksService.prototype.getById = async () => currentMockTask;
    TasksService.prototype.updateStatus = async (id, status) => ({ id, status });
    t.after(() => {
        TasksService.prototype.getById = originalGetById;
        TasksService.prototype.updateStatus = originalUpdateStatus;
    });

    const ketuaUser = {
        id: 'ketua-id',
        base_role: 'user',
        divisi_id: 'div-other',
        permissions: [{ permission: 'ketua_divisi', target_id: 'div-media' }],
    };

    const res = {
        statusCode: 200,
        body: null,
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.body = payload; return this; },
    };

    await TasksController.updateStatus({
        params: { id: 'task-ketua' },
        body: { status: 'in_progress' },
        user: ketuaUser,
    }, res, err => { throw err; });

    assert.equal(res.body?.data?.status, 'in_progress');

    currentMockTask = { ...currentMockTask, status: 'review' };
    let selfApproveErr = null;
    await TasksController.updateStatus({
        params: { id: 'task-ketua' },
        body: { status: 'done' },
        user: ketuaUser,
    }, res, err => { selfApproveErr = err; });
    assert.ok(selfApproveErr instanceof ForbiddenError);

    const adminRes = {
        statusCode: 200,
        body: null,
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.body = payload; return this; },
    };
    await TasksController.updateStatus({
        params: { id: 'task-ketua' },
        body: { status: 'done' },
        user: { id: 'admin-id', base_role: 'admin' },
    }, adminRes, err => { throw err; });
    assert.equal(adminRes.body?.data?.status, 'done');
});

test('ketua divisi can claim an unassigned open task in their division via target_id or divisi_id', async (t) => {
    const originalGetById = TasksService.prototype.getById;
    const originalUpdateStatus = TasksService.prototype.updateStatus;

    TasksService.prototype.getById = async () => ({
        id: 'task-open',
        status: 'todo',
        assigned_to: null,
        divisi_id: 'div-media',
    });
    TasksService.prototype.updateStatus = async (id, status) => ({ id, status });
    t.after(() => {
        TasksService.prototype.getById = originalGetById;
        TasksService.prototype.updateStatus = originalUpdateStatus;
    });

    const createRes = () => ({
        statusCode: 200,
        body: null,
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.body = payload; return this; },
    });

    const resByPerm = createRes();
    await TasksController.updateStatus({
        params: { id: 'task-open' },
        body: { status: 'in_progress' },
        user: {
            id: 'ketua-perm-id',
            base_role: 'user',
            divisi_id: 'div-other',
            permissions: [{ permission: 'ketua_divisi', target_id: 'div-media' }],
        },
    }, resByPerm, err => { throw err; });
    assert.equal(resByPerm.body?.data?.status, 'in_progress');

    const resByDiv = createRes();
    await TasksController.updateStatus({
        params: { id: 'task-open' },
        body: { status: 'in_progress' },
        user: {
            id: 'ketua-div-id',
            base_role: 'user',
            divisi_id: 'div-media',
            permissions: [{ permission: 'ketua_divisi', target_id: null }],
        },
    }, resByDiv, err => { throw err; });
    assert.equal(resByDiv.body?.data?.status, 'in_progress');
});
