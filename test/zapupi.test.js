import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import express from 'express';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/database.js';
import { createRepositories } from '../src/db/repositories.js';
import { createZapUpiRouter, createZapUpiWebhookHandler } from '../src/routes/zapupi.js';

describe('server-verified ZapUPI flow', () => {
  it('ignores API envelope status=success, requires real data.status=Success + UTR, and stays idempotent', async () => {
    const config = loadConfig({
      DATABASE_PATH: ':memory:',
      ADMIN_API_KEY: 'ig-admin',
      LICENSE_TOKEN_SECRET: 'ig-token',
      ZAPUPI_API_KEY: 'zap-test-key',
      ZAPUPI_PRICE_INR: '499',
      PUBLIC_BASE_URL: 'https://instagrab.whatsaapapiservice.in',
    });
    const db = await openDatabase(':memory:');
    const repos = createRepositories(db);

    let mockResponse = { status: 'success', data: { status: 'Pending', pay_amount: '499.00', utr: null } };
    const mockFetch = async (url, init) => {
      if (url.endsWith('/api/create-order')) {
        const body = JSON.parse(init.body);
        assert.equal(body.zap_key, 'zap-test-key');
        assert.equal(body.amount, 499);
        assert.match(body.redirect_url, /\/zapupi\/callback\?order_id=IGUPI[A-F0-9]{12}$/);
        return new Response(
          JSON.stringify({ status: 'success', txn_id: 'ZAP123', payment_url: 'https://pay.zapupi.com/pay/dyn123' }),
          { status: 200 }
        );
      }
      if (url.endsWith('/api/order-status')) {
        return new Response(JSON.stringify(mockResponse), { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    const app = express();
    app.use(express.json());
    app.post('/webhooks/zapupi', createZapUpiWebhookHandler({ repos, config, fetchImpl: mockFetch }));
    app.use('/zapupi', createZapUpiRouter({ repos, config, publicDir: '.', fetchImpl: mockFetch }));
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const base = `http://127.0.0.1:${server.address().port}`;

    try {
      // 1. Create order
      const createRes = await fetch(`${base}/zapupi/create-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'upi-buyer@example.com' }),
      });
      assert.equal(createRes.status, 201);
      const { orderId, paymentUrl } = await createRes.json();
      assert.equal(paymentUrl, 'https://pay.zapupi.com/pay/dyn123');

      // 2. Outer envelope status="success" with data.status="Pending" MUST stay pending (NO key!)
      const pendSt = await fetch(`${base}/zapupi/status/${orderId}`).then((r) => r.json());
      assert.equal(pendSt.status, 'pending');
      assert.equal(pendSt.licenseKey, null);
      assert.equal((await repos.licenses.list()).length, 0);

      // 3. Outer envelope status="success" with data.status="Success" but NO UTR MUST stay pending!
      mockResponse = { status: 'success', data: { status: 'Success', pay_amount: '499.00', utr: '' } };
      const noUtrSt = await fetch(`${base}/zapupi/status/${orderId}`).then((r) => r.json());
      assert.equal(noUtrSt.status, 'pending');
      assert.equal(noUtrSt.licenseKey, null);
      assert.equal((await repos.licenses.list()).length, 0);

      // 4. Spoofed "Success" webhook while ZapUPI data.status says "Failed" -> marks failed, NO key!
      mockResponse = { status: 'success', data: { status: 'Failed', txn_id: 'ZAP123', utr: '' } };
      const spoofWh = await fetch(`${base}/webhooks/zapupi`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order_id: orderId, status: 'Success', utr: '999999999999' }),
      }).then((r) => r.json());
      assert.equal(spoofWh.ok, true);
      assert.equal(spoofWh.status, 'failed');
      assert.equal((await repos.licenses.list()).length, 0);

      // 5. Real Success WITH valid UTR -> marks paid & mints 1 real key idempotently
      const { orderId: orderId2 } = await fetch(`${base}/zapupi/create-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      }).then((r) => r.json());

      mockResponse = {
        status: 'success',
        data: { status: 'Success', txn_id: 'ZAP456', pay_amount: '499.00', utr: '403521678912' },
      };
      const okWh = await fetch(`${base}/webhooks/zapupi`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order_id: orderId2, status: 'Success' }),
      }).then((r) => r.json());
      assert.equal(okWh.status, 'paid');

      const stPaid = await fetch(`${base}/zapupi/status/${orderId2}`).then((r) => r.json());
      assert.equal(stPaid.status, 'paid');
      assert.equal(stPaid.utr, '403521678912');
      assert.match(stPaid.licenseKey, /^IGPRO-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);

      // Duplicate webhook does not mint a second license
      await fetch(`${base}/webhooks/zapupi`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order_id: orderId2, status: 'Success' }),
      });
      assert.equal((await repos.licenses.list()).length, 1);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await db.close();
    }
  });
});
