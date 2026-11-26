import test from 'node:test';
import assert from 'node:assert/strict';
import { hasAllowedFileType, hasValidMagicBytes } from './upload.controller.js';

const IMG_MAP = { png: ['image/png'], jpg: ['image/jpeg'] };

test('hasValidMagicBytes accepts genuine PNG and rejects spoofed HTML buffer', () => {
    const validPng = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00]);
    const spoofedHtml = Buffer.from('<script>alert(1)</script>', 'utf8');

    assert.equal(hasValidMagicBytes('png', validPng), true);
    assert.equal(hasValidMagicBytes('png', spoofedHtml), false);
    assert.equal(hasAllowedFileType({ originalname: 'avatar.png', mimetype: 'image/png', buffer: validPng }, IMG_MAP), true);
    assert.equal(hasAllowedFileType({ originalname: 'avatar.png', mimetype: 'image/png', buffer: spoofedHtml }, IMG_MAP), false);
});
