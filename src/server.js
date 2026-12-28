import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { openDatabase } from './db/database.js';
import { createRepositories } from './db/repositories.js';

const config = loadConfig();
const db = await openDatabase(config);
const repos = createRepositories(db);
const app = createApp({ config, repos });

const server = app.listen(config.port, config.host, () => {
  console.log(`[instagrab-backend] listening on http://${config.host}:${config.port}`);
  if (db.dialect === 'pg') {
    console.log(`[db] PostgreSQL connected (schema: ${db.schema})`);
  } else {
    console.log(`[db] SQLite database: ${config.databasePath}`);
  }
  console.log(`[payment] Linked USDT Pay server: ${config.paymentServerUrl}`);
});

function shutdown(signal) {
  console.log(`[instagrab-backend] Received ${signal}, shutting down...`);
  server.close(async () => {
    try {
      await db.close();
    } catch {}
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
