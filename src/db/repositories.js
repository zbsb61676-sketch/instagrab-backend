export function createRepositories(db) {
  const t = db.t;
  const LICENSES = t('licenses');
  const ACTIVATIONS = t('license_activations');
  const WEBHOOK_EVENTS = t('webhook_events');
  const EXT_CONFIG = t('extension_config');
  const ERROR_REPORTS = t('extension_error_reports');
  const ZAPUPI_ORDERS = t('zapupi_orders');

  return {
    licenses: {
      get: (key) => db.get(`SELECT * FROM ${LICENSES} WHERE license_key = ?`, key),
      getByInvoice: (invoiceId) => db.get(`SELECT * FROM ${LICENSES} WHERE invoice_id = ?`, invoiceId),
      insert: async (lic) => {
        await db.run(
          `INSERT INTO ${LICENSES} (
            license_key, invoice_id, source, plan, buyer_email,
            payment_network, payment_amount, payment_fiat,
            max_devices, revoked, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
          lic.license_key,
          lic.invoice_id ?? null,
          lic.source || 'manual',
          lic.plan || 'lifetime',
          lic.buyer_email ?? null,
          lic.payment_network ?? null,
          lic.payment_amount ?? null,
          lic.payment_fiat ?? null,
          Number(lic.max_devices ?? 2),
          lic.created_at,
          lic.updated_at
        );
      },
      list: async () => {
        const rows = await db.all(
          `SELECT
            l.*,
            (SELECT COUNT(*) FROM ${ACTIVATIONS} a WHERE a.license_key = l.license_key) AS active_devices
          FROM ${LICENSES} l
          ORDER BY l.created_at DESC`
        );
        return rows.map((r) => ({ ...r, active_devices: Number(r.active_devices ?? 0) }));
      },
      setRevoked: async (key, revoked, reason, nowIso) =>
        (
          await db.run(
            `UPDATE ${LICENSES} SET revoked = ?, revoked_reason = ?, updated_at = ? WHERE license_key = ?`,
            revoked ? 1 : 0,
            reason ?? null,
            nowIso,
            key
          )
        ).changes > 0,
      setMaxDevices: async (key, maxDevices, nowIso) =>
        (
          await db.run(
            `UPDATE ${LICENSES} SET max_devices = ?, updated_at = ? WHERE license_key = ?`,
            Number(maxDevices),
            nowIso,
            key
          )
        ).changes > 0,
      getActivation: (key, deviceId) =>
        db.get(`SELECT * FROM ${ACTIVATIONS} WHERE license_key = ? AND device_id = ?`, key, deviceId),
      listActivations: (key) =>
        db.all(`SELECT * FROM ${ACTIVATIONS} WHERE license_key = ? ORDER BY last_seen_at DESC`, key),
      countActivations: async (key) => {
        const row = await db.get(`SELECT COUNT(*) AS cnt FROM ${ACTIVATIONS} WHERE license_key = ?`, key);
        return Number(row?.cnt ?? 0);
      },
      insertActivation: (key, deviceId, label, ver, nowIso) =>
        db.run(
          `INSERT INTO ${ACTIVATIONS} (license_key, device_id, device_label, extension_version, activated_at, last_seen_at)
          VALUES (?, ?, ?, ?, ?, ?)`,
          key,
          deviceId,
          label ?? null,
          ver ?? null,
          nowIso,
          nowIso
        ),
      touchActivation: (key, deviceId, label, ver, nowIso) =>
        db.run(
          `UPDATE ${ACTIVATIONS}
          SET device_label = COALESCE(?, device_label),
              extension_version = COALESCE(?, extension_version),
              last_seen_at = ?
          WHERE license_key = ? AND device_id = ?`,
          label ?? null,
          ver ?? null,
          nowIso,
          key,
          deviceId
        ),
      deleteActivation: async (key, deviceId) =>
        (await db.run(`DELETE FROM ${ACTIVATIONS} WHERE license_key = ? AND device_id = ?`, key, deviceId))
          .changes > 0,
      deleteAllActivations: async (key) =>
        (await db.run(`DELETE FROM ${ACTIVATIONS} WHERE license_key = ?`, key)).changes,
    },
    webhooks: {
      get: (deliveryId) => db.get(`SELECT * FROM ${WEBHOOK_EVENTS} WHERE delivery_id = ?`, deliveryId),
      insert: (evt) =>
        db.run(
          `INSERT INTO ${WEBHOOK_EVENTS} (delivery_id, event_type, invoice_id, license_key, received_at)
          VALUES (?, ?, ?, ?, ?)`,
          evt.delivery_id,
          evt.event_type,
          evt.invoice_id ?? null,
          evt.license_key ?? null,
          evt.received_at
        ),
      listRecent: (limit = 20) =>
        db.all(`SELECT * FROM ${WEBHOOK_EVENTS} ORDER BY received_at DESC LIMIT ?`, Number(limit)),
    },
    config: {
      get: () => db.get(`SELECT * FROM ${EXT_CONFIG} WHERE id = 1`),
      update: async (patch) => {
        await db.run(
          `UPDATE ${EXT_CONFIG}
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
          WHERE id = 1`,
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
        return db.get(`SELECT * FROM ${EXT_CONFIG} WHERE id = 1`);
      },
    },
    reports: {
      upsert: (r, nowIso) =>
        db.run(
          `INSERT INTO ${ERROR_REPORTS} (
            feature, error_code, message, extension_version, page_path_type,
            occurrences, first_seen_at, last_seen_at, resolved
          ) VALUES (?, ?, ?, ?, ?, 1, ?, ?, 0)
          ON CONFLICT(feature, error_code, message, extension_version) DO UPDATE SET
            occurrences = ${ERROR_REPORTS}.occurrences + 1,
            last_seen_at = excluded.last_seen_at,
            page_path_type = COALESCE(excluded.page_path_type, ${ERROR_REPORTS}.page_path_type),
            resolved = 0`,
          r.feature,
          r.errorCode || '',
          r.message,
          r.extensionVersion || '',
          r.pagePathType ?? null,
          nowIso,
          nowIso
        ),
      list: async (limit = 100) => {
        const rows = await db.all(
          `SELECT * FROM ${ERROR_REPORTS} ORDER BY resolved ASC, last_seen_at DESC LIMIT ?`,
          Number(limit)
        );
        return rows.map((r) => ({ ...r, id: Number(r.id), occurrences: Number(r.occurrences) }));
      },
      setResolved: async (id, resolved) =>
        (
          await db.run(
            `UPDATE ${ERROR_REPORTS} SET resolved = ? WHERE id = ?`,
            resolved ? 1 : 0,
            Number(id)
          )
        ).changes > 0,
      delete: async (id) =>
        (await db.run(`DELETE FROM ${ERROR_REPORTS} WHERE id = ?`, Number(id))).changes > 0,
    },
    zapupiOrders: {
      get: (orderId) => db.get(`SELECT * FROM ${ZAPUPI_ORDERS} WHERE order_id = ?`, orderId),
      insert: (order) =>
        db.run(
          `INSERT INTO ${ZAPUPI_ORDERS} (
            order_id, txn_id, amount, status, utr, buyer_email, license_key, payment_url, created_at, updated_at, paid_at, ref_code
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          order.order_id,
          order.txn_id ?? null,
          String(order.amount),
          order.status || 'pending',
          order.utr ?? null,
          order.buyer_email ?? null,
          order.license_key ?? null,
          order.payment_url ?? null,
          order.created_at,
          order.updated_at,
          order.paid_at ?? null,
          order.ref_code ?? null
        ),
      markPaid: async (orderId, { txnId, utr, licenseKey, nowIso }) =>
        (
          await db.run(
            `UPDATE ${ZAPUPI_ORDERS}
            SET status = 'paid',
                txn_id = COALESCE(?, txn_id),
                utr = COALESCE(?, utr),
                license_key = COALESCE(?, license_key),
                paid_at = COALESCE(paid_at, ?),
                updated_at = ?
            WHERE order_id = ?`,
            txnId ?? null,
            utr ?? null,
            licenseKey ?? null,
            nowIso,
            nowIso,
            orderId
          )
        ).changes > 0,
      markFailed: async (orderId, { txnId, nowIso }) =>
        (
          await db.run(
            `UPDATE ${ZAPUPI_ORDERS}
            SET status = 'failed',
                txn_id = COALESCE(?, txn_id),
                updated_at = ?
            WHERE order_id = ? AND status = 'pending'`,
            txnId ?? null,
            nowIso,
            orderId
          )
        ).changes > 0,
      list: (limit = 50) =>
        db.all(`SELECT * FROM ${ZAPUPI_ORDERS} ORDER BY created_at DESC LIMIT ?`, Number(limit)),
    },
    stats: async () => {
      const row = await db.get(
        `SELECT
          (SELECT COUNT(*) FROM ${LICENSES}) AS total_licenses,
          (SELECT COUNT(*) FROM ${LICENSES} WHERE revoked = 0) AS active_licenses,
          (SELECT COUNT(*) FROM ${ACTIVATIONS}) AS active_devices,
          (SELECT COUNT(*) FROM ${ERROR_REPORTS} WHERE resolved = 0) AS open_errors`
      );
      return {
        total_licenses: Number(row?.total_licenses ?? 0),
        active_licenses: Number(row?.active_licenses ?? 0),
        active_devices: Number(row?.active_devices ?? 0),
        open_errors: Number(row?.open_errors ?? 0),
      };
    },
  };
}
