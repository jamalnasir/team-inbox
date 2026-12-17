// WhatsApp Business Cloud API client. Every call takes the workspace's account
// (decrypted credentials). A workspace without a connected number runs in demo
// mode: nothing is sent to Meta and outgoing messages get simulated receipts.
import crypto from 'node:crypto';
import { get, run } from './db.js';
import { encrypt, decrypt } from './secrets.js';
import { now } from './util.js';

const VERSION = () => process.env.WA_API_VERSION || 'v23.0';
const base = () => `https://graph.facebook.com/${VERSION()}`;

function apiError(message, status = 502, code) {
  return Object.assign(new Error(message), { status, code });
}

// ---------- account storage ----------

/** Connected account of a workspace with decrypted credentials, or null (demo mode). */
export async function getAccount(ws) {
  const row = await get('SELECT * FROM wa_accounts WHERE workspace_id = ?', ws);
  return row ? hydrate(row) : null;
}

export async function getAccountByPhoneNumberId(phoneNumberId) {
  const row = await get('SELECT * FROM wa_accounts WHERE phone_number_id = ?', phoneNumberId);
  return row ? hydrate(row) : null;
}

function hydrate(row) {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    mode: row.mode,
    phoneNumberId: row.phone_number_id,
    wabaId: row.waba_id,
    displayPhone: row.display_phone,
    verifiedName: row.verified_name,
    token: decrypt(row.access_token_enc),
    appSecret: decrypt(row.app_secret_enc),
    connectedAt: row.connected_at,
  };
}

/** What the browser may see about the connection (never the secrets). */
export async function publicAccount(ws) {
  const row = await get(
    'SELECT mode, phone_number_id, waba_id, display_phone, verified_name, connected_at FROM wa_accounts WHERE workspace_id = ?',
    ws
  );
  return row || null;
}

/**
 * Check credentials against Meta, then store them encrypted.
 * The phone number can only belong to one workspace.
 */
export async function connectAccount(ws, { mode = 'byo', phoneNumberId, wabaId, token, appSecret }) {
  const info = await graph({ token }, 'GET', `${encodeURIComponent(phoneNumberId)}?fields=display_phone_number,verified_name`).catch((e) => {
    throw apiError(`Meta rejected these credentials: ${e.message}`, 400);
  });
  const owner = await get('SELECT workspace_id FROM wa_accounts WHERE phone_number_id = ?', phoneNumberId);
  if (owner && owner.workspace_id !== ws) throw apiError('This WhatsApp number is already connected to another workspace', 409);

  // Make sure the WhatsApp Business Account sends its webhooks to the app (best effort).
  if (wabaId) {
    await graph({ token }, 'POST', `${encodeURIComponent(wabaId)}/subscribed_apps`).catch((e) =>
      console.warn(`[whatsapp] subscribing app to WABA ${wabaId} failed: ${e.message}`)
    );
  }

  await run(
    `INSERT INTO wa_accounts (workspace_id, mode, phone_number_id, waba_id, display_phone, verified_name, access_token_enc, app_secret_enc, connected_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (workspace_id) DO UPDATE SET mode = EXCLUDED.mode, phone_number_id = EXCLUDED.phone_number_id,
       waba_id = EXCLUDED.waba_id, display_phone = EXCLUDED.display_phone, verified_name = EXCLUDED.verified_name,
       access_token_enc = EXCLUDED.access_token_enc, app_secret_enc = EXCLUDED.app_secret_enc, connected_at = EXCLUDED.connected_at`,
    ws,
    mode,
    phoneNumberId,
    wabaId || null,
    info.display_phone_number || null,
    info.verified_name || null,
    encrypt(token),
    appSecret ? encrypt(appSecret) : null,
    now()
  );
  return publicAccount(ws);
}

export async function disconnectAccount(ws) {
  await run('DELETE FROM wa_accounts WHERE workspace_id = ?', ws);
}

// ---------- Graph API ----------

