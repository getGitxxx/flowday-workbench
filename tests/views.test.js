import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeViewConfig } from '../lib/views.js';

test('normalizes view config and drops unsupported values', () => {
  const config = normalizeViewConfig({
    query: '  部署 ',
    quick: 'high',
    sort: 'due',
    tags: ['后端', '后端', `x${'很'.repeat(50)}`],
    projectId: '123e4567-e89b-12d3-a456-426614174000',
    archived: 0,
    unknown: 'ignored'
  });

  assert.equal(config.query, '  部署 ');
  assert.equal(config.quick, 'high');
  assert.equal(config.sort, 'due');
  assert.equal(config.projectId, '123e4567-e89b-12d3-a456-426614174000');
  assert.equal(config.tags[0], '后端');
  assert.equal(config.tags.length, 2);
  assert.equal(config.tags[1].length, 40);
  assert.equal(config.archived, false);
  assert.equal('unknown' in config, false);
});

test('normalizes project filter and rejects invalid project ids', () => {
  const valid = normalizeViewConfig({ projectId: 'none' });
  assert.equal(valid.projectId, 'none');

  const invalid = normalizeViewConfig({ projectId: '../../etc/passwd' });
  assert.equal(invalid.projectId, null);
});

test('falls back to safe defaults', () => {
  assert.deepEqual(normalizeViewConfig(null), {
    query: '', quick: 'all', sort: 'manual', projectId: null
  });
  assert.deepEqual(
    normalizeViewConfig({ quick: 'deleted', sort: 'chaos' }),
    { query: '', quick: 'all', sort: 'manual', projectId: null }
  );
});

test('rejects arrays', () => {
  assert.throws(() => normalizeViewConfig([]), /视图配置/);
});
