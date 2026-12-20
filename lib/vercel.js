import { GitHubApiError } from './github.js';

const API_ROOT = 'https://api.vercel.com';

export function vercelConfig() {
  return {
    token: process.env.VERCEL_TOKEN || '',
    projectId: process.env.VERCEL_PROJECT_ID || '',
    teamId: process.env.VERCEL_ORG_ID || ''
  };
}

export function vercelConfigured() {
  const { token, projectId } = vercelConfig();
  return Boolean(token && projectId);
}

export async function vercelFetch(path, options = {}) {
  const { token, teamId } = vercelConfig();
  if (!token) {
    throw new GitHubApiError('尚未配置 VERCEL_TOKEN。', { status: 503, code: 'VERCEL_NOT_CONFIGURED' });
  }

  const separator = path.includes('?') ? '&' : '?';
  const url = `${API_ROOT}${path}${separator}${teamId ? `teamId=${encodeURIComponent(teamId)}` : ''}`;

  let response;
  try {
    response = await fetch(url, {
      ...options,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(options.headers || {})
      }
    });
  } catch (error) {
    throw new GitHubApiError(`无法连接 Vercel API：${error.message}`, {
      status: 502,
      code: 'VERCEL_NETWORK_ERROR'
    });
  }

  if (response.status === 401 || response.status === 403) {
    throw new GitHubApiError('Vercel Token 无效、过期或无权访问项目。请更新 VERCEL_TOKEN。', {
      status: 502,
      code: 'VERCEL_UNAUTHORIZED'
    });
  }

  if (response.status === 404) {
    throw new GitHubApiError('Vercel 项目或部署不存在。', {
      status: 404,
      code: 'VERCEL_NOT_FOUND'
    });
  }

  if (response.status === 429) {
    throw new GitHubApiError('Vercel API 限流，请稍后再试。', {
      status: 429,
      code: 'VERCEL_RATE_LIMITED'
    });
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new GitHubApiError(`Vercel API 请求失败（${response.status}）。${detail.slice(0, 180)}`, {
      status: 502,
      code: 'VERCEL_API_ERROR'
    });
  }

  return response.json();
}

export async function listVercelDeployments(limit = 20) {
  const { projectId } = vercelConfig();
  const data = await vercelFetch(
    `/v6/deployments?projectId=${encodeURIComponent(projectId)}&limit=${Math.min(limit, 100)}`
  );
  return data.deployments || [];
}

export function normalizeVercelDeployment(deployment) {
  const meta = deployment.meta || {};
  const target = deployment.target === 'production' ? 'production' : (deployment.target || 'preview');
  const sha = meta.githubCommitSha || deployment.meta?.githubCommitSha || null;
  const message = meta.githubCommitMessage || null;
  const repoFullName = meta.githubCommitOrg && meta.githubCommitRepo
    ? `${meta.githubCommitOrg}/${meta.githubCommitRepo}`
    : (meta.githubCommitRepo || null);

  return {
    deploymentId: deployment.id,
    repoFullName,
    projectId: deployment.projectId || vercelConfig().projectId,
    environment: target === 'production' ? 'production' : 'preview',
    state: deployment.readyState || deployment.state || 'UNKNOWN',
    url: deployment.url ? `https://${deployment.url}` : null,
    inspectorUrl: deployment.inspectorUrl || null,
    commitSha: sha,
    commitMessage: message,
    target: deployment.target || target,
    creator: deployment.creator?.username || deployment.creator?.email || null,
    createdAtExternal: deployment.createdAt ? new Date(deployment.createdAt).toISOString() : null,
    readyAt: deployment.ready ? new Date(deployment.ready).toISOString() : null,
    meta: {
      githubPrId: meta.githubPrId || null,
      githubCommitRef: meta.githubCommitRef || null,
      githubCommitOrg: meta.githubCommitOrg || null,
      githubCommitRepo: meta.githubCommitRepo || null
    }
  };
}

export function extractPullRequestNumbers(message, meta = {}) {
  const numbers = new Set();
  const text = String(message || '');
  for (const match of text.matchAll(/(?:pull request #|\/pull\/|#)(\d{1,6})/gi)) {
    numbers.add(Number(match[1]));
  }
  if (meta.githubPrId && /^\d+$/.test(String(meta.githubPrId))) {
    numbers.add(Number(meta.githubPrId));
  }
  return [...numbers].filter((n) => n > 0);
}
