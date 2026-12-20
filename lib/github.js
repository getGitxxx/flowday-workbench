import { query } from './db.js';

const API_ROOT = 'https://api.github.com';
const API_VERSION = '2022-11-28';

export class GitHubApiError extends Error {
  constructor(message, { status = 502, code = 'GITHUB_ERROR', resetAt = null } = {}) {
    super(message);
    this.name = 'GitHubApiError';
    this.status = status;
    this.code = code;
    this.resetAt = resetAt;
  }
}

export function githubToken() {
  return process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
}

export function githubConfigured() {
  return Boolean(githubToken());
}

export async function githubFetch(path, options = {}) {
  const token = githubToken();
  if (!token) {
    throw new GitHubApiError('尚未配置 GITHUB_TOKEN。请在 Vercel 项目环境变量中写入有 repo 权限的 Token，然后重新部署。', {
      status: 503,
      code: 'GITHUB_NOT_CONFIGURED'
    });
  }

  const url = path.startsWith('http') ? path : `${API_ROOT}${path.startsWith('/') ? '' : '/'}${path}`;
  let response;
  try {
    response = await fetch(url, {
      ...options,
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': API_VERSION,
        Authorization: `Bearer ${token}`,
        'User-Agent': 'Flowday-Workbench',
        ...(options.headers || {})
      }
    });
  } catch (error) {
    throw new GitHubApiError(`无法连接 GitHub：${error.message}`, {
      status: 502,
      code: 'GITHUB_NETWORK_ERROR'
    });
  }

  const remaining = response.headers.get('x-ratelimit-remaining');
  const resetHeader = response.headers.get('x-ratelimit-reset');
  const resetAt = resetHeader ? new Date(Number(resetHeader) * 1000).toISOString() : null;

  if (response.status === 401) {
    throw new GitHubApiError('GitHub Token 无效或已过期，请更新 GITHUB_TOKEN。', {
      status: 502,
      code: 'GITHUB_UNAUTHORIZED'
    });
  }

  if (response.status === 403 && remaining === '0') {
    throw new GitHubApiError(`GitHub API 限流，可在 ${resetAt || '稍后'} 后重试。`, {
      status: 429,
      code: 'GITHUB_RATE_LIMITED',
      resetAt
    });
  }

  if (response.status === 404) {
    throw new GitHubApiError('没有找到对应的 GitHub 仓库、Issue 或 PR，或 Token 无权访问。', {
      status: 404,
      code: 'GITHUB_NOT_FOUND'
    });
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new GitHubApiError(`GitHub API 请求失败（${response.status}）。${detail.slice(0, 180)}`, {
      status: 502,
      code: 'GITHUB_API_ERROR',
      resetAt
    });
  }

  if (response.status === 204) return null;
  return response.json();
}

