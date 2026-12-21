import { sendError, sendJson } from '../lib/http.js';
import { rateLimit, rateLimitHeaders } from '../lib/rate-limit.js';

import healthHandler from './routes/health.js';
import captureHandler from './routes/capture.js';
import loginHandler from './routes/auth/login.js';
import logoutHandler from './routes/auth/logout.js';
import meHandler from './routes/auth/me.js';
import passwordHandler from './routes/auth/password.js';
import cronHealthHandler from './routes/cron/health.js';
import genericWebhookHandler from './routes/webhooks/generic.js';
import projectsHandler from './routes/projects/index.js';
import projectItemHandler from './routes/projects/item.js';
import taskSyncHandler from './routes/tasks/sync.js';
import taskDetailHandler from './routes/tasks/detail.js';
import taskSearchHandler from './routes/tasks/search.js';
import tokensHandler from './routes/tokens/index.js';
import tokenItemHandler from './routes/tokens/[id].js';
import viewsHandler from './routes/views/index.js';
import viewItemHandler from './routes/views/[id].js';
import githubSearchHandler from './routes/github/search.js';
import githubLinksHandler from './routes/github/links.js';
import githubUnlinkHandler from './routes/github/unlink.js';
import githubBranchHandler from './routes/github/branch.js';
import deliveryHandler from './routes/delivery/index.js';
import deliverySummaryHandler from './routes/delivery/summary.js';
import attachmentsHandler from './routes/attachments/index.js';
import attachmentDownloadHandler from './routes/attachments/download.js';
import attachmentDeleteHandler from './routes/attachments/delete.js';
import inboxHandler from './routes/inbox/index.js';
import inboxBatchHandler from './routes/inbox/batch.js';
import inboxItemHandler from './routes/inbox/item.js';
import inboxConvertHandler from './routes/inbox/convert.js';
import timeEntriesHandler from './routes/time-entries/index.js';
import timeEntryTimerHandler from './routes/time-entries/timer.js';
import timeEntryItemHandler from './routes/time-entries/item.js';
import dailyPlanHandler from './routes/daily-plan.js';
import dailyReportHandler from './routes/reports/daily.js';
import periodReportHandler from './routes/reports/period.js';
import cronDailyReportHandler from './routes/cron/daily-report.js';
import cronWeeklyReportHandler from './routes/cron/weekly-report.js';
import remindersHandler from './routes/reminders/index.js';
import reminderItemHandler from './routes/reminders/item.js';
import notificationsHandler from './routes/notifications/index.js';
import notificationSettingsHandler from './routes/settings/notifications.js';
import recurringHandler from './routes/recurring/index.js';
import calendarTokensHandler from './routes/calendar/tokens.js';
import calendarFeedHandler from './routes/calendar/feed.js';
import metricsHandler from './routes/metrics/index.js';
import metricsDrillHandler from './routes/metrics/drill.js';
import dataExportHandler from './routes/data/export.js';
import dataImportHandler from './routes/data/import.js';
import deleteAccountHandler from './routes/data/delete-account.js';
import trashHandler from './routes/trash/index.js';
import auditHandler from './routes/audit/index.js';
import cronRemindersHandler from './routes/cron/reminders.js';
import cronSyncDeliveryHandler from './routes/cron/sync-delivery.js';
import githubWebhookHandler from './routes/webhooks/github.js';
import vercelWebhookHandler from './routes/webhooks/vercel.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function normalizePath(req) {
  const rewritePath = req.query?.path;
  if (rewritePath) {
    const segments = Array.isArray(rewritePath) ? rewritePath : String(rewritePath).split('/');
    return `/${segments.filter(Boolean).map((part) => decodeURIComponent(part)).join('/')}`;
  }

  const slug = req.query?.slug;
  if (slug) {
    const segments = Array.isArray(slug) ? slug : [slug];
    return `/${segments.map((part) => decodeURIComponent(String(part))).join('/')}`;
  }

  const originalPath = req.headers?.['x-vercel-original-pathname'];
  if (typeof originalPath === 'string' && originalPath.startsWith('/api/')) {
    return originalPath.slice(4);
  }

  let pathname;
  try {
    pathname = new URL(req.url, 'http://localhost').pathname;
  } catch {
    pathname = req.url || '/';
  }

  pathname = pathname.replace(/^\/api(?=\/|$)/, '');
  if (!pathname.startsWith('/')) pathname = `/${pathname}`;
  return pathname.replace(/\/{2,}/g, '/');
}

