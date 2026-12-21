const buckets = new Map();

function clientIp(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0]?.trim();
  return forwarded || req.socket?.remoteAddress || 'unknown';
}

function takeBucket(key, limit, windowMs) {
  const now = Date.now();
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    const next = { count: 1, resetAt: now + windowMs };
    buckets.set(key, next);
    return { allowed: true, remaining: limit - 1, resetAt: next.resetAt };
  }

  bucket.count += 1;
  if (bucket.count > limit) {
    return { allowed: false, remaining: 0, resetAt: bucket.resetAt };
  }
  return { allowed: true, remaining: limit - bucket.count, resetAt: bucket.resetAt };
}

export function rateLimit(req, pathname) {
  // Cron endpoints are protected by a dedicated secret and invoked by GitHub Actions.
  if (pathname.startsWith('/cron/')) {
    return { allowed: true, remaining: -1, resetAt: Date.now() + 60_000 };
  }

  const ip = clientIp(req);

  // Webhooks are HMAC-verified, but still get a coarse per-IP cap to limit
  // unauthenticated payload/storage abuse and provider retry storms.
  if (pathname.startsWith('/webhooks/')) {
    const provider = pathname.split('/')[2] || 'unknown';
    const limit = 120;
    const result = takeBucket(`webhook:${provider}:${ip}`, limit, 60_000);
    return { ...result, limit };
  }

  const sensitive = pathname.startsWith('/data/')
    || pathname.startsWith('/auth/')
    || pathname.startsWith('/settings/');
  const limit = sensitive ? 60 : 300;
  const result = takeBucket(`${sensitive ? 'sensitive' : 'api'}:${ip}`, limit, 60_000);
  return { ...result, limit };
}

export function rateLimitHeaders(result) {
  if (!result.limit) return {};
  return {
    'x-ratelimit-limit': String(result.limit),
    'x-ratelimit-remaining': String(Math.max(0, result.remaining)),
    'x-ratelimit-reset': String(Math.ceil(result.resetAt / 1000))
  };
}

// Periodically clear old buckets in long-running local/Node processes.
if (typeof setInterval !== 'undefined') {
  setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(key);
    }
  }, 5 * 60_000).unref?.();
}
