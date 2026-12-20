import test from 'node:test';
import assert from 'node:assert/strict';
import { parseQuickInput } from '../js/parse-quick-input.js';

const today = new Date('2026-12-20T12:00:00Z');

test('parses priority, tags, date, repo, pr and status', () => {
  const result = parseQuickInput(
    '修复 Vercel 部署回调 !high #后端 #部署 due:tomorrow @getGitxxx/flowday-workbench pr:42 status:doing',
    { today }
  );

  assert.equal(result.title, '修复 Vercel 部署回调');
  assert.equal(result.priority, 'high');
  assert.deepEqual(result.tags, ['后端', '部署']);
  assert.equal(result.dueDate, '2026-12-21');
  assert.equal(result.repo, 'getGitxxx/flowday-workbench');
  assert.equal(result.prNumber, 42);
  assert.equal(result.status, 'doing');
  assert.equal(result.tokens.length, 7);
});

test('parses Chinese date words and weekdays', () => {
  assert.equal(parseQuickInput('写周报 due:周五', { today }).dueDate, '2026-12-25');
  assert.equal(parseQuickInput('复盘 due:明天', { today }).dueDate, '2026-12-21');
  assert.equal(parseQuickInput('修复 due:12-25', { today }).dueDate, '2026-12-25');
});

test('keeps unknown natural language text in title', () => {
  const text = '排查生产环境的奇怪超时';
  const result = parseQuickInput(text, { today });
  assert.equal(result.title, text);
  assert.equal(result.tokens.length, 0);
  assert.equal(result.priority, 'normal');
});

test('parses bare issue number without treating it as a tag', () => {
  const result = parseQuickInput('关联 #128 并修复 #前端', { today });
  assert.equal(result.issueNumber, 128);
  assert.deepEqual(result.tags, ['前端']);
  assert.match(result.title, /关联\s+并修复/);
});
