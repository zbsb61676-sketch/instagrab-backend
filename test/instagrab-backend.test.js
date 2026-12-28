import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/database.js';
import { createRepositories } from '../src/db/repositories.js';
import { verifyLicenseToken } from '../src/utils/crypto.js';

function signWebhook(secret, ts, rawBody) {
  return 'sha256=' + crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`, 'utf8').digest('hex');
}

describe('standalone instagrab-backend service', () => {
  it('verifies HMAC webhook, auto-issues key idempotently, enforces 2-device seats, remote config, and error reports', async () => {
    const config = loadConfig({
      DATABASE_PATH: ':memory:',
      ADMIN_API_KEY: 'ig-admin-secret',
      LICENSE_TOKEN_SECRET: 'ig-token-secret',
      PAYMENT_WEBHOOK_SECRET: 'shared-wh-secret',
      PAYMENT_SERVER_URL: 'http://127.0.0.1:3000',
    });
    const db = await openDatabase(':memory:');
    const repos = createRepositories(db);
    const app = createApp({ config, repos });
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const adminHeaders = { Authorization: 'Bearer ig-admin-secret', 'Content-Type': 'application/json' };

    try {
      const body = JSON.stringify({
        id: 'wh_evt_1',
        event: 'invoice.paid',
        data: {
          invoiceId: 'inv_999',
          network: 'APTOS',
          expectedAmount: '5.3501',
          fiatAmount: '499.00',
          fiatCurrency: 'INR',
          metadata: { buyerEmail: 'buyer@example.com' },
          delivery: { type: 'keys', content: 'IGPRO-WHOK-1111-2222' },
        },
      });
      const ts = String(Math.floor(Date.now() / 1000));

      // Bad signature rejected
      const badWh = await fetch(`${baseUrl}/webhooks/usdt-pay`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Webhook-Id': 'wh_evt_bad',
          'X-Webhook-Event': 'invoice.paid',
          'X-Webhook-Timestamp': ts,
          'X-Webhook-Signature': 'sha256=deadbeef',
        },
        body,
      });
      assert.equal(badWh.status, 401);

      // Valid signed webhook ingests exact delivered key
      const goodWh = await fetch(`${baseUrl}/webhooks/usdt-pay`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Webhook-Id': 'wh_evt_1',
          'X-Webhook-Event': 'invoice.paid',
          'X-Webhook-Timestamp': ts,
          'X-Webhook-Signature': signWebhook('shared-wh-secret', ts, body),
        },
        body,
      });
      assert.equal(goodWh.status, 200);
      const whJson = await goodWh.json();
      assert.equal(whJson.licenseKey, 'IGPRO-WHOK-1111-2222');

      // Duplicate delivery is safely ignored
      const dupWh = await fetch(`${baseUrl}/webhooks/usdt-pay`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Webhook-Id': 'wh_evt_1',
          'X-Webhook-Event': 'invoice.paid',
          'X-Webhook-Timestamp': ts,
          'X-Webhook-Signature': signWebhook('shared-wh-secret', ts, body),
        },
        body,
      }).then((r) => r.json());
      assert.equal(dupWh.duplicate, true);

      // 2-device seat limit & signed token
      const act = (deviceId) =>
        fetch(`${baseUrl}/licenses/verify`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ key: 'IGPRO-WHOK-1111-2222', deviceId }),
        });

      const d1 = await act('dev-11111111').then((r) => r.json());
      assert.equal(d1.valid, true);
      assert.ok(verifyLicenseToken('ig-token-secret', d1.token));
      assert.equal((await act('dev-22222222')).status, 200);
      assert.equal((await act('dev-33333333')).status, 403);

      // Manual license issue via admin API
      const manual = await fetch(`${baseUrl}/api/v1/licenses/issue`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ source: 'promo', maxDevices: 1 }),
      }).then((r) => r.json());
      assert.match(manual.license.license_key, /^IGPRO-/);

      // Remote config & buyUrl points to independent payment server
      const cfg = await fetch(`${baseUrl}/ext/config`).then((r) => r.json());
      assert.equal(cfg.config.buyUrl, 'http://127.0.0.1:3000/buy/instagrab-pro');

      // Anonymous error report sanitized + deduped
      await fetch(`${baseUrl}/ext/report`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ feature: 'story', message: 'Oops @alice https://instagram.com/x', extensionVersion: '1.1.0' }),
      });
      await fetch(`${baseUrl}/ext/report`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ feature: 'story', message: 'Oops @alice https://instagram.com/x', extensionVersion: '1.1.0' }),
      });
      const { reports } = await fetch(`${baseUrl}/api/v1/reports`, { headers: adminHeaders }).then((r) => r.json());
      assert.equal(reports.length, 1);
      assert.equal(reports[0].occurrences, 2);
      assert.doesNotMatch(reports[0].message, /@alice/);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await db.close();
    }
  });
});
