import { Router } from 'express';
import { z } from 'zod';
import { createRateLimiter } from '../middleware/rateLimit.js';

const reportSchema = z.object({
  feature: z.string().trim().min(1).max(64),
  errorCode: z.string().trim().max(64).optional(),
  message: z.string().trim().min(1).max(500),
  extensionVersion: z.string().trim().max(24).optional(),
  pagePathType: z
    .enum(['feed', 'reel', 'post', 'story', 'highlight', 'profile', 'dm', 'popup', 'background', 'other'])
    .optional(),
});

function sanitizeText(text) {
  return String(text || '')
    .replace(/https?:\/\/\S+/gi, '[url]')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
    .replace(/@[a-zA-Z0-9._]{2,30}/g, '@[user]')
    .slice(0, 500);
}

export function serializeConfig(row, paymentServerUrl) {
  let selectors = null;
  if (row.selectors_json) {
    try {
      selectors = JSON.parse(row.selectors_json);
    } catch {
      selectors = null;
    }
  }
  const slug = row.product_slug || 'instagrab-pro';
  return {
    productSlug: slug,
    buyUrl: `${paymentServerUrl}/buy/${slug}`,
    priceLabel: row.price_label || '₹499',
    promoBanner: row.promo_banner || null,
    minVersion: row.min_version || '1.0.2',
    latestVersion: row.latest_version || '1.3.0',
    maintenanceMode: Boolean(row.maintenance_mode),
    maintenanceMessage: row.maintenance_message || null,
    usdtEnabled: Boolean(row.usdt_enabled),
    upiEnabled: Boolean(row.upi_enabled),
    upiUrl: row.upi_url || 'https://instagrab-backend.onrender.com/zapupi/pay',
    selectors,
    updatedAt: row.updated_at,
  };
}

export function createExtRouter({ repos, config }) {
  const router = Router();
  const cfgLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 60 });
  const repLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 15 });

  router.get('/config', cfgLimiter, async (_req, res, next) => {
    try {
      res.set('Cache-Control', 'public, max-age=60');
      res.json({ config: serializeConfig(await repos.config.get(), config.paymentServerUrl) });
    } catch (err) {
      next(err);
    }
  });

  router.get('/social-proof', cfgLimiter, async (_req, res, next) => {
    try {
      const stats = await repos.stats();
      res.set('Cache-Control', 'public, max-age=60');
      res.json({
        status: 'ok',
        activeLicenses: Number(stats.active_licenses ?? 0),
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/ref-click', repLimiter, async (req, res) => {
    const raw = typeof req.body?.refCode === 'string' ? req.body.refCode.trim().toUpperCase() : '';
    if (!/^IG[A-Z0-9]{4,12}$/.test(raw)) {
      return res.status(400).json({ ok: false });
    }
    const rewardsUrl = (process.env.REWARDS_SERVER_URL || 'https://instagrab-rewards-server.onrender.com').replace(/\/+$/, '');
    try {
      const r = await fetch(`${rewardsUrl}/api/ref/click`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refCode: raw }),
      });
      return res.json({ ok: r.ok });
    } catch {
      return res.json({ ok: false });
    }
  });

  router.post('/report', repLimiter, async (req, res, next) => {
    try {
      const parsed = reportSchema.parse(req.body);
      await repos.reports.upsert(
        {
          feature: parsed.feature,
          errorCode: parsed.errorCode || '',
          message: sanitizeText(parsed.message),
          extensionVersion: parsed.extensionVersion || '',
          pagePathType: parsed.pagePathType || null,
        },
        new Date().toISOString()
      );
      res.status(202).json({ accepted: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
