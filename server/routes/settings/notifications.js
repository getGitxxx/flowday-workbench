import { requireUser } from '../../../lib/auth.js';
import { sendJson, sendError, readJsonBody, asyncHandler } from '../../../lib/http.js';
import { withTransaction } from '../../../lib/db.js';
import {
  getPublicNotificationSettings,
  getNotificationSettings,
  saveNotificationSettings
} from '../../../lib/notification-settings.js';
import { createOrRetryNotification } from '../../../lib/notifications.js';

export default asyncHandler(async function notificationSettingsRoute(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;

  if (req.method === 'GET') {
    const settings = await getPublicNotificationSettings(user.id);
    return sendJson(res, 200, settings);
  }

  if (req.method !== 'PUT' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, PUT, POST');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', '仅支持 GET、PUT、POST 请求。');
  }

  const body = await readJsonBody(req, { limitBytes: 32_000 });

  if (req.method === 'PUT' || body.action === 'save') {
    const channels = await saveNotificationSettings(user.id, body.channels);
    return sendJson(res, 200, { ok: true, channels });
  }

  if (body.action === 'test') {
    const channelId = String(body.channelId || '');
    if (!channelId) {
      return sendError(res, 400, 'CHANNEL_ID_REQUIRED', '缺少要测试的渠道 ID。');
    }

    const settings = await getNotificationSettings(user.id);
    const channel = settings.channels.find((item) => item.id === channelId);
    if (!channel) {
      return sendError(res, 404, 'CHANNEL_NOT_FOUND', '通知渠道不存在，请先保存设置。');
    }

    const result = await withTransaction((client) =>
      createOrRetryNotification(client, {
        userId: user.id,
        channel: channel.type,
        destination: channel.destination,
        secret: channel.secret,
        title: 'Flowday 通知测试',
        body: '如果你收到这条消息，说明通知渠道已经配置成功。',
        dedupeKey: `test:${channel.id}:${Date.now()}`,
        payload: { test: true }
      })
    );

    if (!result.delivered) {
      return sendError(
        res,
        502,
        'NOTIFICATION_TEST_FAILED',
        result.notification?.error || '测试消息发送失败，请检查 Webhook 地址和签名 Secret。'
      );
    }

    return sendJson(res, 200, {
      ok: true,
      notificationId: result.notification.id,
      status: result.notification.status
    });
  }

  return sendError(res, 400, 'INVALID_ACTION', '不支持的设置操作。');
});
