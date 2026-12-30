import express from 'express';
import helmet from 'helmet';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ZodError } from 'zod';
import {
  buildAdminSessionCookie,
  clearAdminSessionCookie,
  createApiKeyAuth,
  createLocalOrApiKeyAuth,
} from './middleware/auth.js';
import { createRateLimiter } from './middleware/rateLimit.js';
import { safeEqual } from './utils/crypto.js';
import { createAdminRouter } from './routes/admin.js';
import { createExtRouter } from './routes/ext.js';
import { createLicensesRouter } from './routes/licenses.js';
import { createWebhooksRouter } from './routes/webhooks.js';
import { createZapUpiRouter, createZapUpiWebhookHandler } from './routes/zapupi.js';
import { createPortalRouter } from './routes/portal.js';
import { createStatusRouter } from './routes/status.js';
import { createEmailService } from './services/emailService.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, '..', 'public');

export function createApp({ config, repos, emailService }) {
  const effectiveEmailService = emailService || createEmailService({ config });
  const app = express();
  app.disable('x-powered-by');
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
        },
      },
    })
  );

  // Capture exact raw UTF-8 body for HMAC-SHA256 webhook verification
  app.use(
    express.json({
      limit: '100kb',
      verify: (req, _res, buf) => {
        req.rawBody = buf.toString('utf8');
      },
    })
  );

  // Static Coterie UI (Landing, Privacy Policy, Admin)
  app.use('/static', express.static(publicDir));
  app.get('/', (req, res) => {
    if ((req.get('accept') || '').includes('text/html')) {
      return res.sendFile(path.join(publicDir, 'landing.html'));
    }
    return res.json({ service: 'instagrab-backend', status: 'running', health: '/health', landing: '/', privacy: '/privacy', admin: '/admin' });
  });
  app.get('/privacy', (_req, res) => res.sendFile(path.join(publicDir, 'privacy.html')));
  app.get('/admin', (_req, res) => res.sendFile(path.join(publicDir, 'admin.html')));
  app.get('/robots.txt', (_req, res) => {
    res.type('text/plain');
    return res.sendFile(path.join(publicDir, 'robots.txt'));
  });
  app.get('/sitemap.xml', (_req, res) => {
    res.type('application/xml');
    return res.sendFile(path.join(publicDir, 'sitemap.xml'));
  });
  app.get('/download', (_req, res) => {
    const zipPath = path.join(publicDir, 'downloads', 'instagrab-v1.3.0.zip');
    return res.download(zipPath, 'instagrab-v1.3.0.zip');
  });
  app.get('/download/android', (_req, res) => {
    const apkPath = path.join(publicDir, 'downloads', 'InstaGrab.apk');
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    return res.download(apkPath, 'InstaGrab.apk');
  });

  // Public health check
  app.get('/health', (_req, res) => {
    res.json({
      service: 'instagrab-backend',
      status: 'ok',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      webhookConfigured: Boolean(config.paymentWebhookSecret),
      zapupiConfigured: Boolean(config.zapupiApiKey),
      emailConfigured: effectiveEmailService.isConfigured(),
    });
  });

  // Public extension & license routes
  app.use('/licenses', createLicensesRouter({ repos, config }));
  app.use('/ext', createExtRouter({ repos, config }));

  // Signed webhook receiver from USDT Payment Verifier server
  app.use('/webhooks', createWebhooksRouter({ repos, config, emailService: effectiveEmailService }));
  // Server-verified ZapUPI webhook & hosted checkout routes
  app.post('/webhooks/zapupi', createZapUpiWebhookHandler({ repos, config, emailService: effectiveEmailService }));
  app.use('/zapupi', createZapUpiRouter({ repos, config, publicDir, emailService: effectiveEmailService }));
  // Buyer self-serve license lookup & device seat manager
  app.use('/portal', createPortalRouter({ repos, publicDir }));
  // Public live system status page
  app.use('/status', createStatusRouter({ config, emailService: effectiveEmailService, publicDir }));

  // Admin API (local bridge + session cookie + API-key-protected /api/v1/*)
  const limiter = createRateLimiter({
    windowMs: config.rateLimitWindowMs,
    maxRequests: config.rateLimitMaxRequests,
  });
  const authLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 15 });
  app.post('/admin/auth', authLimiter, (req, res) => {
    if (!config.adminApiKey) {
      return res.status(503).json({ error: 'SERVER_MISCONFIGURED', message: 'ADMIN_API_KEY is not configured.' });
    }
    const supplied = String(req.body?.apiKey || '').trim();
    if (!supplied || !safeEqual(supplied, config.adminApiKey)) {
      return res.status(401).json({ error: 'UNAUTHORIZED', message: 'Invalid admin API key.' });
    }
    const secure = config.nodeEnv === 'production';
    res.set('Set-Cookie', buildAdminSessionCookie(config.adminApiKey, { secure }));
    return res.json({ ok: true });
  });
  app.post('/admin/logout', (_req, res) => {
    const secure = config.nodeEnv === 'production';
    res.set('Set-Cookie', clearAdminSessionCookie({ secure }));
    return res.json({ ok: true });
  });
  const adminRouter = createAdminRouter({ repos, config, emailService: effectiveEmailService });
  app.use('/admin/api', limiter, createLocalOrApiKeyAuth(config.adminApiKey), adminRouter);
  app.use('/api/v1', limiter, createApiKeyAuth(config.adminApiKey), adminRouter);

  app.use((req, res) => {
    res.status(404).json({ error: 'NOT_FOUND', message: `Route ${req.method} ${req.path} not found` });
  });

  app.use((err, _req, res, _next) => {
    if (err instanceof ZodError) {
      return res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: 'Request validation failed',
        details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    console.error('[instagrab-backend] error:', err);
    return res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Unexpected server error.' });
  });

  return app;
}
