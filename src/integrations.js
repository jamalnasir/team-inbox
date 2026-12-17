// Integrations: API keys (let other software call this API) and outgoing webhooks
// (tell other software when something happens in a workspace).
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import { get, all, run } from './db.js';
import { now, httpError } from './util.js';
import { encrypt, decrypt } from './secrets.js';

// ---------- API keys ----------
// A key acts as the team member who created it: same workspace, same role, and it stops working
// when that person is deactivated. Only a hash of the key is stored.

const KEY_PREFIX = 'tik_';
const hashKey = (key) => crypto.createHash('sha256').update(String(key)).digest('hex');
export const looksLikeApiKey = (token) => typeof token === 'string' && token.startsWith(KEY_PREFIX);

export async function createApiKey(ws, userId, name) {
  const key = KEY_PREFIX + crypto.randomBytes(32).toString('base64url');
  const row = await get(
    'INSERT INTO api_keys (workspace_id, user_id, name, key_hash, hint, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id',
    ws,
    userId,
    name,
    hashKey(key),
    `${key.slice(0, 8)}…${key.slice(-4)}`,
    now()
  );
  return { id: row.id, key };
}

export const listApiKeys = (ws) =>
  all(
    `SELECT k.id, k.name, k.hint, k.created_at, k.last_used_at, u.name AS user_name, u.role AS user_role, u.active AS user_active
     FROM api_keys k JOIN users u ON u.id = k.user_id WHERE k.workspace_id = ? ORDER BY k.created_at DESC`,
    ws
  );

/** The user row a key acts as, or null. Records when the key was last used, at most once a minute. */
export async function userForApiKey(key) {
  const k = await get('SELECT id, user_id, last_used_at FROM api_keys WHERE key_hash = ?', hashKey(key));
  if (!k) return null;
  if (!k.last_used_at || now() - k.last_used_at > 60_000) await run('UPDATE api_keys SET last_used_at = ? WHERE id = ?', now(), k.id);
  const u = await get('SELECT id, workspace_id, name, email, role, active, is_superadmin FROM users WHERE id = ?', k.user_id);
  return u?.active ? { user: u, keyId: k.id } : null;
}

// ---------- outgoing webhooks ----------

export const WEBHOOK_EVENTS = {
  'message.received': 'A contact sent a message',
  'message.sent': 'The team or an automation sent a message',
  'message.updated': 'A message changed: delivered, read, failed, or got a reaction',
  'contact.updated': 'A conversation was created or changed: stage, tags, fields, assignee, status',
};
const MAX_FAILURES = 20; // consecutive failed deliveries before a webhook is switched off
const RETRY_DELAYS = [0, 5_000, 30_000];

const blocked = new net.BlockList();
for (const [addr, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16]]) {
  blocked.addSubnet(addr, bits, 'ipv4');
}
for (const [addr, bits] of [['::', 127], ['fc00::', 7], ['fe80::', 10]]) blocked.addSubnet(addr, bits, 'ipv6');

const isPrivate = (ip) => {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  return mapped ? blocked.check(mapped[1], 'ipv4') : blocked.check(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4');
};

/**
 * Webhook URLs come from customers, so in production they must be public HTTPS addresses:
 * otherwise a workspace could make this server call machines on its own private network.
 */
export async function checkWebhookUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw httpError(400, 'Enter a full address, such as https://example.com/hooks/team-inbox');
  }
  const production = process.env.NODE_ENV === 'production';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && !production)) throw httpError(400, 'The address must start with https://');
  if (url.username || url.password) throw httpError(400, 'Leave user names and passwords out of the address');
  if (production) {
    let addrs;
    try {
      addrs = await dns.lookup(url.hostname.replace(/^\[|\]$/g, ''), { all: true });
    } catch {
      throw httpError(400, `Could not find ${url.hostname}`);
    }
    if (!addrs.length || addrs.some((a) => isPrivate(a.address))) throw httpError(400, 'The address must be reachable on the public internet');
  }
  return url.toString();
}

export const listWebhooks = (ws) =>
  all('SELECT id, url, events, active, failures, last_status, last_error, last_delivery_at, created_at FROM webhooks WHERE workspace_id = ? ORDER BY id', ws);

