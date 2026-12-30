import crypto from 'node:crypto';
import path from 'node:path';
import { Router } from 'express';
import { z } from 'zod';
import { createRateLimiter } from '../middleware/rateLimit.js';
import { generateLicenseKey, signWebhookPayload } from '../utils/crypto.js';

const createOrderSchema = z.object({
  email: z.string().trim().email('Enter a valid email address.').max(200).optional().or(z.literal('')),
  mobile: z.string().trim().regex(/^\d{10}$/, 'Enter a valid 10-digit mobile number.').optional().or(z.literal('')),
  refCode: z.string().trim().regex(/^IG[A-Z0-9]{4,12}$/i).optional().or(z.literal('')),
});

function sanitizeOrderId(raw) {
  return String(raw || '').trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
}

function extractZapPayloadData(payload) {
  if (payload?.data && typeof payload.data === 'object') return payload.data;
  if (payload?.result && typeof payload.result === 'object') return payload.result;
  return payload || {};
}

function normalizeZapStatus(payload) {
  // NEVER trust top-level payload.status — ZapUPI sets {"status":"success","data":{"status":"Pending"}}
  // to mean the API HTTP call succeeded, NOT that the payment succeeded!
  const raw =
    payload?.payment_status ??
    payload?.txn_status ??
    payload?.data?.payment_status ??
    payload?.data?.txn_status ??
    payload?.data?.status ??
    payload?.result?.payment_status ??
    payload?.result?.status ??
    '';
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'success' || s === 'paid' || s === 'completed') return 'success';
  if (s === 'failed' || s === 'failure' || s === 'cancelled' || s === 'canceled' || s === 'expired' || s === 'timeout') {
    return 'failed';
  }
  return 'pending';
}

async function forwardZapUpiReceipt({ config, order, licenseKey }) {
  if (!config.receiptsServerUrl || !config.paymentWebhookSecret) return null;
  const nowIso = new Date().toISOString();
  const deliveryId = `wh_zapupi_${order.order_id}`;
  const rawBody = JSON.stringify({
    id: deliveryId,
    event: 'invoice.paid',
    createdAt: nowIso,
    data: {
      invoiceId: order.order_id,
      externalOrderId: order.txn_id || order.order_id,
      network: 'UPI',
      expectedAmount: null,
      baseAmount: null,
      fiatCurrency: 'INR',
      fiatAmount: String(order.amount),
      exchangeRate: null,
      status: 'paid',
      txHash: order.utr || order.txn_id || null,
      paidAt: order.paid_at || nowIso,
      metadata: {
        paymentLinkSlug: 'instagrab-pro',
        productTitle: 'InstaGrab PRO (Lifetime)',
        buyerEmail: order.buyer_email || null,
      },
      delivery: {
        type: 'keys',
        unlocked: true,
        content: licenseKey,
      },
    },
  });
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = signWebhookPayload(config.paymentWebhookSecret, ts, rawBody);
  try {
    const res = await fetch(`${config.receiptsServerUrl}/webhooks/usdt-pay`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Webhook-Id': deliveryId,
        'X-Webhook-Event': 'invoice.paid',
        'X-Webhook-Timestamp': ts,
        'X-Webhook-Signature': sig,
      },
      body: rawBody,
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return null;
    const body = await res.json().catch(() => null);
    return body?.receiptUrl || null;
  } catch (err) {
    console.warn('[zapupi-receipt-forward] failed:', err?.message || err);
    return null;
  }
}

async function forwardRewardsCommission({ order, fetchImpl = fetch }) {
  const refCode = order?.ref_code ? String(order.ref_code).trim().toUpperCase() : '';
  const rewardsUrl = (process.env.REWARDS_SERVER_URL || 'https://instagrab-rewards-server.onrender.com').replace(/\/+$/, '');
  const secret = (process.env.SALE_WEBHOOK_SECRET || '').trim();
  if (!refCode || !secret) return false;
  const rawBody = JSON.stringify({
    orderId: order.order_id,
    refCode,
    buyerEmail: order.buyer_email || '',
    saleAmountInr: Number(order.amount || 0),
  });
  const sig = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  try {
    const res = await fetchImpl(`${rewardsUrl}/webhooks/sale`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Signature': sig,
      },
      body: rawBody,
      signal: AbortSignal.timeout(5_000),
    });
    return res.ok;
  } catch (err) {
    console.warn('[zapupi-rewards-forward] failed:', err?.message || err);
    return false;
  }
}

