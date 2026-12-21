import crypto from 'node:crypto';
import { query } from './db.js';
import { encryptSecret, decryptSecret, maskWebhookUrl } from './secret-box.js';

export const NOTIFICATION_EVENTS = Object.freeze([
  'reminder.due',
  'report.daily',
  'report.weekly'
]);

export const CHANNEL_TYPES = Object.freeze(['webhook', 'feishu']);

export const CHANNEL_EVENT_LABELS = Object.freeze({
  'reminder.due': '到期与自定义提醒',
  'report.daily': '每日日报生成',
  'report.weekly': '每周周报生成'
});

function sanitizeEvents(events) {
  if (!Array.isArray(events)) return [];
  return [...new Set(events.map((event) => String(event || '').trim()))]
    .filter((event) => NOTIFICATION_EVENTS.includes(event));
}

function normalizeChannel(input, existing = null) {
  const type = CHANNEL_TYPES.includes(input?.type) ? input.type : null;
  if (!type) {
    const error = new Error('通知渠道类型不支持。');
    error.statusCode = 400;
    error.code = 'INVALID_CHANNEL_TYPE';
    throw error;
  }

  const id = existing?.id || `ch_${crypto.randomUUID().replaceAll('-', '')}`;
  const name = String(input.name || (type === 'feishu' ? '飞书机器人' : 'Webhook')).trim().slice(0, 40);
  const enabled = input.enabled !== false;
  const events = sanitizeEvents(input.events);

  let destination = typeof input.destination === 'string' ? input.destination.trim() : '';
  if (!destination && existing?.destination) destination = existing.destination;

  let secret = typeof input.secret === 'string' ? input.secret.trim() : '';
  if (!secret && existing?.secret) secret = existing.secret;
  if (input.clearSecret === true) secret = '';

  if (!destination) {
    const error = new Error('请填写 Webhook 地址。');
    error.statusCode = 400;
    error.code = 'DESTINATION_REQUIRED';
    throw error;
  }

  let url;
  try {
    url = new URL(destination);
  } catch {
    const error = new Error('Webhook 地址必须是合法 URL。');
    error.statusCode = 400;
    error.code = 'INVALID_DESTINATION_URL';
    throw error;
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    const error = new Error('Webhook 地址必须使用 http 或 https。');
    error.statusCode = 400;
    error.code = 'INVALID_DESTINATION_PROTOCOL';
    throw error;
  }

  if (type === 'feishu' && !/(^|\.)feishu\.cn$|(^|\.)larksuite\.com$/i.test(url.hostname)) {
    const error = new Error('飞书渠道需要填写飞书/Lark 机器人 Webhook 地址。');
    error.statusCode = 400;
    error.code = 'INVALID_FEISHU_URL';
    throw error;
  }

  if (events.length === 0) {
    const error = new Error(`渠道「${name}」至少订阅一个事件。`);
    error.statusCode = 400;
    error.code = 'EVENTS_REQUIRED';
    throw error;
  }

  return { id, type, name, destination, secret, enabled, events };
}

export function normalizeChannelsInput(channels, existingChannels = []) {
  if (!Array.isArray(channels)) {
    const error = new Error('channels 必须是数组。');
    error.statusCode = 400;
    error.code = 'INVALID_CHANNELS';
    throw error;
  }
  if (channels.length > 5) {
    const error = new Error('最多配置 5 个外部通知渠道。');
    error.statusCode = 400;
    error.code = 'TOO_MANY_CHANNELS';
    throw error;
  }

  const existingById = new Map(existingChannels.map((channel) => [channel.id, channel]));
  const seenIds = new Set();

  return channels.map((input) => {
    const existing = input?.id ? existingById.get(input.id) : null;
    const channel = normalizeChannel(input, existing);
    if (seenIds.has(channel.id)) {
      const error = new Error('渠道 ID 重复。');
      error.statusCode = 400;
      error.code = 'DUPLICATE_CHANNEL_ID';
      throw error;
    }
    seenIds.add(channel.id);
    return channel;
  });
}

export function publicChannel(channel) {
  return {
    id: channel.id,
    type: channel.type,
    name: channel.name,
    enabled: channel.enabled !== false,
    events: channel.events || [],
    destinationConfigured: Boolean(channel.destination),
    destinationMasked: maskWebhookUrl(channel.destination),
    hasSecret: Boolean(channel.secret)
  };
}

function decryptRow(row) {
  if (!row) return { channels: [], preferences: {} };
  try {
    let channels = [];
    if (row.encrypted_config) {
      const json = decryptSecret(row.encrypted_config);
      const parsed = JSON.parse(json || '{"channels":[]}');
      channels = Array.isArray(parsed.channels) ? parsed.channels : [];
    }
    return { channels, preferences: row.preferences || {}, decryptionError: false };
  } catch (error) {
    // Key rotation/ciphertext corruption must not lock the settings page.
    // Return no preserveable secrets; the user can re-enter destinations.
    return {
      channels: [],
      preferences: row.preferences || {},
      decryptionError: true,
      decryptionErrorCode: error.code || 'DECRYPT_FAILED'
    };
  }
}

export async function getNotificationSettings(userId) {
  const result = await query(
    `SELECT encrypted_config, preferences, updated_at
       FROM notification_settings WHERE user_id=$1`,
    [userId]
  );
  const settings = decryptRow(result.rows[0]);
  return {
    ...settings,
    updatedAt: result.rows[0]?.updated_at || null
  };
}

export async function getPublicNotificationSettings(userId) {
  const settings = await getNotificationSettings(userId);
  return {
    channels: settings.channels.map(publicChannel),
    eventOptions: NOTIFICATION_EVENTS.map((event) => ({
      value: event,
      label: CHANNEL_EVENT_LABELS[event]
    })),
    decryptionError: Boolean(settings.decryptionError),
    updatedAt: settings.updatedAt
  };
}

export async function getDecryptedChannels(userId, eventType = null) {
  const settings = await getNotificationSettings(userId);
  return settings.channels.filter((channel) => {
    if (channel.enabled === false) return false;
    if (!channel.destination) return false;
    if (!eventType) return true;
    return Array.isArray(channel.events) && channel.events.includes(eventType);
  });
}

export async function saveNotificationSettings(userId, channels) {
  // Read existing to preserve destination/secret when the UI submits masked fields as blanks.
  const existing = await getNotificationSettings(userId);
  const normalized = normalizeChannelsInput(channels, existing.channels);
  const encryptedConfig = encryptSecret(JSON.stringify({ channels: normalized }));

  await query(
    `INSERT INTO notification_settings (user_id, encrypted_config, preferences)
     VALUES ($1, $2, $3::jsonb)
     ON CONFLICT (user_id) DO UPDATE
       SET encrypted_config=EXCLUDED.encrypted_config,
           updated_at=now()`,
    [userId, encryptedConfig, JSON.stringify({})]
  );

  return normalized.map(publicChannel);
}
