export function createRepositories(db) {
  const stmts = {
    getLicense: db.prepare('SELECT * FROM licenses WHERE license_key = ?'),
    getLicenseByInvoice: db.prepare('SELECT * FROM licenses WHERE invoice_id = ?'),
    insertLicense: db.prepare(`
      INSERT INTO licenses (
        license_key, invoice_id, source, plan, buyer_email,
        payment_network, payment_amount, payment_fiat,
        max_devices, revoked, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
    `),
    listLicenses: db.prepare(`
      SELECT
        l.*,
        (SELECT COUNT(*) FROM license_activations a WHERE a.license_key = l.license_key) AS active_devices
      FROM licenses l
      ORDER BY l.created_at DESC
    `),
    setRevoked: db.prepare(`
      UPDATE licenses SET revoked = ?, revoked_reason = ?, updated_at = ? WHERE license_key = ?
    `),
    setMaxDevices: db.prepare(`
      UPDATE licenses SET max_devices = ?, updated_at = ? WHERE license_key = ?
    `),

    getActivation: db.prepare('SELECT * FROM license_activations WHERE license_key = ? AND device_id = ?'),
    listActivations: db.prepare('SELECT * FROM license_activations WHERE license_key = ? ORDER BY last_seen_at DESC'),
    countActivations: db.prepare('SELECT COUNT(*) AS cnt FROM license_activations WHERE license_key = ?'),
    insertActivation: db.prepare(`
      INSERT INTO license_activations (license_key, device_id, device_label, extension_version, activated_at, last_seen_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `),
    touchActivation: db.prepare(`
      UPDATE license_activations
      SET device_label = COALESCE(?, device_label),
          extension_version = COALESCE(?, extension_version),
          last_seen_at = ?
      WHERE license_key = ? AND device_id = ?
    `),
    deleteActivation: db.prepare('DELETE FROM license_activations WHERE license_key = ? AND device_id = ?'),
    deleteAllActivations: db.prepare('DELETE FROM license_activations WHERE license_key = ?'),

    getWebhookEvent: db.prepare('SELECT * FROM webhook_events WHERE delivery_id = ?'),
    insertWebhookEvent: db.prepare(`
      INSERT INTO webhook_events (delivery_id, event_type, invoice_id, license_key, received_at)
      VALUES (?, ?, ?, ?, ?)
    `),
    listRecentWebhookEvents: db.prepare('SELECT * FROM webhook_events ORDER BY received_at DESC LIMIT ?'),

    getConfig: db.prepare('SELECT * FROM extension_config WHERE id = 1'),
    updateConfig: db.prepare(`
      UPDATE extension_config
      SET product_slug = ?,
          price_label = ?,
          promo_banner = ?,
          min_version = ?,
          latest_version = ?,
          maintenance_mode = ?,
          maintenance_message = ?,
          usdt_enabled = ?,
          upi_enabled = ?,
          upi_url = ?,
          selectors_json = ?,
          updated_at = ?
      WHERE id = 1
    `),

    upsertReport: db.prepare(`
      INSERT INTO extension_error_reports (
        feature, error_code, message, extension_version, page_path_type,
        occurrences, first_seen_at, last_seen_at, resolved
      ) VALUES (?, ?, ?, ?, ?, 1, ?, ?, 0)
      ON CONFLICT(feature, error_code, message, extension_version) DO UPDATE SET
        occurrences = extension_error_reports.occurrences + 1,
        last_seen_at = excluded.last_seen_at,
        page_path_type = COALESCE(excluded.page_path_type, extension_error_reports.page_path_type),
        resolved = 0
    `),
    listReports: db.prepare('SELECT * FROM extension_error_reports ORDER BY resolved ASC, last_seen_at DESC LIMIT ?'),
    setReportResolved: db.prepare('UPDATE extension_error_reports SET resolved = ? WHERE id = ?'),
    deleteReport: db.prepare('DELETE FROM extension_error_reports WHERE id = ?'),

    statsCounts: db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM licenses) AS total_licenses,
        (SELECT COUNT(*) FROM licenses WHERE revoked = 0) AS active_licenses,
        (SELECT COUNT(*) FROM license_activations) AS active_devices,
        (SELECT COUNT(*) FROM extension_error_reports WHERE resolved = 0) AS open_errors
    `),
  };

  return {
    licenses: {
      get: (key) => stmts.getLicense.get(key) || null,
      getByInvoice: (invoiceId) => stmts.getLicenseByInvoice.get(invoiceId) || null,
      insert: (lic) => {
        stmts.insertLicense.run(
          lic.license_key,
          lic.invoice_id ?? null,
          lic.source || 'manual',
          lic.plan || 'lifetime',
          lic.buyer_email ?? null,
          lic.payment_network ?? null,
          lic.payment_amount ?? null,
          lic.payment_fiat ?? null,
          lic.max_devices ?? 2,
          lic.created_at,
          lic.updated_at
        );
      },
      list: () => stmts.listLicenses.all(),
      setRevoked: (key, revoked, reason, nowIso) =>
        stmts.setRevoked.run(revoked ? 1 : 0, reason ?? null, nowIso, key).changes > 0,
      setMaxDevices: (key, maxDevices, nowIso) =>
        stmts.setMaxDevices.run(maxDevices, nowIso, key).changes > 0,
      getActivation: (key, deviceId) => stmts.getActivation.get(key, deviceId) || null,
      listActivations: (key) => stmts.listActivations.all(key),
      countActivations: (key) => stmts.countActivations.get(key)?.cnt || 0,
      insertActivation: (key, deviceId, label, ver, nowIso) =>
        stmts.insertActivation.run(key, deviceId, label ?? null, ver ?? null, nowIso, nowIso),
      touchActivation: (key, deviceId, label, ver, nowIso) =>
        stmts.touchActivation.run(label ?? null, ver ?? null, nowIso, key, deviceId),
      deleteActivation: (key, deviceId) => stmts.deleteActivation.run(key, deviceId).changes > 0,
      deleteAllActivations: (key) => stmts.deleteAllActivations.run(key).changes,
    },
    webhooks: {
      get: (deliveryId) => stmts.getWebhookEvent.get(deliveryId) || null,
      insert: (evt) =>
        stmts.insertWebhookEvent.run(
          evt.delivery_id,
          evt.event_type,
          evt.invoice_id ?? null,
          evt.license_key ?? null,
          evt.received_at
        ),
      listRecent: (limit = 20) => stmts.listRecentWebhookEvents.all(limit),
    },
    config: {
      get: () => stmts.getConfig.get() || null,
      update: (patch) => {
        stmts.updateConfig.run(
          patch.product_slug,
          patch.price_label,
          patch.promo_banner ?? null,
          patch.min_version,
          patch.latest_version,
          patch.maintenance_mode ? 1 : 0,
          patch.maintenance_message ?? null,
          patch.usdt_enabled ? 1 : 0,
          patch.upi_enabled ? 1 : 0,
          patch.upi_url,
          patch.selectors_json ?? null,
          patch.updated_at
        );
        return stmts.getConfig.get();
      },
    },
    reports: {
      upsert: (r, nowIso) =>
        stmts.upsertReport.run(
          r.feature,
          r.errorCode || '',
          r.message,
          r.extensionVersion || '',
          r.pagePathType ?? null,
          nowIso,
          nowIso
        ),
      list: (limit = 100) => stmts.listReports.all(limit),
      setResolved: (id, resolved) => stmts.setReportResolved.run(resolved ? 1 : 0, id).changes > 0,
      delete: (id) => stmts.deleteReport.run(id).changes > 0,
    },
    stats: () => stmts.statsCounts.get(),
  };
}