async function checkZapUpiOrderStatus({ config, orderId, fetchImpl = fetch }) {
  const res = await fetchImpl(`${config.zapupiBaseUrl}/api/order-status`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Api-Key': config.zapupiApiKey,
    },
    body: JSON.stringify({
      zap_key: config.zapupiApiKey,
      order_id: orderId,
    }),
    signal: AbortSignal.timeout(8_000),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, data };
}

export async function confirmAndFulfillZapUpiOrder({ repos, config, orderId, emailService, fetchImpl = fetch }) {
  const order = await repos.zapupiOrders.get(orderId);
  if (!order) return { found: false, status: 'not_found' };
  if (order.status === 'paid' && order.license_key) {
    return { found: true, status: 'paid', order, licenseKey: order.license_key };
  }
  if (!config.zapupiApiKey) {
    return { found: true, status: order.status, order, licenseKey: null };
  }

  let check;
  try {
    check = await checkZapUpiOrderStatus({ config, orderId, fetchImpl });
  } catch (err) {
    console.warn('[zapupi] status check error:', err?.message || err);
    return { found: true, status: order.status, order, licenseKey: null };
  }

  const d = extractZapPayloadData(check.data);
  const normalized = normalizeZapStatus(check.data);
  const nowIso = new Date().toISOString();
  const txnId = d?.txn_id || check.data?.txn_id || null;
  const utrRaw = d?.utr ?? check.data?.utr ?? '';
  const utr = String(utrRaw || '').trim();

  if (normalized === 'failed') {
    await repos.zapupiOrders.markFailed(orderId, {
      txnId,
      nowIso,
    });
    const updated = await repos.zapupiOrders.get(orderId);
    return { found: true, status: 'failed', order: updated, licenseKey: null };
  }

  if (normalized !== 'success') {
    return { found: true, status: order.status, order, licenseKey: null };
  }

  // Require a real non-empty bank UTR / RRN before ever issuing a license key
  if (!utr || utr.length < 6) {
    console.warn(`[zapupi] order ${orderId} reported Success without a valid UTR — keeping pending`);
    return { found: true, status: 'pending', order, licenseKey: null };
  }

  // Strictly verify paid amount matches or exceeds our order amount when reported
  const reportedAmount = Number(d?.pay_amount ?? d?.amount ?? check.data?.pay_amount ?? check.data?.amount ?? order.amount);
  const expectedAmount = Number(order.amount);
  if (Number.isFinite(reportedAmount) && Number.isFinite(expectedAmount) && reportedAmount + 0.01 < expectedAmount) {
    console.warn(`[zapupi] underpaid order ${orderId}: expected ${expectedAmount}, got ${reportedAmount}`);
    return { found: true, status: 'pending', order, licenseKey: null };
  }

  // Idempotent license issuance
  let existingLic = await repos.licenses.getByInvoice(orderId);
  let licenseKey = existingLic?.license_key || order.license_key || generateLicenseKey('IGPRO');

  if (!existingLic && !(await repos.licenses.get(licenseKey))) {
    await repos.licenses.insert({
      license_key: licenseKey,
      invoice_id: orderId,
      source: 'zapupi',
      plan: 'lifetime',
      buyer_email: order.buyer_email || null,
      payment_network: 'UPI',
      payment_amount: `${order.amount} INR`,
      payment_fiat: `${order.amount} INR`,
      max_devices: config.defaultMaxDevices,
      created_at: nowIso,
      updated_at: nowIso,
    });
  }

  await repos.zapupiOrders.markPaid(orderId, {
    txnId,
    utr,
    licenseKey,
    nowIso,
  });

  const deliveryId = `wh_zapupi_${orderId}`;
  if (!(await repos.webhooks.get(deliveryId))) {
    await repos.webhooks.insert({
      delivery_id: deliveryId,
      event_type: 'zapupi.payment.success',
      invoice_id: orderId,
      license_key: licenseKey,
      received_at: nowIso,
    });
  }

  const paidOrder = await repos.zapupiOrders.get(orderId);
  const receiptUrl = await forwardZapUpiReceipt({ config, order: paidOrder, licenseKey });
  if (paidOrder?.ref_code && !existingLic) {
    forwardRewardsCommission({ order: paidOrder, fetchImpl }).catch(() => {});
  }
  if (emailService && paidOrder?.buyer_email && !existingLic) {
    emailService
      .sendLicenseEmail({
        to: paidOrder.buyer_email,
        licenseKey,
        invoiceId: orderId,
        paymentNetwork: 'UPI',
        paymentAmount: `${paidOrder.amount} INR`,
        paymentFiat: `${paidOrder.amount} INR`,
        receiptUrl,
      })
      .catch(() => {});
  }

  return { found: true, status: 'paid', order: paidOrder, licenseKey, receiptUrl };
}

