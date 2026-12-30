import { Router } from 'express';
import { z } from 'zod';
import { createRateLimiter } from '../middleware/rateLimit.js';
import { hashLicenseKey, signLicenseToken } from '../utils/crypto.js';

const TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;

const verifySchema = z.object({
  key: z.string().trim().min(4).max(128),
  deviceId: z.string().trim().min(8).max(128).optional(),
  deviceLabel: z.string().trim().max(80).optional(),
  extensionVersion: z.string().trim().max(24).optional(),
});

const deactivateSchema = z.object({
  key: z.string().trim().min(4).max(128),
  deviceId: z.string().trim().min(8).max(128),
});

function maskKey(key) {
  if (!key || key.length <= 8) return '****';
  return `${key.slice(0, 5)}-****-****-${key.slice(-4)}`;
}

export function createLicensesRouter({ repos, config }) {
  const router = Router();
  const limiter = createRateLimiter({ windowMs: 60_000, maxRequests: 25 });

  router.get('/check', limiter, async (req, res, next) => {
    try {
      const raw = typeof req.query?.key === 'string' ? req.query.key.trim().toUpperCase() : '';
      res.set('Cache-Control', 'no-store');
      if (raw.length < 4 || raw.length > 128) {
        return res.status(400).json({
          valid: false,
          message: 'Enter a valid IGPRO license key.',
        });
      }
      const record = await repos.licenses.get(raw);
      if (!record) {
        return res.status(404).json({
          valid: false,
          revoked: false,
          message: 'License key not found.',
        });
      }
      const deviceCount = await repos.licenses.countActivations(raw);
      const maxDevices = Number(record.max_devices ?? 2);
      if (record.revoked) {
        return res.json({
          valid: false,
          revoked: true,
          deviceCount,
          maxDevices,
          message: 'This license key has been revoked.',
        });
      }
      return res.json({
        valid: true,
        revoked: false,
        plan: record.plan || 'lifetime',
        deviceCount,
        maxDevices,
        message: `Active ${record.plan || 'lifetime'} license (${deviceCount}/${maxDevices} devices used).`,
      });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/verify', limiter, async (req, res, next) => {
    try {
      const parsed = verifySchema.parse(req.body);
      const normKey = parsed.key.trim().toUpperCase();
      const record = await repos.licenses.get(normKey);

      res.set('Cache-Control', 'no-store');
      if (!record) {
        return res.status(401).json({
          valid: false,
          code: 'INVALID_KEY',
          message: 'Invalid or unpaid license key.',
        });
      }

      if (record.revoked) {
        return res.status(403).json({
          valid: false,
          code: 'LICENSE_REVOKED',
          message: record.revoked_reason
            ? `This license key was revoked: ${record.revoked_reason}`
            : 'This license key has been revoked. Please contact support.',
        });
      }

      const nowIso = new Date().toISOString();
      let deviceCount = await repos.licenses.countActivations(normKey);

      if (parsed.deviceId) {
        const existing = await repos.licenses.getActivation(normKey, parsed.deviceId);
        if (existing) {
          await repos.licenses.touchActivation(
            normKey,
            parsed.deviceId,
            parsed.deviceLabel || null,
            parsed.extensionVersion || null,
            nowIso
          );
        } else {
          if (deviceCount >= Number(record.max_devices)) {
            return res.status(403).json({
              valid: false,
              code: 'DEVICE_LIMIT_REACHED',
              deviceCount,
              maxDevices: Number(record.max_devices),
              message: `Device limit reached (${deviceCount}/${record.max_devices}). Deactivate another device first.`,
            });
          }
          await repos.licenses.insertActivation(
            normKey,
            parsed.deviceId,
            parsed.deviceLabel || null,
            parsed.extensionVersion || null,
            nowIso
          );
          deviceCount += 1;
        }
      }

      const nowSec = Math.floor(Date.now() / 1000);
      const expSec = nowSec + TOKEN_TTL_SECONDS;
      const token = signLicenseToken(config.licenseTokenSecret || config.adminApiKey, {
        licenseHash: hashLicenseKey(normKey),
        keyMasked: maskKey(normKey),
        deviceId: parsed.deviceId || null,
        plan: record.plan || 'lifetime',
        deviceCount,
        maxDevices: Number(record.max_devices),
        iat: nowSec,
        exp: expSec,
      });

      return res.json({
        valid: true,
        plan: record.plan || 'lifetime',
        invoiceId: record.invoice_id || null,
        source: record.source,
        deviceCount,
        maxDevices: Number(record.max_devices),
        token,
        expiresAt: new Date(expSec * 1000).toISOString(),
        message: 'License key verified! InstaGrab PRO unlocked.',
      });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/deactivate', limiter, async (req, res, next) => {
    try {
      const parsed = deactivateSchema.parse(req.body);
      const normKey = parsed.key.trim().toUpperCase();
      const removed = await repos.licenses.deleteActivation(normKey, parsed.deviceId);
      const deviceCount = await repos.licenses.countActivations(normKey);

      res.set('Cache-Control', 'no-store');
      return res.json({
        deactivated: removed,
        deviceCount,
        message: removed
          ? 'Device seat released. You can activate this key on another device.'
          : 'Device was not registered on this key.',
      });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}
