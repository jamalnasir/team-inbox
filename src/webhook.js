// Meta webhooks: incoming messages and delivery receipts.
//
// Two entry points:
//  * /webhook/:key  - "bring your own" customers: each points their own Meta app here.
//                     Verified with the workspace's verify token and the app secret they gave us.
//  * /webhook       - our own Meta app (Tech Provider: Embedded Signup numbers, and numbers
//                     connected by hand with this same app). Verified with META_WHATSAPP_APP_SECRET,
//                     routed by phone_number_id.
import express from 'express';
import { get } from './db.js';
import { verifySignature, getAccount, getAccountByPhoneNumberId } from './whatsapp.js';
import { handleInbound, handleStatus } from './messaging.js';
import { onInbound } from './automation.js';

const router = express.Router();
const raw = express.raw({ type: '*/*', limit: '5mb' });

// Our own (Tech Provider) Meta app. META_WHATSAPP_* names win; the older META_* names still work.
const metaAppSecret = () => process.env.META_WHATSAPP_APP_SECRET || process.env.META_APP_SECRET || '';
const metaVerifyToken = () => process.env.META_WHATSAPP_VERIFY_TOKEN || process.env.META_VERIFY_TOKEN || '';

/** Store one incoming message and run automations for it. */
export async function processMessage(ws, waId, profileName, msg) {
  const result = await handleInbound(ws, { waId, profileName, msg });
  if (result) await onInbound(ws, result);
  return result;
}

/** Process one webhook payload. `resolve(phoneNumberId)` returns the workspace id, or null to ignore. */
export async function processWebhook(body, resolve) {
  for (const entry of body.entry || []) {
    for (const change of entry.changes || []) {
      if (change.field !== 'messages') continue;
      const value = change.value || {};
      const ws = await resolve(value.metadata?.phone_number_id);
      if (!ws) continue;
      const names = Object.fromEntries((value.contacts || []).map((c) => [c.wa_id, c.profile?.name]));
      for (const msg of value.messages || []) {
        try {
          await processMessage(ws, msg.from, names[msg.from], msg);
        } catch (e) {
          console.error(`[webhook] ws ${ws} message failed:`, e);
        }
      }
      for (const status of value.statuses || []) {
        try {
          await handleStatus(ws, status);
        } catch (e) {
          console.error(`[webhook] ws ${ws} status failed:`, e);
        }
      }
    }
  }
}

function parse(rawBody) {
  try {
    return JSON.parse(rawBody.toString('utf8'));
  } catch {
    return null;
  }
}

// ----- bring your own Meta app -----

router.get('/webhook/:key', async (req, res, next) => {
  try {
    const w = await get('SELECT webhook_verify_token FROM workspaces WHERE webhook_key = ?', req.params.key);
    if (w && req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === w.webhook_verify_token) {
      return res.status(200).send(String(req.query['hub.challenge'] ?? ''));
    }
    res.sendStatus(403);
  } catch (e) {
    next(e);
  }
});

router.post('/webhook/:key', raw, async (req, res, next) => {
  try {
    const w = await get('SELECT id FROM workspaces WHERE webhook_key = ?', req.params.key);
    if (!w) return res.sendStatus(404);
    const acct = await getAccount(w.id);
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
    // No connected number yet, or a forged request: refuse.
    if (!acct || !verifySignature(body, req.get('x-hub-signature-256'), acct.appSecret)) return res.sendStatus(401);
    res.sendStatus(200); // answer fast; Meta retries slow webhooks
    const payload = parse(body);
    if (!payload) return;
    processWebhook(payload, async (phoneNumberId) => (phoneNumberId === acct.phoneNumberId ? w.id : null)).catch((e) =>
      console.error('[webhook]', e)
    );
  } catch (e) {
    next(e);
  }
});

// ----- our own Meta app (Embedded Signup) -----

router.get('/webhook', (req, res) => {
  const token = metaVerifyToken();
  if (token && req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === token) {
    return res.status(200).send(String(req.query['hub.challenge'] ?? ''));
  }
  res.sendStatus(403);
});

router.post('/webhook', raw, (req, res) => {
  const body = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
  if (!verifySignature(body, req.get('x-hub-signature-256'), metaAppSecret())) return res.sendStatus(401);
  res.sendStatus(200);
  const payload = parse(body);
  if (!payload) return;
  processWebhook(payload, async (phoneNumberId) => {
    if (!phoneNumberId) return null;
    const acct = await getAccountByPhoneNumberId(phoneNumberId);
    if (!acct) return null;
    // Embedded Signup numbers, plus numbers connected by hand with our own app's credentials
    // (e.g. the platform owner's own number while the app is a Tech Provider).
    const ours = acct.mode === 'embedded' || (acct.appSecret && acct.appSecret === metaAppSecret());
    return ours ? acct.workspaceId : null;
  }).catch((e) => console.error('[webhook]', e));
});

export default router;