export function createZapUpiRouter({ repos, config, publicDir, emailService, fetchImpl = fetch }) {
  const router = Router();
  const orderLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 15 });
  const statusLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 60 });

  router.get('/pay', (_req, res) => {
    res.sendFile(path.join(publicDir, 'zapupi-pay.html'));
  });

  router.get('/callback', (_req, res) => {
    res.sendFile(path.join(publicDir, 'zapupi-callback.html'));
  });

  router.get('/info', (_req, res) => {
    res.json({
      enabled: Boolean(config.zapupiApiKey),
      priceInr: config.zapupiPriceInr,
      productTitle: 'InstaGrab PRO (Lifetime)',
    });
  });

  router.post('/create-order', orderLimiter, async (req, res, next) => {
    try {
      if (!config.zapupiApiKey) {
        return res.status(503).json({
          error: 'ZAPUPI_NOT_CONFIGURED',
          message: 'ZAPUPI_API_KEY is not configured on the server.',
        });
      }

      const parsed = createOrderSchema.parse(req.body || {});
      const orderId = `IGUPI${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
      const amount = Number(config.zapupiPriceInr).toFixed(2);
      const base = config.publicBaseUrl || `${req.protocol}://${req.get('host')}`;
      const redirectUrl = `${base}/zapupi/callback?order_id=${encodeURIComponent(orderId)}`;
      const nowIso = new Date().toISOString();

      const body = {
        zap_key: config.zapupiApiKey,
        order_id: orderId,
        amount: Number(amount),
        redirect_url: redirectUrl,
      };
      if (parsed.mobile) body.customer_mobile = parsed.mobile;

      const apiRes = await fetchImpl(`${config.zapupiBaseUrl}/api/create-order`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Api-Key': config.zapupiApiKey,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
      const data = await apiRes.json().catch(() => ({}));
      const paymentUrl = data?.payment_url || data?.result?.payment_url || data?.data?.payment_url || null;

      if (!apiRes.ok || !paymentUrl) {
        console.error('[zapupi] create-order failed:', apiRes.status, data);
        return res.status(502).json({
          error: 'GATEWAY_ERROR',
          message: data?.message || 'Could not start UPI payment. Please try again.',
        });
      }

      await repos.zapupiOrders.insert({
        order_id: orderId,
        txn_id: data?.txn_id || data?.data?.txn_id || null,
        amount,
        status: 'pending',
        utr: null,
        buyer_email: parsed.email || null,
        license_key: null,
        payment_url: paymentUrl,
        created_at: nowIso,
        updated_at: nowIso,
        paid_at: null,
        ref_code: parsed.refCode ? parsed.refCode.toUpperCase() : null,
      });

      return res.status(201).json({ orderId, amount, paymentUrl });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/status/:orderId', statusLimiter, async (req, res, next) => {
    try {
      const orderId = sanitizeOrderId(req.params.orderId);
      if (!orderId) {
        return res.status(400).json({ error: 'INVALID_ORDER_ID', message: 'Invalid order ID.' });
      }
      const result = await confirmAndFulfillZapUpiOrder({ repos, config, orderId, emailService, fetchImpl });
      if (!result.found) {
        return res.status(404).json({ error: 'NOT_FOUND', message: 'Order not found.' });
      }
      res.set('Cache-Control', 'no-store');
      return res.json({
        orderId,
        status: result.status,
        amount: result.order?.amount || null,
        utr: result.status === 'paid' ? (result.order?.utr || null) : null,
        licenseKey: result.status === 'paid' ? result.licenseKey : null,
        receiptUrl: result.status === 'paid' ? (result.receiptUrl || null) : null,
      });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

export function createZapUpiWebhookHandler({ repos, config, emailService, fetchImpl = fetch }) {
  return async (req, res) => {
    try {
      const orderId = sanitizeOrderId(req.body?.order_id || req.query?.order_id);
      if (!orderId) {
        return res.status(200).json({ ok: true, ignored: true });
      }

      // Always respond HTTP 200 within ZapUPI's 10s limit; double-verify against ZapUPI order-status API
      const result = await confirmAndFulfillZapUpiOrder({ repos, config, orderId, emailService, fetchImpl });
      return res.status(200).json({
        ok: true,
        orderId,
        status: result.status,
      });
    } catch (err) {
      console.error('[zapupi-webhook] error:', err?.message || err);
      return res.status(200).json({ ok: true, error: 'handled' });
    }
  };
}
