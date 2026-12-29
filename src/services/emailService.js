function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[ch]);
}

function isValidEmail(email) {
  const s = String(email || '').trim();
  return s.length > 3 && s.length <= 200 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
}

export function buildLicenseEmail({
  licenseKey,
  invoiceId,
  paymentNetwork,
  paymentAmount,
  paymentFiat,
  portalUrl,
  receiptUrl,
}) {
  const subject = 'Your InstaGrab PRO License Key';
  const amountLine = paymentFiat && paymentAmount && paymentFiat !== paymentAmount
    ? `${paymentAmount} (${paymentFiat})`
    : paymentAmount || paymentFiat || 'Paid';
  const networkLine = paymentNetwork || 'Online Payment';

  const textLines = [
    'Thank you for purchasing InstaGrab PRO (Lifetime)!',
    '',
    `Your License Key: ${licenseKey}`,
    `Order / Invoice ID: ${invoiceId || 'N/A'}`,
    `Payment: ${networkLine} · ${amountLine}`,
    '',
    'How to activate:',
    '1. Open Instagram in Microsoft Edge with InstaGrab installed.',
    '2. Click the InstaGrab icon → Upgrade / Activate License.',
    '3. Paste the license key above and click Activate.',
    '',
    `Manage your license & devices: ${portalUrl}`,
  ];
  if (receiptUrl) {
    textLines.push(`Download PDF receipt: ${receiptUrl}`);
  }
  textLines.push('', 'Keep this email for your records. You can use up to 2 browser devices.');

  const safeKey = escapeHtml(licenseKey);
  const safeInv = escapeHtml(invoiceId || 'N/A');
  const safeNet = escapeHtml(networkLine);
  const safeAmt = escapeHtml(amountLine);
  const safePortal = escapeHtml(portalUrl);
  const safeReceipt = receiptUrl ? escapeHtml(receiptUrl) : '';

  const html = `<!DOCTYPE html>
<html lang="en">
<body style="margin:0;padding:24px;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#1b1b22;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:14px;overflow:hidden;">
    <tr>
      <td style="background:#211c40;color:#ffffff;padding:20px 24px;">
        <div style="font-size:18px;font-weight:700;">InstaGrab PRO</div>
        <div style="font-size:13px;color:#cbd5e1;margin-top:4px;">Your lifetime license is ready</div>
      </td>
    </tr>
    <tr>
      <td style="padding:24px;">
        <p style="margin:0 0 14px;font-size:14px;line-height:1.5;color:#334155;">
          Thank you for your purchase! Your payment has been verified and your license key is ready to activate.
        </p>
        <div style="background:#f1f5f9;border:1px solid #cbd5e1;border-radius:10px;padding:14px;text-align:center;margin-bottom:18px;">
          <div style="font-size:11px;text-transform:uppercase;letter-spacing:0.06em;color:#64748b;margin-bottom:4px;">License Key</div>
          <code style="font-size:18px;font-weight:800;color:#211c40;letter-spacing:0.04em;">${safeKey}</code>
        </div>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size:13px;margin-bottom:18px;border-collapse:collapse;">
          <tr>
            <td style="padding:8px 0;border-bottom:1px solid #e2e8f0;color:#64748b;">Order / Invoice</td>
            <td style="padding:8px 0;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:600;color:#0f172a;">${safeInv}</td>
          </tr>
          <tr>
            <td style="padding:8px 0;border-bottom:1px solid #e2e8f0;color:#64748b;">Payment</td>
            <td style="padding:8px 0;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:600;color:#0f172a;">${safeNet} · ${safeAmt}</td>
          </tr>
          <tr>
            <td style="padding:8px 0;color:#64748b;">Device Limit</td>
            <td style="padding:8px 0;text-align:right;font-weight:600;color:#0f172a;">2 browsers</td>
          </tr>
        </table>
        <div style="text-align:center;margin:20px 0 8px;">
          <a href="${safePortal}" style="display:inline-block;background:#211c40;color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;padding:11px 20px;border-radius:9px;">Manage License &amp; Devices</a>
        </div>
        ${safeReceipt ? `<div style="text-align:center;margin-top:8px;"><a href="${safeReceipt}" style="font-size:13px;color:#211c40;font-weight:600;">View / Download PDF Receipt</a></div>` : ''}
        <p style="margin:20px 0 0;font-size:12px;color:#64748b;line-height:1.5;">
          To activate: open Instagram in Microsoft Edge, click the InstaGrab icon, choose <strong>I already have a license key</strong>, and paste the key above.
        </p>
      </td>
    </tr>
  </table>
</body>
</html>`;

  return { subject, text: textLines.join('\n'), html };
}

export function createEmailService({ config, fetchImpl = fetch, logger = console }) {
  const isConfigured = () => Boolean(config.resendApiKey && config.emailFrom);

  async function sendEmail({ to, subject, html, text, idempotencyKey = null }) {
    if (!isConfigured()) {
      return { sent: false, skipped: true, reason: 'EMAIL_NOT_CONFIGURED' };
    }
    if (!isValidEmail(to)) {
      return { sent: false, skipped: true, reason: 'INVALID_RECIPIENT' };
    }

    const body = {
      from: config.emailFrom,
      to: [String(to).trim()],
      subject,
      html,
      text,
    };
    if (config.emailReplyTo && isValidEmail(config.emailReplyTo)) {
      body.reply_to = config.emailReplyTo.trim();
    }

    const headers = {
      Authorization: `Bearer ${config.resendApiKey}`,
      'Content-Type': 'application/json',
    };
    if (idempotencyKey) {
      headers['Idempotency-Key'] = String(idempotencyKey).slice(0, 256);
    }

    try {
      const res = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data?.message || data?.error || `HTTP ${res.status}`;
        logger.warn?.('[email] Resend send failed:', msg);
        return { sent: false, status: res.status, error: msg };
      }
      return { sent: true, id: data?.id || null };
    } catch (err) {
      logger.warn?.('[email] send error:', err?.message || err);
      return { sent: false, error: err?.message || 'Send failed' };
    }
  }

  async function sendLicenseEmail({
    to,
    licenseKey,
    invoiceId,
    paymentNetwork,
    paymentAmount,
    paymentFiat,
    receiptUrl = null,
  }) {
    const base = config.publicBaseUrl || 'https://instagrab-backend.onrender.com';
    const portalUrl = `${base}/portal`;
    const msg = buildLicenseEmail({
      licenseKey,
      invoiceId,
      paymentNetwork,
      paymentAmount,
      paymentFiat,
      portalUrl,
      receiptUrl,
    });
    const idempotencyKey = invoiceId ? `license-email/${invoiceId}` : null;
    return sendEmail({ to, idempotencyKey, ...msg });
  }

  return {
    isConfigured,
    sendEmail,
    sendLicenseEmail,
  };
}
