import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createPostgresAdapter, createSqliteAdapter } from './adapter.js';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS licenses (
  license_key TEXT PRIMARY KEY,
  invoice_id TEXT UNIQUE,
  source TEXT NOT NULL DEFAULT 'usdt',
  plan TEXT NOT NULL DEFAULT 'lifetime',
  buyer_email TEXT,
  payment_network TEXT,
  payment_amount TEXT,
  payment_fiat TEXT,
  max_devices INTEGER NOT NULL DEFAULT 2,
  revoked INTEGER NOT NULL DEFAULT 0,
  revoked_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS license_activations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  license_key TEXT NOT NULL REFERENCES licenses(license_key) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  device_label TEXT,
  extension_version TEXT,
  activated_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  UNIQUE (license_key, device_id)
);

CREATE TABLE IF NOT EXISTS webhook_events (
  delivery_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  invoice_id TEXT,
  license_key TEXT,
  received_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS extension_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  product_slug TEXT NOT NULL DEFAULT 'instagrab-pro',
  price_label TEXT NOT NULL DEFAULT '₹499',
  promo_banner TEXT,
  min_version TEXT NOT NULL DEFAULT '1.0.2',
  latest_version TEXT NOT NULL DEFAULT '1.3.0',
  maintenance_mode INTEGER NOT NULL DEFAULT 0,
  maintenance_message TEXT,
  usdt_enabled INTEGER NOT NULL DEFAULT 1,
  upi_enabled INTEGER NOT NULL DEFAULT 1,
  upi_url TEXT NOT NULL DEFAULT 'https://instagrab-backend.onrender.com/zapupi/pay',
  selectors_json TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS extension_error_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  feature TEXT NOT NULL,
  error_code TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL,
  extension_version TEXT NOT NULL DEFAULT '',
  page_path_type TEXT,
  occurrences INTEGER NOT NULL DEFAULT 1,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  resolved INTEGER NOT NULL DEFAULT 0,
  UNIQUE (feature, error_code, message, extension_version)
);

CREATE TABLE IF NOT EXISTS zapupi_orders (
  order_id TEXT PRIMARY KEY,
  txn_id TEXT,
  amount TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  utr TEXT,
  buyer_email TEXT,
  license_key TEXT,
  payment_url TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  paid_at TEXT,
  ref_code TEXT
);
`;

export async function openDatabase(target) {
  const isConfigObj = target && typeof target === 'object';
  const databaseUrl = isConfigObj ? (target.databaseUrl || '').trim() : '';
  const schema = isConfigObj ? (target.databaseSchema || 'instagrab') : 'instagrab';
  const dbPath = isConfigObj ? target.databasePath : target;

  if (databaseUrl) {
    const db = await createPostgresAdapter(databaseUrl, schema);
    await db.run(
      `INSERT INTO ${db.t('extension_config')} (id, updated_at) VALUES (1, ?) ON CONFLICT (id) DO NOTHING`,
      new Date().toISOString()
    );
    return db;
  }

  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const sqliteDb = new DatabaseSync(dbPath);
  sqliteDb.exec('PRAGMA journal_mode = WAL;');
  sqliteDb.exec('PRAGMA foreign_keys = ON;');
  sqliteDb.exec('PRAGMA busy_timeout = 5000;');
  sqliteDb.exec(SCHEMA_SQL);

  const db = createSqliteAdapter(sqliteDb, schema);
  await db.run(
    `INSERT INTO ${db.t('extension_config')} (id, updated_at) VALUES (1, ?) ON CONFLICT (id) DO NOTHING`,
    new Date().toISOString()
  );
  return db;
}