function resolveRoute(pathname) {
  switch (pathname) {
    case '/health':
      return healthHandler;
    case '/capture':
      return captureHandler;
    case '/auth/login':
      return loginHandler;
    case '/auth/logout':
      return logoutHandler;
    case '/auth/me':
      return meHandler;
    case '/auth/password':
      return passwordHandler;
    case '/cron/health':
      return cronHealthHandler;
    case '/webhooks/generic':
      return genericWebhookHandler;
    case '/webhooks/github':
      return githubWebhookHandler;
    case '/webhooks/vercel':
      return vercelWebhookHandler;
    case '/cron/sync-delivery':
      return cronSyncDeliveryHandler;
    case '/delivery':
      return deliveryHandler;
    case '/delivery/summary':
      return deliverySummaryHandler;
    case '/attachments':
      return attachmentsHandler;
    case '/attachments/download':
      return attachmentDownloadHandler;
    case '/attachments/delete':
      return attachmentDeleteHandler;
    case '/inbox':
      return inboxHandler;
    case '/inbox/batch':
      return inboxBatchHandler;
    case '/inbox/item':
      return inboxItemHandler;
    case '/inbox/convert':
      return inboxConvertHandler;
    case '/time-entries':
      return timeEntriesHandler;
    case '/time-entries/timer':
      return timeEntryTimerHandler;
    case '/time-entries/item':
      return timeEntryItemHandler;
    case '/daily-plan':
      return dailyPlanHandler;
    case '/reports/daily':
      return dailyReportHandler;
    case '/reports/period':
      return periodReportHandler;
    case '/cron/daily-report':
      return cronDailyReportHandler;
    case '/cron/weekly-report':
      return cronWeeklyReportHandler;
    case '/reminders':
      return remindersHandler;
    case '/reminders/item':
      return reminderItemHandler;
    case '/notifications':
      return notificationsHandler;
    case '/settings/notifications':
      return notificationSettingsHandler;
    case '/recurring':
      return recurringHandler;
    case '/calendar/tokens':
      return calendarTokensHandler;
    case '/calendar/feed':
      return calendarFeedHandler;
    case '/cron/reminders':
      return cronRemindersHandler;
    case '/metrics':
      return metricsHandler;
    case '/metrics/drill':
      return metricsDrillHandler;
    case '/data/export':
      return dataExportHandler;
    case '/data/import':
      return dataImportHandler;
    case '/data/delete-account':
      return deleteAccountHandler;
    case '/trash':
      return trashHandler;
    case '/audit':
      return auditHandler;
    case '/projects':
      return projectsHandler;
    case '/projects/item':
      return projectItemHandler;
    case '/tasks/sync':
      return taskSyncHandler;
    case '/tasks/detail':
      return taskDetailHandler;
    case '/tasks/search':
      return taskSearchHandler;
    case '/github/search':
      return githubSearchHandler;
    case '/github/links':
      return githubLinksHandler;
    case '/github/unlink':
      return githubUnlinkHandler;
    case '/github/branch':
      return githubBranchHandler;
    case '/tokens':
      return tokensHandler;
    case '/views':
      return viewsHandler;
    default:
      break;
  }

  let match = pathname.match(/^\/tokens\/([^/]+)$/);
  if (match) return withPathId(tokenItemHandler, match[1]);

  match = pathname.match(/^\/views\/([^/]+)$/);
  if (match) return withPathId(viewItemHandler, match[1]);

  return null;
}

function withPathId(handler, id) {
  return async (req, res) => {
    req.query = { ...(req.query || {}), id };
    return handler(req, res);
  };
}

const MAX_REQUEST_BODY_BYTES = 8_500_000;

export default async function router(req, res) {
  const pathname = normalizePath(req);

  const limit = rateLimit(req, pathname);
  const headers = rateLimitHeaders(limit);
  if (Object.keys(headers).length) {
    for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
  }
  if (!limit.allowed) {
    res.setHeader('retry-after', String(Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000))));
    return sendJson(res, 429, {
      error: { code: 'RATE_LIMITED', message: '请求过于频繁，请稍后再试。' }
    });
  }

  if (['POST', 'PUT', 'PATCH'].includes(req.method || '')) {
    const contentLength = Number(req.headers['content-length'] || 0);
    if (contentLength > MAX_REQUEST_BODY_BYTES) {
      return sendJson(res, 413, {
        error: { code: 'BODY_TOO_LARGE', message: '请求体超过统一大小限制。' }
      });
    }
  }

  const dynamicId = pathname.match(/^\/(?:tokens|views)\/([^/]+)$/)?.[1];

  if (dynamicId && !UUID_RE.test(dynamicId)) {
    return sendError(res, 400, 'INVALID_ID', '资源 ID 不合法。');
  }

  const handler = resolveRoute(pathname);
  if (!handler) {
    return sendError(res, 404, 'NOT_FOUND', '接口不存在。');
  }

  return handler(req, res);
}
