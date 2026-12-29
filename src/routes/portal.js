import path from 'node:path';
import { Router } from 'express';
import { z } from 'zod';
import { createRateLimiter } from '../middleware/rateLimit.js';

const lookupSchema = z.object({
  mode: z.enum(['key', 'order']),
  licenseKey: z.string().trim().max(128).optional(),
  invoiceId: z.string().trim().max(128).optional(),
  email: z.string().trim().email('Enter a valid email address.').max(200).optional().or(z.literal('')),
});

const releaseDeviceSchema = z.object({
  mode: z.enum(['key', 'order']),
  licenseKey: z.string().trim().max(128).optional(),
  invoiceId: z.string().trim().max(128).optional(),
  email: z.string().trim().max(200).optional(),
  deviceId: z.string().trim().min(4).max(128),
});

function maskDeviceId(id) {
  const s = String(id || '');
  if (s.length <= 8) return s;
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
}

async function resolveAuthorizedLicense(repos, { mode, licenseKey, invoiceId, email }) {
  const normEmail = String(email || '').trim().toLowerCase();

  if (mode === 'key') {
    const normKey = String(licenseKey || '').trim().toUpperCase();
    if (!normKey) return null;
    const record = await repos.licenses.get(normKey);
    if (!record) return null;
    // If license has a buyer_email recorded and user supplied email, check it gently;
    // possessing the exact secret IGPRO key itself proves ownership.
    if (normEmail && record.buyer_email && record.buyer_email.trim().toLowerCase() !== normEmail) {
      return null;
    }
    return record;
  }

  // mode === 'order': REQUIRE both invoice/order ID AND matching buyer email
  const cleanInvoiceId = String(invoiceId || '').trim();
  if (!cleanInvoiceId || !normEmail) return null;

  const record = await repos.licenses.getByInvoice(cleanInvoiceId);
  if (!record || !record.buyer_email) return null;
  if (record.buyer_email.trim().toLowerCase() !== normEmail) return null;
  return record;
}

export function createPortalRouter({ repos, publicDir }) {
  const router = Router();
  const lookupLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 15 });
  const actionLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 15 });

  router.get('/', (_req, res) => {
    res.sendFile(path.join(publicDir, 'portal.html'));
  });

  router.post('/lookup', lookupLimiter, async (req, res, next) => {
    try {
      const parsed = lookupSchema.parse(req.body || {});
      res.set('Cache-Control', 'no-store');

      if (parsed.mode === 'order' && (!parsed.invoiceId || !parsed.email)) {
        return res.status(400).json({
          error: 'MISSING_FIELDS',
          message: 'Enter both your Invoice / Order ID and purchase email.',
        });
      }
      if (parsed.mode === 'key' && !parsed.licenseKey) {
        return res.status(400).json({
          error: 'MISSING_FIELDS',
          message: 'Enter your IGPRO license key.',
        });
      }

      const record = await resolveAuthorizedLicense(repos, parsed);
      if (!record) {
        return res.status(404).json({
          error: 'NOT_FOUND',
          message: 'No matching license found. Double-check your details and try again.',
        });
      }

      const activations = await repos.licenses.listActivations(record.license_key);
      return res.json({
        license: {
          licenseKey: record.license_key,
          invoiceId: record.invoice_id || null,
          source: record.source,
          plan: record.plan || 'lifetime',
          buyerEmail: record.buyer_email || null,
          paymentNetwork: record.payment_network || null,
          paymentAmount: record.payment_amount || null,
          paymentFiat: record.payment_fiat || null,
          revoked: Boolean(record.revoked),
          revokedReason: record.revoked_reason || null,
          maxDevices: Number(record.max_devices),
          activeDevices: activations.length,
          createdAt: record.created_at,
          devices: activations.map((a) => ({
            deviceId: a.device_id,
            deviceIdMasked: maskDeviceId(a.device_id),
            deviceLabel: a.device_label || 'Browser device',
            extensionVersion: a.extension_version || null,
            activatedAt: a.activated_at,
            lastSeenAt: a.last_seen_at,
          })),
        },
      });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/release-device', actionLimiter, async (req, res, next) => {
    try {
      const parsed = releaseDeviceSchema.parse(req.body || {});
      res.set('Cache-Control', 'no-store');

      const record = await resolveAuthorizedLicense(repos, parsed);
      if (!record) {
        return res.status(404).json({
          error: 'NOT_FOUND',
          message: 'License verification failed. Please look up your license again.',
        });
      }

      const removed = await repos.licenses.deleteActivation(record.license_key, parsed.deviceId);
      const activations = await repos.licenses.listActivations(record.license_key);

      return res.json({
        released: removed,
        activeDevices: activations.length,
        maxDevices: Number(record.max_devices),
        devices: activations.map((a) => ({
          deviceId: a.device_id,
          deviceIdMasked: maskDeviceId(a.device_id),
          deviceLabel: a.device_label || 'Browser device',
          extensionVersion: a.extension_version || null,
          activatedAt: a.activated_at,
          lastSeenAt: a.last_seen_at,
        })),
        message: removed
          ? 'Device seat released! You can now activate this key on a new browser.'
          : 'Device was already removed.',
      });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}
