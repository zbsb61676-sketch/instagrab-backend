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

export function createAdminRouter({ repos, config }) {
  const router = Router();

  router.get('/overview', (_req, res) => {
    const counts = repos.stats();
    res.json({
      stats: {
        totalLicenses: counts?.total_licenses || 0,
        activeLicenses: counts?.active_licenses || 0,
        activeDevices: counts?.active_devices || 0,
        openErrors: counts?.open_errors || 0,
      },
      paymentServerUrl: config.paymentServerUrl,
      webhookConfigured: Boolean(config.paymentWebhookSecret),
      recentWebhooks: repos.webhooks.listRecent(10).map((w) => ({
        deliveryId: w.delivery_id,
        event: w.event_type,
        invoiceId: w.invoice_id,
        licenseKey: w.license_key,
        receivedAt: w.received_at,
      })),
    });
  });

  // Licenses
  router.get('/licenses', (_req, res) => {
    const licenses = repos.licenses.list().map((r) => ({
      licenseKey: r.license_key,
      invoiceId: r.invoice_id || null,
      source: r.source,
      plan: r.plan,
      buyerEmail: r.buyer_email || null,
      paymentNetwork: r.payment_network || null,
      paymentAmount: r.payment_amount || null,
      paymentFiat: r.payment_fiat || null,
      maxDevices: r.max_devices,
      activeDevices: Number(r.active_devices ?? 0),
      revoked: Boolean(r.revoked),
      revokedReason: r.revoked_reason || null,
      devices: repos.licenses.listActivations(r.license_key).map((a) => ({
        deviceId: a.device_id,
        deviceLabel: a.device_label || 'Unknown',
        extensionVersion: a.extension_version || null,
        lastSeenAt: a.last_seen_at,
      })),
      createdAt: r.created_at,
    }));
    res.json({ licenses });
  });

  router.post('/licenses/issue', (req, res, next) => {
    try {
      const parsed = issueSchema.parse(req.body);
      const key = (parsed.licenseKey || generateLicenseKey('IGPRO')).toUpperCase();
      if (repos.licenses.get(key)) {
        return res.status(409).json({ error: 'KEY_EXISTS', message: 'License key already exists.' });
      }
      const nowIso = new Date().toISOString();
      repos.licenses.insert({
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
      return res.status(201).json({ license: repos.licenses.get(key) });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/licenses/:key/revoke', (req, res, next) => {
    try {
      const normKey = req.params.key.trim().toUpperCase();
      const { revoked, reason } = revokeSchema.parse(req.body);
      const ok = repos.licenses.setRevoked(normKey, revoked, revoked ? reason || null : null, new Date().toISOString());
      if (!ok) return res.status(404).json({ error: 'NOT_FOUND', message: 'License not found.' });
      return res.json({ licenseKey: normKey, revoked });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/licenses/:key/reset-devices', (req, res) => {
    const normKey = req.params.key.trim().toUpperCase();
    if (!repos.licenses.get(normKey)) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'License not found.' });
    }
    const removed = repos.licenses.deleteAllActivations(normKey);
    return res.json({ licenseKey: normKey, removedDevices: removed });
  });

  router.patch('/licenses/:key', (req, res, next) => {
    try {
      const normKey = req.params.key.trim().toUpperCase();
      const { maxDevices } = patchLicenseSchema.parse(req.body);
      const ok = repos.licenses.setMaxDevices(normKey, maxDevices, new Date().toISOString());
      if (!ok) return res.status(404).json({ error: 'NOT_FOUND', message: 'License not found.' });
      return res.json({ licenseKey: normKey, maxDevices });
    } catch (err) {
      return next(err);
    }
  });

  // Remote config
  router.get('/config', (_req, res) => {
    res.json({ config: serializeConfig(repos.config.get(), config.paymentServerUrl) });
  });

  router.patch('/config', (req, res, next) => {
    try {
      const existing = repos.config.get();
      const parsed = patchConfigSchema.parse(req.body);
      if (parsed.upiUrl) {
        const u = new URL(parsed.upiUrl);
        if (u.protocol !== 'https:' && u.protocol !== 'http:') {
          return res.status(400).json({ error: 'INVALID_URL', message: 'upiUrl must use http(s).' });
        }
      }
      const updated = repos.config.update({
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
  router.get('/reports', (req, res) => {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100));
    const reports = repos.reports.list(limit).map((r) => ({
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
  });

  router.patch('/reports/:id', (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const { resolved } = patchReportSchema.parse(req.body);
      const ok = repos.reports.setResolved(id, resolved);
      if (!ok) return res.status(404).json({ error: 'NOT_FOUND', message: 'Report not found.' });
      return res.json({ id, resolved });
    } catch (err) {
      return next(err);
    }
  });

  router.delete('/reports/:id', (req, res) => {
    const id = Number(req.params.id);
    if (!repos.reports.delete(id)) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Report not found.' });
    }
    return res.json({ deleted: true });
  });

  return router;
}
