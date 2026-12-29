import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadConfig } from '../src/config.js';
import { buildLicenseEmail, createEmailService } from '../src/services/emailService.js';

describe('automatic email delivery service (Resend)', () => {
  it('escapes HTML safely in license email templates and skips cleanly when unconfigured', async () => {
    const built = buildLicenseEmail({
      licenseKey: 'IGPRO-ABCD-1234-5678',
      invoiceId: '<script>alert(1)</script>',
      paymentNetwork: 'APTOS',
      paymentAmount: '5.3401 USDT',
      paymentFiat: '499.00 INR',
      portalUrl: 'https://instagrab-backend.onrender.com/portal',
    });
    assert.doesNotMatch(built.html, /<script>/);
    assert.match(built.html, /&lt;script&gt;/);
    assert.match(built.text, /IGPRO-ABCD-1234-5678/);

    const uncfg = createEmailService({
      config: loadConfig({ RESEND_API_KEY: '', EMAIL_FROM: '' }),
    });
    assert.equal(uncfg.isConfigured(), false);
    const res = await uncfg.sendLicenseEmail({ to: 'buyer@example.com', licenseKey: 'IGPRO-ABCD-1234-5678' });
    assert.equal(res.sent, false);
    assert.equal(res.skipped, true);
  });

  it('sends properly formatted Resend API payload when configured', async () => {
    let captured = null;
    const mockFetch = async (url, init) => {
      captured = { url, headers: init.headers, body: JSON.parse(init.body) };
      return new Response(JSON.stringify({ id: 'email_123' }), { status: 200 });
    };

    const svc = createEmailService({
      config: loadConfig({
        RESEND_API_KEY: 're_test_key',
        EMAIL_FROM: 'InstaGrab <onboarding@resend.dev>',
        PUBLIC_BASE_URL: 'https://instagrab-backend.onrender.com',
      }),
      fetchImpl: mockFetch,
    });
    assert.equal(svc.isConfigured(), true);
    const res = await svc.sendLicenseEmail({
      to: 'buyer@example.com',
      licenseKey: 'IGPRO-9999-AAAA-BBBB',
      invoiceId: 'inv_123',
      paymentNetwork: 'UPI',
      paymentAmount: '499.00 INR',
    });
    assert.equal(res.sent, true);
    assert.equal(res.id, 'email_123');
    assert.equal(captured.url, 'https://api.resend.com/emails');
    assert.equal(captured.headers.Authorization, 'Bearer re_test_key');
    assert.equal(captured.headers['Idempotency-Key'], 'license-email/inv_123');
    assert.deepEqual(captured.body.to, ['buyer@example.com']);
    assert.match(captured.body.html, /IGPRO-9999-AAAA-BBBB/);
  });
});
