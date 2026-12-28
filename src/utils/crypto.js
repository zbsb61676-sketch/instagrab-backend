import crypto from 'node:crypto';

const KEY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function generateLicenseKey(prefix = 'IGPRO') {
  const seg = () =>
    Array.from(crypto.randomBytes(4), (b) => KEY_ALPHABET[b % KEY_ALPHABET.length]).join('');
  return `${prefix}-${seg()}-${seg()}-${seg()}`;
}

export function signWebhookPayload(secret, timestamp, rawBody) {
  return (
    'sha256=' +
    crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`, 'utf8').digest('hex')
  );
}

export function verifyWebhookSignature(secret, timestamp, rawBody, signatureHeader, maxAgeSeconds = 300) {
  if (!secret || !timestamp || !signatureHeader) return false;
  const tsNum = Number(timestamp);
  if (!Number.isFinite(tsNum)) return false;
  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - tsNum) > maxAgeSeconds) return false;

  const expected = signWebhookPayload(secret, timestamp, rawBody);
  return safeEqual(expected, signatureHeader);
}

function deriveTokenKey(secret) {
  return crypto
    .createHmac('sha256', secret || 'dev-ephemeral-instagrab-token-secret')
    .update('instagrab-license-token-v1', 'utf8')
    .digest();
}

export function hashLicenseKey(licenseKey) {
  return crypto
    .createHash('sha256')
    .update(String(licenseKey || '').trim().toUpperCase(), 'utf8')
    .digest('hex')
    .slice(0, 24);
}

export function signLicenseToken(secret, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', deriveTokenKey(secret))
    .update(body, 'utf8')
    .digest('base64url');
  return `${body}.${sig}`;
}

export function verifyLicenseToken(secret, token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;

  const expected = crypto
    .createHmac('sha256', deriveTokenKey(secret))
    .update(body, 'utf8')
    .digest('base64url');
  if (!safeEqual(expected, sig)) return null;

  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload?.exp || Math.floor(Date.now() / 1000) > Number(payload.exp)) return null;
    return payload;
  } catch {
    return null;
  }
}