export function parseGitHubReference(input, defaultRepo = '') {
  const text = String(input || '').trim();
  if (!text) return null;

  const urlMatch = text.match(
    /github\.com[/:](?<owner>[^/\s]+)\/(?<repo>[^/\s?#]+)\/(?:issues|pull|pulls)\/(?<number>\d+)/i
  );
  if (urlMatch?.groups) {
    const { owner, repo, number } = urlMatch.groups;
    return { owner, repo: repo.replace(/\.git$/i, ''), number: Number(number), kind: 'auto' };
  }

  const shortMatch = text.match(
    /^(?<owner>[a-z0-9][a-z0-9-]*)\/(?<repo>[a-z0-9._-]+?)(?:#|\s+#?|\/)(?<number>\d{1,9})$/i
  );
  if (shortMatch?.groups) {
    return {
      owner: shortMatch.groups.owner,
      repo: shortMatch.groups.repo,
      number: Number(shortMatch.groups.number),
      kind: 'auto'
    };
  }

  const bareNumber = text.match(/^#?(\d{1,9})$/);
  if (bareNumber && defaultRepo) {
    const [owner, repo] = defaultRepo.split('/');
    if (owner && repo) return { owner, repo, number: Number(bareNumber[1]), kind: 'auto' };
  }

  return null;
}

export function normalizeGitHubObject(data, repoFullName, forcedType = null) {
  const isPullRequest = Boolean(data.pull_request) || forcedType === 'pull_request';
  const type = forcedType || (isPullRequest ? 'pull_request' : 'issue');
  const state = type === 'pull_request' && data.merged ? 'merged' : (data.state || 'open');

  return {
    externalId: String(data.id),
    number: data.number ?? null,
    objectType: type,
    repoFullName: repoFullName || data.repository_url?.split('/repos/')[1] || null,
    title: data.title || '',
    state,
    url: data.html_url || null,
    commitSha: data.head?.sha || null,
    externalUpdatedAt: data.updated_at || null,
    payload: {
      bodyExcerpt: typeof data.body === 'string' ? data.body.slice(0, 2000) : '',
      user: data.user?.login || null,
      draft: Boolean(data.draft),
      merged: Boolean(data.merged),
      labels: Array.isArray(data.labels) ? data.labels.map((label) => label.name).slice(0, 20) : []
    }
  };
}

export async function resolveGitHubObject(input, defaultRepo = '') {
  const ref = parseGitHubReference(input, defaultRepo);
  if (!ref) return null;

  const repoFullName = `${ref.owner}/${ref.repo}`;
  const issue = await githubFetch(`/repos/${repoFullName}/issues/${ref.number}`);
  const isPull = Boolean(issue.pull_request);

  if (isPull) {
    const pr = await githubFetch(`/repos/${repoFullName}/pulls/${ref.number}`);
    return normalizeGitHubObject(pr, repoFullName, 'pull_request');
  }

  return normalizeGitHubObject(issue, repoFullName, 'issue');
}

export async function searchGitHubIssues(query, { repo = '', kind = 'all', limit = 8 } = {}) {
  const clauses = [String(query || '').trim()];
  if (repo) clauses.push(`repo:${repo}`);
  if (kind === 'issue') clauses.push('is:issue');
  if (kind === 'pull') clauses.push('is:pr');

  const q = encodeURIComponent(clauses.filter(Boolean).join(' '));
  const data = await githubFetch(`/search/issues?q=${q}&per_page=${Math.min(Number(limit) || 8, 20)}`);
  return (data.items || []).map((item) => {
    const repoFullName = item.repository_url?.split('/repos/')[1] || repo || null;
    return normalizeGitHubObject(item, repoFullName);
  });
}

export async function searchGitHubRepositories(query, { limit = 8 } = {}) {
  const q = encodeURIComponent(String(query || '').trim());
  const data = await githubFetch(`/search/repositories?q=${q}&per_page=${Math.min(Number(limit) || 8, 20)}`);
  return (data.items || []).map((repo) => ({
    externalId: String(repo.id),
    objectType: 'repository',
    repoFullName: repo.full_name,
    title: repo.full_name,
    description: repo.description || '',
    state: repo.private ? 'private' : 'public',
    url: repo.html_url,
    defaultBranch: repo.default_branch || 'main'
  }));
}

export async function getOwnerUserId() {
  const result = await query(`SELECT id FROM users ORDER BY created_at ASC LIMIT 1`);
  return result.rows[0]?.id || null;
}

export async function upsertExternalObject(userId, object, executor = null) {
  const db = executor || { query };
  const result = await db.query(
    `INSERT INTO external_objects (
       user_id, provider, object_type, repo_full_name, external_id,
       number, title, state, url, commit_sha, payload, external_updated_at, last_synced_at
     ) VALUES ($1,'github',$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,now())
     ON CONFLICT (user_id, provider, object_type, external_id)
     DO UPDATE SET
       repo_full_name = EXCLUDED.repo_full_name,
       number = EXCLUDED.number,
       title = EXCLUDED.title,
       state = EXCLUDED.state,
       url = EXCLUDED.url,
       commit_sha = COALESCE(EXCLUDED.commit_sha, external_objects.commit_sha),
       payload = EXCLUDED.payload,
       external_updated_at = EXCLUDED.external_updated_at,
       last_synced_at = now(),
       updated_at = now()
     RETURNING *`,
    [
      userId,
      object.objectType,
      object.repoFullName,
      object.externalId,
      object.number,
      object.title,
      object.state,
      object.url,
      object.commitSha,
      JSON.stringify(object.payload || {}),
      object.externalUpdatedAt
    ]
  );
  return result.rows[0];
}

export function externalObjectToApi(row, relation = null, linkedAt = null) {
  return {
    id: row.id,
    type: row.object_type,
    provider: row.provider,
    repo: row.repo_full_name,
    number: row.number,
    title: row.title,
    state: row.state,
    url: row.url,
    commitSha: row.commit_sha,
    lastSyncedAt: row.last_synced_at,
    externalUpdatedAt: row.external_updated_at,
    relation: relation || 'related',
    linkedAt
  };
}

export function slugifyBranchPart(text, maxLength = 34) {
  const ascii = String(text || '')
    .normalize('NFKD')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, maxLength)
    .replace(/-+$/g, '');
  return ascii || 'task';
}

export async function createTaskBranch({ taskId, title, repoFullName, baseBranch = '', userId }) {
  const [owner, repo] = String(repoFullName || '').split('/');
  if (!owner || !repo) {
    throw new GitHubApiError('请提供有效的 owner/repo 仓库。', { status: 400, code: 'INVALID_REPO' });
  }

  const repository = await githubFetch(`/repos/${owner}/${repo}`);
  const base = baseBranch || repository.default_branch || 'main';
  const shortId = String(taskId).replace(/[^a-zA-Z0-9]/g, '').slice(0, 8) || 'task';
  const branchName = `flowday/${shortId}-${slugifyBranchPart(title)}`.slice(0, 100);

  let baseRef;
  try {
    baseRef = await githubFetch(`/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(base)}`);
  } catch (error) {
    if (error.code === 'GITHUB_NOT_FOUND') {
      throw new GitHubApiError(`基础分支 ${base} 不存在。`, { status: 400, code: 'BASE_BRANCH_NOT_FOUND' });
    }
    throw error;
  }

  const existing = await githubFetch(
    `/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(branchName)}`
  ).catch((error) => {
    if (error.code === 'GITHUB_NOT_FOUND') return null;
    throw error;
  });

  if (!existing) {
    await githubFetch(`/repos/${owner}/${repo}/git/refs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ref: `refs/heads/${branchName}`, sha: baseRef.object.sha })
    });

    await query(
      `INSERT INTO audit_log (user_id, action, entity_type, entity_id, metadata)
       VALUES ($1,'github.branch_created','task',$2,$3::jsonb)`,
      [userId, taskId, JSON.stringify({ repo: repoFullName, branch: branchName, base, sha: baseRef.object.sha })]
    );
  }

  const compareUrl = `https://github.com/${repoFullName}/compare/${encodeURIComponent(base)}...${encodeURIComponent(branchName)}?expand=1`;
  return {
    repo: repoFullName,
    branch: branchName,
    baseBranch: base,
    existed: Boolean(existing),
    url: `https://github.com/${repoFullName}/tree/${encodeURIComponent(branchName)}`,
    pullRequestUrl: compareUrl
  };
}