async function graph(acct, method, path, body) {
  let res;
  try {
    res = await fetch(`${base()}/${path}`, {
      method,
      headers: { Authorization: `Bearer ${acct.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    throw apiError(`Could not reach WhatsApp: ${e.message}`);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = data.error || {};
    const msg = [err.message, err.error_data?.details].filter(Boolean).join(' — ') || `WhatsApp API error ${res.status}`;
    throw apiError(msg, 502, err.code);
  }
  return data;
}

async function send(acct, payload) {
  if (!acct) return `mock.${crypto.randomUUID()}`;
  const data = await graph(acct, 'POST', `${acct.phoneNumberId}/messages`, {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    ...payload,
  });
  return data.messages?.[0]?.id || null;
}

/** `replyTo` is the WhatsApp id of the message being quoted. */
const context = (replyTo) => (replyTo ? { context: { message_id: replyTo } } : {});

export const sendText = (acct, to, body, replyTo) => send(acct, { to, type: 'text', text: { body, preview_url: true }, ...context(replyTo) });

/** React to a message with an emoji. An empty emoji removes the reaction. */
export const sendReaction = (acct, to, messageId, emoji) => send(acct, { to, type: 'reaction', reaction: { message_id: messageId, emoji: emoji || '' } });

export const sendTemplate = (acct, to, name, language, params = []) =>
  send(acct, {
    to,
    type: 'template',
    template: {
      name,
      language: { code: language },
      ...(params.length
        ? { components: [{ type: 'body', parameters: params.map((text) => ({ type: 'text', text: String(text) })) }] }
        : {}),
    },
  });

/** Upload a file to Meta and return its media id, for use in sendMedia. */
export async function uploadMedia(acct, { buffer, mime, filename }) {
  const form = new FormData();
  form.append('messaging_product', 'whatsapp');
  form.append('type', mime);
  form.append('file', new Blob([buffer], { type: mime }), filename || 'file');
  let res;
  try {
    res = await fetch(`${base()}/${acct.phoneNumberId}/media`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${acct.token}` },
      body: form,
      signal: AbortSignal.timeout(60_000),
    });
  } catch (e) {
    throw apiError(`Could not reach WhatsApp: ${e.message}`);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.id) {
    const err = data.error || {};
    throw apiError([err.message, err.error_data?.details].filter(Boolean).join(' — ') || `WhatsApp upload error ${res.status}`, 502, err.code);
  }
  return data.id;
}

/** Send an image, video, audio file or document. In demo mode (no account) nothing is uploaded. */
export async function sendMedia(acct, to, type, { buffer, mime, filename, caption, replyTo }) {
  if (!acct) return send(acct, {});
  const id = await uploadMedia(acct, { buffer, mime, filename });
  const media = { id };
  if (caption && type !== 'audio') media.caption = caption;
  if (type === 'document' && filename) media.filename = filename;
  return send(acct, { to, type, [type]: media, ...context(replyTo) });
}

export async function markRead(acct, waMessageId) {
  if (!acct || !waMessageId) return;
  await graph(acct, 'POST', `${acct.phoneNumberId}/messages`, { messaging_product: 'whatsapp', status: 'read', message_id: waMessageId });
}

export async function downloadMedia(acct, mediaId) {
  if (!acct) throw apiError('Media files are not available in demo mode', 404);
  const meta = await graph(acct, 'GET', encodeURIComponent(mediaId));
  const res = await fetch(meta.url, { headers: { Authorization: `Bearer ${acct.token}` }, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw apiError('Could not download the file from WhatsApp');
  return {
    mime: meta.mime_type || res.headers.get('content-type') || 'application/octet-stream',
    buffer: Buffer.from(await res.arrayBuffer()),
  };
}

export async function listTemplates(acct) {
  if (!acct?.wabaId) throw apiError('Add your WhatsApp Business Account ID in the connection settings to sync templates', 400);
  const out = [];
  let path = `${acct.wabaId}/message_templates?fields=name,language,status,category,components&limit=100`;
  for (let page = 0; path && page < 20; page++) {
    const data = await graph(acct, 'GET', path);
    out.push(...(data.data || []));
    const next = data.paging?.next;
    path = next ? next.slice(next.indexOf(`/${acct.wabaId}/`) + 1) : null;
  }
  return out;
}

/** Check Meta's X-Hub-Signature-256 header against the raw body with the given app secret. */
export function verifySignature(rawBody, header, secret) {
  if (!secret || !header) return false;
  const expected = Buffer.from('sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex'));
  const given = Buffer.from(header);
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}
