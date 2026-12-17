import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { migrate, pool } from './db.js';
import { initSecrets } from './secrets.js';
import { initAuth, seedSuperadmin, seedDemoAccounts, userFromToken } from './auth.js';
import { initRealtime } from './realtime.js';
import webhook from './webhook.js';
import api from './api.js';
import { startScheduler } from './automation.js';
import { startBroadcasts } from './broadcasts.js';
import { startSla } from './sla.js';
import { seedWorkspace } from './seed.js';
import { billingEnabled, handleStripeWebhook } from './billing.js';

const here = path.dirname(fileURLToPath(import.meta.url));

await migrate();
await initSecrets();
await initAuth();
const operatorWs = await seedSuperadmin();
if (operatorWs) await seedWorkspace(operatorWs);
const demoWs = await seedDemoAccounts();
if (demoWs) await seedWorkspace(demoWs);

const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY === 'true' ? true : process.env.TRUST_PROXY);

app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'same-origin');
  res.set('X-Frame-Options', 'DENY');
  next();
});

app.get('/healthz', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true });
  } catch {
    res.status(503).json({ ok: false });
  }
});

// Raw-body endpoints first, before the JSON parser.
app.post('/stripe/webhook', express.raw({ type: '*/*', limit: '1mb' }), async (req, res, next) => {
  try {
    await handleStripeWebhook(req.body, req.get('stripe-signature'));
    res.json({ received: true });
  } catch (e) {
    next(e);
  }
});
app.use(webhook);
app.use('/api', express.json({ limit: '1mb' }), api);
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
// Always revalidate (cheap 304s via ETag) so browsers pick up new app versions immediately.
app.use(express.static(path.join(here, '..', 'public'), { setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error(err);
  // Only errors we raised on purpose carry a status; hide internals of anything else.
  res.status(status).json({ error: err.status || err.statusCode ? err.message : 'Something went wrong on the server' });
});

const server = http.createServer(app);
initRealtime(server, userFromToken);
await startScheduler();
await startBroadcasts();
startSla();

const port = Number(process.env.PORT || 3000);
server.listen(port, () => {
  console.log(`${process.env.APP_NAME || 'Team Inbox'} running on http://localhost:${port}`);
  console.log(`[billing] ${billingEnabled() ? 'Stripe billing ON' : 'Stripe billing OFF (set STRIPE_SECRET_KEY + STRIPE_PRICE_ID): all workspaces have full access'}`);
});

const shutdown = () => {
  server.close();
  pool.end().finally(() => process.exit(0));
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
