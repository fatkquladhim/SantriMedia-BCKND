import assert from 'node:assert/strict';
import test from 'node:test';
import { encryptSecret, decryptSecret, signOAuthState, verifyOAuthState } from './driveCrypto.js';
import { AppError } from '../../shared/errors.js';

test('encryptSecret and decryptSecret round-trip OAuth tokens securely', () => {
    const token = 'ya29.a0AfH6SMC_sample_token_value';
    const encrypted = encryptSecret(token);

    assert.ok(encrypted && encrypted !== token);
    assert.equal(encrypted.split('.').length, 3);
    assert.equal(decryptSecret(encrypted), token);
});

test('signOAuthState validates HMAC integrity and expiration', () => {
    const state = signOAuthState({ userId: 'user-123', returnTo: '/dashboard/profile' }, 60_000);
    const decoded = verifyOAuthState(state);

    assert.equal(decoded.userId, 'user-123');
    assert.equal(decoded.returnTo, '/dashboard/profile');

    assert.throws(() => verifyOAuthState(`${state}tampered`), AppError);
    const expiredState = signOAuthState({ userId: 'user-123' }, -1000);
    assert.throws(() => verifyOAuthState(expiredState), AppError);
});
