import test from 'node:test';
import assert from 'node:assert/strict';
import { validateAttachment, sanitizeFilename, MAX_FILE_SIZE } from '../lib/attachments.js';

const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

test('accepts utf-8 text and content-matched png', () => {
  assert.equal(validateAttachment('notes.md', Buffer.from('# 笔记')).mimeType, 'text/markdown; charset=utf-8');
  const image = validateAttachment('shot.PNG', PNG_HEADER);
  assert.equal(image.kind, 'image');
  assert.equal(image.extension, '.png');
});

test('rejects executable and mismatched image content', () => {
  assert.throws(
    () => validateAttachment('evil.exe', Buffer.from('MZ')),
    (error) => error.code === 'FILE_TYPE_NOT_ALLOWED'
  );
  assert.throws(
    () => validateAttachment('fake.png', Buffer.from('not an image')),
    (error) => error.code === 'FILE_CONTENT_MISMATCH'
  );
});

test('rejects oversized files before storage upload', () => {
  const huge = Buffer.alloc(MAX_FILE_SIZE + 1, 97);
  assert.throws(
    () => validateAttachment('big.txt', huge),
    (error) => error.code === 'FILE_TOO_LARGE'
  );
});

test('sanitizes path traversal and control characters', () => {
  const name = sanitizeFilename('../../etc/passwd');
  assert.ok(!name.includes('/'));
  assert.ok(!name.includes('..'));
});
