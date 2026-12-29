import { Router } from 'express';
import { z } from 'zod';
import { generateLicenseKey } from '../utils/crypto.js';
import { serializeConfig } from './ext.js';

const issueSchema = z.object({
  licenseKey: z.string().trim().min(6).max(64).optional(),
  buyerEmail: z.string().trim().email().max(200).optional().or(z.literal('')),
  maxDevices: z.number().int().min(1).max(20).optional(),
  source: z.enum(['manual', 'zapupi', 'promo', 'usdt']).default('manual'),
});

const revokeSchema = z.object({
  revoked: z.boolean(),
  reason: z.string().trim().max(200).optional(),
});

const patchLicenseSchema = z.object({
  maxDevices: z.number().int().min(1).max(20),
});

const patchConfigSchema = z.object({
  productSlug: z.string().trim().min(2).max(64).optional(),
  priceLabel: z.string().trim().min(1).max(40).optional(),
  promoBanner: z.string().trim().max(200).nullable().optional(),
  minVersion: z.string().trim().min(1).max(20).optional(),
  latestVersion: z.string().trim().min(1).max(20).optional(),
  maintenanceMode: z.boolean().optional(),
  maintenanceMessage: z.string().trim().max(240).nullable().optional(),
  usdtEnabled: z.boolean().optional(),
  upiEnabled: z.boolean().optional(),
  upiUrl: z.string().url().max(500).optional(),
  selectors: z.record(z.string(), z.unknown()).nullable().optional(),
});

const patchReportSchema = z.object({
  resolved: z.boolean(),
});

const testEmailSchema = z.object({
  to: z.string().trim().email('Enter a valid recipient email.').max(200),
});

