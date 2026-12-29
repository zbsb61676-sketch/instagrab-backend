import dotenv from 'dotenv';
import path from 'node:path';

dotenv.config();

function parsePositiveInt(raw, fallback, name) {
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`Invalid positive integer for ${name}: "${raw}"`);
  }
  return n;
}

export function loadConfig(overrides = {}) {
  const env = { ...process.env, ...overrides };
  return {
    port: parsePositiveInt(env.PORT, 4000, 'PORT'),
    host: (env.HOST || '127.0.0.1').trim(),
    publicBaseUrl: (env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '') || null,
    nodeEnv: (env.NODE_ENV || 'development').trim(),
    adminApiKey: (env.ADMIN_API_KEY || '').trim(),
    licenseTokenSecret: (env.LICENSE_TOKEN_SECRET || '').trim(),
    databaseUrl: (env.DATABASE_URL || '').trim(),
    databaseSchema: (env.DATABASE_SCHEMA || 'instagrab').trim(),
    databasePath: path.resolve(env.DATABASE_PATH || './data/instagrab.db'),
    paymentServerUrl: (env.PAYMENT_SERVER_URL || 'http://127.0.0.1:3000').trim().replace(/\/+$/, ''),
    paymentBuySlug: (env.PAYMENT_BUY_SLUG || 'instagrab-pro').trim(),
    paymentApiKey: (env.PAYMENT_API_KEY || '').trim(),
    paymentWebhookSecret: (env.PAYMENT_WEBHOOK_SECRET || '').trim(),
    receiptsServerUrl: (env.RECEIPTS_SERVER_URL || '').trim().replace(/\/+$/, ''),
    zapupiApiKey: (env.ZAPUPI_API_KEY || '').trim(),
    zapupiBaseUrl: (env.ZAPUPI_BASE_URL || 'https://pay.zapupi.com').trim().replace(/\/+$/, ''),
    zapupiPriceInr: parsePositiveInt(env.ZAPUPI_PRICE_INR, 499, 'ZAPUPI_PRICE_INR'),
    resendApiKey: (env.RESEND_API_KEY || '').trim(),
    emailFrom: (env.EMAIL_FROM || '').trim(),
    emailReplyTo: (env.EMAIL_REPLY_TO || '').trim(),
    defaultMaxDevices: parsePositiveInt(env.DEFAULT_MAX_DEVICES, 2, 'DEFAULT_MAX_DEVICES'),
    rateLimitWindowMs: parsePositiveInt(env.RATE_LIMIT_WINDOW_MS, 60_000, 'RATE_LIMIT_WINDOW_MS'),
    rateLimitMaxRequests: parsePositiveInt(env.RATE_LIMIT_MAX_REQUESTS, 120, 'RATE_LIMIT_MAX_REQUESTS'),
  };
}
