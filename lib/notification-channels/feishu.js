import crypto from 'node:crypto';

function signFeishu(secret, timestamp) {
  const stringToSign = `${timestamp}\n${secret}`;
  return crypto
    .createHmac('sha256', stringToSign)
    .update('')
    .digest('base64');
}

export function buildFeishuText({ title, body }) {
  const text = `${title}${body ? `\n${body}` : ''}`.slice(0, 28_000);
  return {
    msg_type: 'text',
    content: { text }
  };
}

export async function deliverFeishuMessage(destination, { title, body }, { secret = '', timeoutMs = 8000 } = {}) {
  const url = new URL(destination);
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('飞书 Webhook 地址必须使用 http 或 https。');
  }

  const payload = buildFeishuText({ title, body });
  if (secret) {
    const timestamp = Math.floor(Date.now() / 1000);
    payload.timestamp = String(timestamp);
    payload.sign = signFeishu(secret, timestamp);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(`飞书 Webhook 返回 HTTP ${response.status}`);
    }

    // Feishu custom bots return code 0 on success; some gateway responses use StatusCode.
    const code = typeof data.code === 'number' ? data.code : data.StatusCode;
    if (code !== undefined && code !== 0) {
      throw new Error(`飞书消息发送失败：${data.msg || data.StatusMessage || code}`);
    }

    return { statusCode: response.status, providerCode: code ?? 0 };
  } finally {
    clearTimeout(timer);
  }
}
