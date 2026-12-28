import { Router } from 'express';
import { generateLicenseKey, verifyWebhookSignature } from '../utils/crypto.js';

export function createWebhooksRouter({ repos, config }) {
  const router = Router();

  /**
   * Receives signed HMAC-SHA256 webhooks from your independent USDT Payment Verifier server.
   * Uses the exact raw UTF-8 body captured by express.json({ verify }).
   */
  router.post('/usdt-pay', (req, res) => {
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

    if (deliveryId && repos.webhooks.get(deliveryId)) {
      return res.json({ ok: true, duplicate: true });
    }

    const data = req.body?.data || {};
    const invoiceId = data.invoiceId || null;
    let licenseKey = null;
    const nowIso = new Date().toISOString();

    if (eventName === 'invoice.paid' || eventName === 'invoice.paid_late') {
      // Idempotency by invoiceId
      const existingByInv = invoiceId ? repos.licenses.getByInvoice(invoiceId) : null;
      if (existingByInv) {
        licenseKey = existingByInv.license_key;
      } else {
        // Use the exact key unlocked on the payment server if provided; otherwise mint a fresh IGPRO key
        const deliveredKey =
          data.delivery?.type === 'keys' && data.delivery?.content
            ? String(data.delivery.content).trim().toUpperCase()
            : null;
        licenseKey = deliveredKey || generateLicenseKey('IGPRO');

        if (!repos.licenses.get(licenseKey)) {
          const fiatText =
            data.fiatAmount && data.fiatCurrency
              ? `${data.fiatAmount} ${data.fiatCurrency}`
              : null;
          repos.licenses.insert({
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
        }
      }
    }

    if (deliveryId) {
      repos.webhooks.insert({
        delivery_id: deliveryId,
        event_type: eventName || 'unknown',
        invoice_id: invoiceId,
        license_key: licenseKey,
        received_at: nowIso,
      });
    }

    return res.json({ ok: true, event: eventName, licenseKey });
  });

  return router;
}
