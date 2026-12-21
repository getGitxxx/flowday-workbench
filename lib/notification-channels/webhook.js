export async function deliverWebhookMessage(destination, payload, { timeoutMs = 8000 } = {}) {
  const target = new URL(destination);
  if (!['http:', 'https:'].includes(target.protocol)) {
    throw new Error('Webhook 地址必须使用 http 或 https。');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(target, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-flowday-event': 'notification'
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });

    if (!response.ok) {
      throw new Error(`Webhook 返回 ${response.status}`);
    }
    return { statusCode: response.status };
  } finally {
    clearTimeout(timer);
  }
}