export function createAdminRouter({ repos, config, emailService }) {
  const router = Router();

  router.get('/overview', async (_req, res, next) => {
    try {
      const [counts, recent] = await Promise.all([repos.stats(), repos.webhooks.listRecent(10)]);
      res.json({
        stats: {
          totalLicenses: counts?.total_licenses || 0,
          activeLicenses: counts?.active_licenses || 0,
          activeDevices: counts?.active_devices || 0,
          openErrors: counts?.open_errors || 0,
        },
        paymentServerUrl: config.paymentServerUrl,
        webhookConfigured: Boolean(config.paymentWebhookSecret),
        recentWebhooks: recent.map((w) => ({
          deliveryId: w.delivery_id,
          event: w.event_type,
          invoiceId: w.invoice_id,
          licenseKey: w.license_key,
          receivedAt: w.received_at,
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  // Licenses
  router.get('/licenses', async (_req, res, next) => {
    try {
      const rows = await repos.licenses.list();
      const licenses = await Promise.all(
        rows.map(async (r) => ({
          licenseKey: r.license_key,
          invoiceId: r.invoice_id || null,
          source: r.source,
          plan: r.plan,
          buyerEmail: r.buyer_email || null,
          paymentNetwork: r.payment_network || null,
          paymentAmount: r.payment_amount || null,
          paymentFiat: r.payment_fiat || null,
          maxDevices: Number(r.max_devices),
          activeDevices: Number(r.active_devices ?? 0),
          revoked: Boolean(r.revoked),
          revokedReason: r.revoked_reason || null,
          devices: (await repos.licenses.listActivations(r.license_key)).map((a) => ({
            deviceId: a.device_id,
            deviceLabel: a.device_label || 'Unknown',
            extensionVersion: a.extension_version || null,
            lastSeenAt: a.last_seen_at,
          })),
          createdAt: r.created_at,
        }))
      );
      res.json({ licenses });
    } catch (err) {
      next(err);
    }
  });

  router.post('/licenses/issue', async (req, res, next) => {
    try {
      const parsed = issueSchema.parse(req.body);
      const key = (parsed.licenseKey || generateLicenseKey('IGPRO')).toUpperCase();
      if (await repos.licenses.get(key)) {
        return res.status(409).json({ error: 'KEY_EXISTS', message: 'License key already exists.' });
      }
      const nowIso = new Date().toISOString();
      await repos.licenses.insert({
        license_key: key,
        invoice_id: null,
        source: parsed.source,
        plan: 'lifetime',
        buyer_email: parsed.buyerEmail || null,
        payment_network: null,
        payment_amount: null,
        payment_fiat: null,
        max_devices: parsed.maxDevices ?? config.defaultMaxDevices,
        created_at: nowIso,
        updated_at: nowIso,
      });
      return res.status(201).json({ license: await repos.licenses.get(key) });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/licenses/:key/revoke', async (req, res, next) => {
    try {
      const normKey = req.params.key.trim().toUpperCase();
      const { revoked, reason } = revokeSchema.parse(req.body);
      const ok = await repos.licenses.setRevoked(normKey, revoked, revoked ? reason || null : null, new Date().toISOString());
      if (!ok) return res.status(404).json({ error: 'NOT_FOUND', message: 'License not found.' });
      return res.json({ licenseKey: normKey, revoked });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/licenses/:key/reset-devices', async (req, res, next) => {
    try {
      const normKey = req.params.key.trim().toUpperCase();
      if (!(await repos.licenses.get(normKey))) {
        return res.status(404).json({ error: 'NOT_FOUND', message: 'License not found.' });
      }
      const removed = await repos.licenses.deleteAllActivations(normKey);
      return res.json({ licenseKey: normKey, removedDevices: removed });
    } catch (err) {
      return next(err);
    }
  });

  router.patch('/licenses/:key', async (req, res, next) => {
    try {
      const normKey = req.params.key.trim().toUpperCase();
      const { maxDevices } = patchLicenseSchema.parse(req.body);
      const ok = await repos.licenses.setMaxDevices(normKey, maxDevices, new Date().toISOString());
      if (!ok) return res.status(404).json({ error: 'NOT_FOUND', message: 'License not found.' });
      return res.json({ licenseKey: normKey, maxDevices });
    } catch (err) {
      return next(err);
    }
  });

  // Remote config
  router.get('/config', async (_req, res, next) => {
    try {
      res.json({ config: serializeConfig(await repos.config.get(), config.paymentServerUrl) });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/config', async (req, res, next) => {
    try {
      const existing = await repos.config.get();
      const parsed = patchConfigSchema.parse(req.body);
      if (parsed.upiUrl) {
        const u = new URL(parsed.upiUrl);
        if (u.protocol !== 'https:' && u.protocol !== 'http:') {
          return res.status(400).json({ error: 'INVALID_URL', message: 'upiUrl must use http(s).' });
        }
      }
      const updated = await repos.config.update({
        product_slug: parsed.productSlug ?? existing.product_slug,
        price_label: parsed.priceLabel ?? existing.price_label,
        promo_banner: parsed.promoBanner !== undefined ? parsed.promoBanner || null : existing.promo_banner,
        min_version: parsed.minVersion ?? existing.min_version,
        latest_version: parsed.latestVersion ?? existing.latest_version,
        maintenance_mode: parsed.maintenanceMode !== undefined ? parsed.maintenanceMode : Boolean(existing.maintenance_mode),
        maintenance_message:
          parsed.maintenanceMessage !== undefined ? parsed.maintenanceMessage || null : existing.maintenance_message,
        usdt_enabled: parsed.usdtEnabled !== undefined ? parsed.usdtEnabled : Boolean(existing.usdt_enabled),
        upi_enabled: parsed.upiEnabled !== undefined ? parsed.upiEnabled : Boolean(existing.upi_enabled),
        upi_url: parsed.upiUrl ?? existing.upi_url,
        selectors_json:
          parsed.selectors !== undefined ? (parsed.selectors ? JSON.stringify(parsed.selectors) : null) : existing.selectors_json,
        updated_at: new Date().toISOString(),
      });
      return res.json({ config: serializeConfig(updated, config.paymentServerUrl) });
    } catch (err) {
      return next(err);
    }
  });

  // Error reports
  router.get('/reports', async (req, res, next) => {
    try {
      const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100));
      const rows = await repos.reports.list(limit);
      const reports = rows.map((r) => ({
        id: r.id,
        feature: r.feature,
        errorCode: r.error_code || null,
        message: r.message,
        extensionVersion: r.extension_version || null,
        pagePathType: r.page_path_type || null,
        occurrences: r.occurrences,
        firstSeenAt: r.first_seen_at,
        lastSeenAt: r.last_seen_at,
        resolved: Boolean(r.resolved),
      }));
      res.json({ reports });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/reports/:id', async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const { resolved } = patchReportSchema.parse(req.body);
      const ok = await repos.reports.setResolved(id, resolved);
      if (!ok) return res.status(404).json({ error: 'NOT_FOUND', message: 'Report not found.' });
      return res.json({ id, resolved });
    } catch (err) {
      return next(err);
    }
  });

  router.delete('/reports/:id', async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      if (!(await repos.reports.delete(id))) {
        return res.status(404).json({ error: 'NOT_FOUND', message: 'Report not found.' });
      }
      return res.json({ deleted: true });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/email/test', async (req, res, next) => {
    try {
      if (!emailService?.isConfigured()) {
        return res.status(503).json({
          error: 'EMAIL_NOT_CONFIGURED',
          message: 'Set RESEND_API_KEY and EMAIL_FROM in environment variables.',
        });
      }
      const { to } = testEmailSchema.parse(req.body || {});
      const result = await emailService.sendLicenseEmail({
        to,
        licenseKey: 'IGPRO-TEST-0000-DEMO',
        invoiceId: `test_${Date.now()}`,
        paymentNetwork: 'TEST',
        paymentAmount: '0.00 USDT',
        paymentFiat: '0.00 INR',
      });
      if (!result.sent) {
        return res.status(502).json({ error: 'EMAIL_SEND_FAILED', message: result.error || 'Send failed' });
      }
      return res.json({ sent: true, id: result.id });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}
