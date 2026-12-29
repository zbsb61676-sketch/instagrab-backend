import path from 'node:path';
import { Router } from 'express';
import { createRateLimiter } from '../middleware/rateLimit.js';

async function probeService(url, timeoutMs = 5_000, fetchImpl = fetch) {
  if (!url) return { ok: false, configured: false, latencyMs: null, data: null };
  const started = Date.now();
  try {
    const res = await fetchImpl(`${url}/health`, {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const latencyMs = Date.now() - started;
    const data = await res.json().catch(() => null);
    return { ok: res.ok && data?.status === 'ok', configured: true, latencyMs, data };
  } catch {
    return { ok: false, configured: true, latencyMs: Date.now() - started, data: null };
  }
}

export function createStatusRouter({ config, emailService, publicDir, fetchImpl = fetch }) {
  const router = Router();
  const limiter = createRateLimiter({ windowMs: 60_000, maxRequests: 60 });

  router.get('/', (_req, res) => {
    res.sendFile(path.join(publicDir, 'status.html'));
  });

  router.get('/data', limiter, async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    const [paymentProbe, receiptsProbe] = await Promise.all([
      probeService(config.paymentServerUrl, 5_000, fetchImpl),
      probeService(config.receiptsServerUrl, 5_000, fetchImpl),
    ]);

    const networks = Array.isArray(paymentProbe.data?.networks)
      ? paymentProbe.data.networks.map((n) => ({
          network: n.network,
          healthy: Boolean(n.healthy),
        }))
      : [];

    const checks = [
      {
        id: 'backend',
        name: 'InstaGrab Backend & License Portal',
        status: 'operational',
        detail: `Uptime ${Math.floor(process.uptime())}s`,
      },
      {
        id: 'zapupi',
        name: 'UPI Payments (ZapUPI)',
        status: config.zapupiApiKey ? 'operational' : 'degraded',
        detail: config.zapupiApiKey ? 'Server-verified checkout active' : 'Not configured',
      },
      {
        id: 'email',
        name: 'Automatic Email Delivery (Resend)',
        status: emailService?.isConfigured() ? 'operational' : 'degraded',
        detail: emailService?.isConfigured() ? 'Ready to send license emails' : 'Not configured',
      },
      {
        id: 'usdt',
        name: 'USDT Payment Verifier',
        status: paymentProbe.ok ? 'operational' : 'down',
        detail: paymentProbe.latencyMs != null ? `Response ${paymentProbe.latencyMs}ms` : 'Unreachable',
        networks,
      },
      {
        id: 'receipts',
        name: 'Receipts & PDF Server',
        status: !receiptsProbe.configured ? 'degraded' : receiptsProbe.ok ? 'operational' : 'down',
        detail: !receiptsProbe.configured
          ? 'Not configured'
          : receiptsProbe.ok
            ? `Response ${receiptsProbe.latencyMs}ms`
            : 'Unreachable or waking up',
      },
    ];

    const allOperational = checks.every((c) => c.status === 'operational');
    const anyDown = checks.some((c) => c.status === 'down');

    res.json({
      overall: allOperational ? 'operational' : anyDown ? 'partial_outage' : 'degraded',
      checkedAt: new Date().toISOString(),
      services: checks,
    });
  });

  return router;
}
