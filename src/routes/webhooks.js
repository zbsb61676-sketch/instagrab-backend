import { Router } from 'express';
import { generateLicenseKey, signWebhookPayload, verifyWebhookSignature } from '../utils/crypto.js';

export function createWebhooksRouter({ repos, config, emailService }) {
  const router = Router();

  function forwardToReceipts({ deliveryId, eventName, rawBody }) {
    if (!config.receiptsServerUrl || !config.paymentWebhookSecret || !rawBody) return;
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = signWebhookPayload(config.paymentWebhookSecret, ts, rawBody);
    fetch(`${config.receiptsServerUrl}/webhooks/usdt-pay`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Webhook-Id': deliveryId || '',
        'X-Webhook-Event': eventName || '',
        'X-Webhook-Timestamp': ts,
        'X-Webhook-Signature': sig,
      },
      body: rawBody,
      signal: AbortSignal.timeout(8_000),
    }).catch((err) => {
      console.warn('[webhook-forward] receipts-data-server failed:', err?.message || err);
    });
  }

  /**
   * Receives signed HMAC-SHA256 webhooks from your independent USDT Payment Verifier server.
   * Uses the exact raw UTF-8 body captured by express.json({ verify }).
   */
  router.post('/usdt-pay', async (req, res, next) => {
    try {
      if (!config.paymentWebhookSecret) {
        return res.status(503).json({
          error: 'WEBHOOK_NOT_CONFIGURED',
          message: 'PAYMENT_WEBHOOK_SECRET is not set on instagrab-backend.',
        });
      }

      const deliveryId = (req.get('x-webhook-id') || '').trim();
      const eventName = (req.get('x-webhook-event') || '').trim();
      const timestamp = (req.get('x-webhook-timestamp') || '').trim();
      const signature = (req.get('x-webhook-signature') || '').trim();
      const rawBody = req.rawBody || '';

      if (!verifyWebhookSignature(config.paymentWebhookSecret, timestamp, rawBody, signature)) {
        return res.status(401).json({
          error: 'INVALID_SIGNATURE',
          message: 'Webhook HMAC signature verification failed.',
        });
      }

      if (deliveryId && (await repos.webhooks.get(deliveryId))) {
        return res.json({ ok: true, duplicate: true });
      }

      const data = req.body?.data || {};
      const invoiceId = data.invoiceId || null;
      let licenseKey = null;
      const nowIso = new Date().toISOString();

      if (eventName === 'invoice.paid' || eventName === 'invoice.paid_late') {
        const existingByInv = invoiceId ? await repos.licenses.getByInvoice(invoiceId) : null;
        if (existingByInv) {
          licenseKey = existingByInv.license_key;
        } else {
          const deliveredKey =
            data.delivery?.type === 'keys' && data.delivery?.content
              ? String(data.delivery.content).trim().toUpperCase()
              : null;
          licenseKey = deliveredKey || generateLicenseKey('IGPRO');

          if (!(await repos.licenses.get(licenseKey))) {
            const fiatText =
              data.fiatAmount && data.fiatCurrency
                ? `${data.fiatAmount} ${data.fiatCurrency}`
                : null;
            await repos.licenses.insert({
              license_key: licenseKey,
              invoice_id: invoiceId,
              source: 'usdt',
              plan: 'lifetime',
              buyer_email: data.metadata?.buyerEmail || null,
              payment_network: data.network || null,
              payment_amount: data.expectedAmount ? `${data.expectedAmount} USDT` : null,
              payment_fiat: fiatText,
              max_devices: config.defaultMaxDevices,
              created_at: nowIso,
              updated_at: nowIso,
            });
            if (emailService && data.metadata?.buyerEmail) {
              emailService
                .sendLicenseEmail({
                  to: data.metadata.buyerEmail,
                  licenseKey,
                  invoiceId,
                  paymentNetwork: data.network || 'USDT',
                  paymentAmount: data.expectedAmount ? `${data.expectedAmount} USDT` : null,
                  paymentFiat: fiatText,
                })
                .catch(() => {});
            }
          }
        }
      }

      if (deliveryId) {
        await repos.webhooks.insert({
          delivery_id: deliveryId,
          event_type: eventName || 'unknown',
          invoice_id: invoiceId,
          license_key: licenseKey,
          received_at: nowIso,
        });
      }

      forwardToReceipts({ deliveryId, eventName, rawBody });

      return res.json({ ok: true, event: eventName, licenseKey });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}
