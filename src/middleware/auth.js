import { safeEqual } from '../utils/crypto.js';

export function createApiKeyAuth(apiKey) {
  return function requireApiKey(req, res, next) {
    if (!apiKey) {
      return res.status(503).json({
        error: 'SERVER_MISCONFIGURED',
        message: 'ADMIN_API_KEY is not configured on the server.',
      });
    }
    const authHeader = req.get('authorization') || '';
    const token = authHeader.toLowerCase().startsWith('bearer ')
      ? authHeader.slice(7).trim()
      : (req.get('x-api-key') || '').trim();

    if (!token || !safeEqual(token, apiKey)) {
      return res.status(401).json({ error: 'UNAUTHORIZED', message: 'Missing or invalid API key.' });
    }
    return next();
  };
}

function isLoopback(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

export function createLocalOrApiKeyAuth(apiKey) {
  const requireKey = createApiKeyAuth(apiKey);
  return function requireLocalOrApiKey(req, res, next) {
    const hasProxy = Boolean(req.get('x-forwarded-for') || req.get('x-real-ip'));
    const remote = req.socket?.remoteAddress || '';
    if (!hasProxy && isLoopback(remote)) return next();
    return requireKey(req, res, next);
  };
}
