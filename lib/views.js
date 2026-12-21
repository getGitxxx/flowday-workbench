export const VIEW_FILTERS = new Set(['all', 'due', 'high']);
export const VIEW_SORTS = new Set(['manual', 'priority', 'due', 'created']);

export function normalizeViewConfig(input = {}) {
  if (input === null || input === undefined) input = {};
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw Object.assign(new Error('视图配置格式不正确。'), { statusCode: 400, code: 'INVALID_CONFIG' });
  }

  const query = typeof input.query === 'string' ? input.query.slice(0, 200) : '';
  const quick = VIEW_FILTERS.has(input.quick) ? input.quick : 'all';
  const sort = VIEW_SORTS.has(input.sort) ? input.sort : 'manual';

  const config = { query, quick, sort, projectId: null };

  if (
    input.projectId === 'none'
    || (typeof input.projectId === 'string'
      && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.projectId))
  ) {
    config.projectId = input.projectId;
  }

  if (Array.isArray(input.tags)) {
    config.tags = [...new Set(input.tags
      .filter((tag) => typeof tag === 'string')
      .map((tag) => tag.trim().slice(0, 40))
      .filter(Boolean))].slice(0, 20);
  }

  if (input.archived !== undefined) config.archived = Boolean(input.archived);
  return config;
}

export function viewRow(row) {
  return {
    id: row.id,
    name: row.name,
    config: row.config,
    isDefault: row.is_default,
    sortIndex: row.sort_index,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}
