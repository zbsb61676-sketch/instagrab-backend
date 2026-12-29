import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/database.js';
import { createRepositories } from '../src/db/repositories.js';

describe('buyer self-serve license portal (/portal)', () => {
  it('requires both invoiceId and matching buyer email, blocks wrong email, and releases device seats cleanly', async () => {
    const config = loadConfig({
      DATABASE_PATH: ':memory:',
      ADMIN_API_KEY: 'ig-admin',
      LICENSE_TOKEN_SECRET: 'ig-token',
    });
    const db = await openDatabase(':memory:');
    const repos = createRepositories(db);
    const nowIso = new Date().toISOString();

    await repos.licenses.insert({
      license_key: 'IGPRO-PORT-1111-2222',
      invoice_id: 'inv_portal_001',
      source: 'usdt',
      plan: 'lifetime',
      buyer_email: 'buyer@example.com',
      payment_network: 'APTOS',
      payment_amount: '5.3401 USDT',
      payment_fiat: '499.00 INR',
      max_devices: 2,
      created_at: nowIso,
      updated_at: nowIso,
    });
    await repos.licenses.insertActivation('IGPRO-PORT-1111-2222', 'dev-abc123456789', 'Edge Laptop', '1.3.0', nowIso);

    const app = createApp({ config, repos });
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const base = `http://127.0.0.1:${server.address().port}`;

    try {
      // 1. HTML serves cleanly
      const htmlRes = await fetch(`${base}/portal`);
      assert.equal(htmlRes.status, 200);
      assert.match(await htmlRes.text(), /Manage your license/);

      // 2. Wrong email rejected (404, no leak)
      const badEmail = await fetch(`${base}/portal/lookup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'order', invoiceId: 'inv_portal_001', email: 'wrong@example.com' }),
      });
      assert.equal(badEmail.status, 404);

      // 3. Matching invoiceId + email returns license & devices
      const okOrder = await fetch(`${base}/portal/lookup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'order', invoiceId: 'inv_portal_001', email: 'BUYER@example.com' }),
      }).then((r) => r.json());
      assert.equal(okOrder.license.licenseKey, 'IGPRO-PORT-1111-2222');
      assert.equal(okOrder.license.activeDevices, 1);
      assert.equal(okOrder.license.devices[0].deviceLabel, 'Edge Laptop');

      // 4. Release device seat frees it up immediately
      const rel = await fetch(`${base}/portal/release-device`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'order',
          invoiceId: 'inv_portal_001',
          email: 'buyer@example.com',
          deviceId: 'dev-abc123456789',
        }),
      }).then((r) => r.json());
      assert.equal(rel.released, true);
      assert.equal(rel.activeDevices, 0);

      // 5. Lookup by license key directly also works
      const byKey = await fetch(`${base}/portal/lookup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'key', licenseKey: 'igpro-port-1111-2222' }),
      }).then((r) => r.json());
      assert.equal(byKey.license.licenseKey, 'IGPRO-PORT-1111-2222');
      assert.equal(byKey.license.activeDevices, 0);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await db.close();
    }
  });
});
