// Simple per-user sliding-window rate limiter (default: 5 requests per 10 seconds).
export function createRateLimiter({ maxRequests = 5, windowMs = 10000 } = {}) {
  const hits = new Map(); // userId -> number[] timestamps

  function middleware(req, res, next) {
    const key = req.user?.id || req.ip || 'anonymous';
    const now = Date.now();
    const cutoff = now - windowMs;

    const recent = (hits.get(key) || []).filter((ts) => ts > cutoff);
    if (recent.length >= maxRequests) {
      const oldest = recent[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      res.set('Retry-After', String(retryAfterSec));
      return res.status(429).json({
        error: `Rate limit exceeded: max ${maxRequests} messages per ${windowMs / 1000} seconds.`,
        retryAfterSec,
      });
    }

    recent.push(now);
    hits.set(key, recent);
    return next();
  }

  middleware.reset = () => hits.clear();
  return middleware;
}
