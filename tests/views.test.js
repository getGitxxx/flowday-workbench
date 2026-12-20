import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeViewConfig } from '../lib/views.js';

test('normalizes view config and drops unsupported values', () => {
  const config = normalizeViewConfig({
    query: '  部署 ',
    quick: 'high',
    sort: 'due',
    tags: ['后端', '后端', `x${'很'.repeat(50)}`],
    archived: 0,
    unknown: 'ignored'
  });

  assert.equal(config.query, '  部署 ');
  assert.equal(config.quick, 'high');
  assert.equal(config.sort, 'due');
  assert.equal(config.tags[0], '后端');
  assert.equal(config.tags.length, 2);
  assert.equal(config.tags[1].length, 40);
  assert.equal(config.archived, false);
  assert.equal('unknown' in config, false);
});

test('falls back to safe defaults', () => {
  assert.deepEqual(normalizeViewConfig(null), { query: '', quick: 'all', sort: 'manual' });
  assert.deepEqual(
    normalizeViewConfig({ quick: 'deleted', sort: 'chaos' }),
    { query: '', quick: 'all', sort: 'manual' }
  );
});

test('rejects arrays', () => {
  assert.throws(() => normalizeViewConfig([]), /视图配置/);
});