export async function createWebhook(ws, { url, events }) {
  const secret = 'whsec_' + crypto.randomBytes(24).toString('base64url');
  const row = await get(
    'INSERT INTO webhooks (workspace_id, url, events, secret, created_at) VALUES (?, ?, ?::jsonb, ?, ?) RETURNING id',
    ws,
    url,
    JSON.stringify(events),
    encrypt(secret),
    now()
  );
  forget(ws);
  return { id: row.id, secret };
}

// Webhooks per workspace, kept for a short while so busy inboxes don't query on every event.
const cache = new Map();
const CACHE_MS = 30_000;
export const forget = (ws) => cache.delete(ws);
async function activeWebhooks(ws) {
  const hit = cache.get(ws);
  if (hit && now() - hit.at < CACHE_MS) return hit.rows;
  const rows = await all('SELECT id, url, events, secret FROM webhooks WHERE workspace_id = ? AND active', ws);
  cache.set(ws, { at: now(), rows });
  return rows;
}

/** POST one event to one webhook. Returns { ok, status, error }. */
async function post(hook, event, data, ws) {
  const body = JSON.stringify({ id: crypto.randomUUID(), event, workspace_id: ws, created_at: new Date().toISOString(), data });
  const signature = crypto.createHmac('sha256', decrypt(hook.secret)).update(body).digest('hex');
  try {
    // Re-checked at send time, and redirects are not followed, so a public name can't lead inward.
    await checkWebhookUrl(hook.url);
    const res = await fetch(hook.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'TeamInbox-Webhooks/1', 'X-TeamInbox-Event': event, 'X-TeamInbox-Signature': `sha256=${signature}` },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
    await res.arrayBuffer().catch(() => {});
    return res.ok ? { ok: true, status: res.status } : { ok: false, status: res.status, error: `The address answered ${res.status}` };
  } catch (e) {
    return { ok: false, status: null, error: e.name === 'TimeoutError' ? 'No answer within 10 seconds' : String(e.cause?.code || e.message).slice(0, 200) };
  }
}

async function record(hook, result) {
  if (result.ok) {
    await run('UPDATE webhooks SET failures = 0, last_status = ?, last_error = NULL, last_delivery_at = ? WHERE id = ?', result.status, now(), hook.id);
  } else {
    const row = await get(
      'UPDATE webhooks SET failures = failures + 1, last_status = ?, last_error = ?, last_delivery_at = ?, active = active AND failures + 1 < ? WHERE id = ? RETURNING workspace_id, active',
      result.status,
      result.error,
      now(),
      MAX_FAILURES,
      hook.id
    );
    if (row && !row.active) forget(row.workspace_id);
  }
}

async function deliver(hook, event, data, ws) {
  let result;
  for (const delay of RETRY_DELAYS) {
    if (delay) await new Promise((r) => setTimeout(r, delay));
    result = await post(hook, event, data, ws);
    if (result.ok) break;
  }
  await record(hook, result).catch(() => {});
}

/** Send one test event now and report how the address answered. */
export async function testWebhook(ws, id) {
  const hook = await get('SELECT id, url, events, secret FROM webhooks WHERE workspace_id = ? AND id = ?', ws, id);
  if (!hook) throw httpError(404, 'Webhook not found');
  const result = await post(hook, 'ping', { message: 'Test event from Team Inbox' }, ws);
  await record(hook, result);
  return result;
}

/** Called for every live event; forwards the ones webhooks care about. Never throws, never blocks. */
export function forwardEvent(ws, liveEvent, data) {
  let event;
  if (liveEvent === 'message:new') event = data?.direction === 'in' ? 'message.received' : 'message.sent';
  else if (liveEvent === 'message:update') event = 'message.updated';
  else if (liveEvent === 'contact:update') event = 'contact.updated';
  else return;
  activeWebhooks(ws)
    .then((hooks) => {
      for (const hook of hooks) if (hook.events.includes(event)) deliver(hook, event, data, ws).catch(() => {});
    })
    .catch((e) => console.error('[webhooks]', e.message));
}
