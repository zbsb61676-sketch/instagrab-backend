export function createRateLimiter({ windowMs = 60_000, maxRequests = 120 } = {}) {
  const buckets = new Map();
  const cleanup = setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [ip, list] of buckets) {
      const recent = list.filter((t) => t > cutoff);
      if (recent.length === 0) buckets.delete(ip);
      else buckets.set(ip, recent);
    }
  }, windowMs);
  if (typeof cleanup.unref === 'function') cleanup.unref();

  return function rateLimit(req, res, next) {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const now = Date.now();
    const cutoff = now - windowMs;
    const list = (buckets.get(ip) || []).filter((t) => t > cutoff);
    if (list.length >= maxRequests) {
      const retrySec = Math.max(1, Math.ceil((list[0] + windowMs - now) / 1000));
      res.set('Retry-After', String(retrySec));
      return res.status(429).json({
        error: 'RATE_LIMITED',
        message: 'Too many requests. Please slow down.',
      });
    }
    list.push(now);
    buckets.set(ip, list);
    return next();
  };
}
