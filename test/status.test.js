import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import express from 'express';
import { loadConfig } from '../src/config.js';
import { createStatusRouter } from '../src/routes/status.js';

describe('public system status page (/status)', () => {
  it('aggregates live health without exposing any secrets', async () => {
    const config = loadConfig({
      DATABASE_PATH: ':memory:',
      PAYMENT_SERVER_URL: 'https://pay.test',
      RECEIPTS_SERVER_URL: 'https://rcp.test',
      ZAPUPI_API_KEY: 'secret-zap-key',
    });
    const emailService = { isConfigured: () => true };
    const mockFetch = async (url) => {
      if (url.startsWith('https://pay.test')) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            networks: [
              { network: 'APTOS', healthy: true },
              { network: 'BEP20', healthy: true },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ status: 'ok' }), { status: 200 });
    };

    const app = express();
    app.use('/status', createStatusRouter({ config, emailService, publicDir: '.', fetchImpl: mockFetch }));
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const base = `http://127.0.0.1:${server.address().port}`;

    try {
      const res = await fetch(`${base}/status/data`);
      assert.equal(res.status, 200);
      const text = await res.text();
      assert.doesNotMatch(text, /secret-zap-key/);
      const body = JSON.parse(text);
      assert.equal(body.overall, 'operational');
      assert.equal(body.services.length, 5);
      const usdt = body.services.find((s) => s.id === 'usdt');
      assert.equal(usdt.networks.length, 2);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
