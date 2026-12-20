import { requireUser } from '../../../lib/auth.js';
import { sendJson, sendError, asyncHandler } from '../../../lib/http.js';
import {
  GitHubApiError,
  parseGitHubReference,
  resolveGitHubObject,
  searchGitHubIssues,
  searchGitHubRepositories
} from '../../../lib/github.js';

function getSearchParams(req) {
  const url = new URL(req.url, 'http://localhost');
  return {
    q: String(req.query?.q || url.searchParams.get('q') || '').trim(),
    repo: String(req.query?.repo || url.searchParams.get('repo') || '').trim(),
    kind: String(req.query?.kind || url.searchParams.get('kind') || 'all'),
    type: String(req.query?.type || url.searchParams.get('type') || 'issues')
  };
}

export default asyncHandler(async function githubSearch(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET 请求。');
  }

  const { q, repo, kind, type } = getSearchParams(req);
  if (!q) return sendJson(res, 200, { items: [] });
  if (q.length > 200) return sendError(res, 400, 'QUERY_TOO_LONG', '搜索词不能超过 200 个字符。');

  try {
    if (type === 'repos') {
      const repositories = await searchGitHubRepositories(q);
      return sendJson(res, 200, { items: repositories });
    }

    const resolved = parseGitHubReference(q, repo) ? await resolveGitHubObject(q, repo) : null;
    if (resolved) return sendJson(res, 200, { items: [resolved], resolved: true });

    const items = await searchGitHubIssues(q, { repo, kind });
    return sendJson(res, 200, { items });
  } catch (error) {
    if (error instanceof GitHubApiError) {
      return sendError(res, error.status, error.code, error.message, {
        ...(error.resetAt ? { resetAt: error.resetAt } : {})
      });
    }
    throw error;
  }
});
