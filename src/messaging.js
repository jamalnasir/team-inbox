// Conversations, messages, notes and the activity log. Every function takes the
// workspace id (`ws`) first and every query is filtered by it.
import { get, all, run, getSetting } from './db.js';
import * as wa from './whatsapp.js';
import { emit } from './realtime.js';
import { workspaceAccess } from './billing.js';
import { now, httpError, renderTemplate, preview } from './util.js';
import { startWaiting, CLEAR_WAITING } from './sla.js';

/** WhatsApp only allows free-form replies within 24h of the contact's last message. */
export const WINDOW_MS = 24 * 60 * 60 * 1000;
const STATUS_RANK = { queued: 0, sent: 1, delivered: 2, read: 3 };

export const isWindowOpen = (c) => !!c.last_inbound_at && now() - c.last_inbound_at < WINDOW_MS;
export const contactName = (c) => c.name || c.profile_name || `+${c.wa_id}`;
export const serializeContact = (c) => ({ ...c, window_open: isWindowOpen(c) });

export async function getContact(ws, id) {
  const c = await get(
    `SELECT c.*, u.name AS assignee_name FROM contacts c
     LEFT JOIN users u ON u.id = c.assigned_to WHERE c.workspace_id = ? AND c.id = ?`,
    ws,
    id
  );
  return c ? serializeContact(c) : null;
}

export async function pushContact(ws, id) {
  const c = await getContact(ws, id);
  if (c) emit(ws, 'contact:update', c);
  return c;
}

export const messageRow = (ws, id) =>
  get('SELECT m.*, u.name AS user_name FROM messages m LEFT JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? AND m.id = ?', ws, id);

export const noteRow = (ws, id) =>
  get('SELECT n.*, u.name AS user_name FROM notes n LEFT JOIN users u ON u.id = n.user_id WHERE n.workspace_id = ? AND n.id = ?', ws, id);

export const followupRow = (ws, id) =>
  get(
    `SELECT f.*, u.name AS created_by_name, t.name AS template_name, r.name AS rule_name
     FROM followups f
     LEFT JOIN users u ON u.id = f.created_by
     LEFT JOIN templates t ON t.id = f.template_id
     LEFT JOIN rules r ON r.id = f.rule_id
     WHERE f.workspace_id = ? AND f.id = ?`,
    ws,
    id
  );

export async function logEvent(ws, contactId, userId, type, detail) {
  const { id } = await get(
    'INSERT INTO events (workspace_id, contact_id, user_id, type, detail, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id',
    ws,
    contactId,
    userId,
    type,
    detail,
    now()
  );
  const ev = await get('SELECT e.*, u.name AS user_name FROM events e LEFT JOIN users u ON u.id = e.user_id WHERE e.id = ?', id);
  emit(ws, 'event:new', ev);
  return ev;
}

/** Fill {{name}}, {{first_name}}, {{company}}, {{agent}}, {{hours}} in automation texts. {{recruiter}} is an older alias of {{agent}}. */
export async function fillPlaceholders(ws, text, contact, extra = {}) {
  const full = (contact?.name || contact?.profile_name || '').trim();
  const vars = {
    name: full || 'there',
    first_name: full.split(/\s+/)[0] || 'there',
    company: await getSetting(ws, 'company_name'),
    agent: contact?.assignee_name || 'our team',
    recruiter: contact?.assignee_name || 'our team',
    ...extra,
  };
  return String(text || '').replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (m, k) => (k in vars ? vars[k] : m));
}

/**
 * Send a text or template message and record it. WhatsApp failures are stored on the
 * message (status "failed") instead of thrown, so the team sees what did not go out.
 */
/** What WhatsApp accepts as outgoing media, and its size limits. Documents are capped at our upload limit. */
export const MAX_UPLOAD_BYTES = 16 * 1024 * 1024;
const MB = 1024 * 1024;
const MEDIA_RULES = [
  { type: 'image', mimes: ['image/jpeg', 'image/png'], max: 5 * MB },
  { type: 'video', mimes: ['video/mp4', 'video/3gpp'], max: 16 * MB },
  { type: 'audio', mimes: ['audio/aac', 'audio/mp4', 'audio/mpeg', 'audio/amr', 'audio/ogg'], max: 16 * MB },
  {
    type: 'document',
    mimes: [
      'application/pdf',
      'text/plain',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.ms-powerpoint',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    ],
    max: MAX_UPLOAD_BYTES,
  },
];

/** Check a file against WhatsApp's rules. Returns the message type (image, video, audio or document). */
export function mediaTypeFor(mime, size) {
  const rule = MEDIA_RULES.find((r) => r.mimes.includes(mime));
  if (!rule) {
    throw httpError(400, 'WhatsApp does not accept this file type. Send a JPEG or PNG image, MP4 video, audio file, PDF, or Word, Excel, PowerPoint or text document.');
  }
  if (!size) throw httpError(400, 'The file is empty');
  if (size > rule.max) throw httpError(413, `This ${rule.type} is too large. WhatsApp allows up to ${rule.max / MB} MB.`);
  return rule.type;
}

/**
 * Send a text, template or media message and record it. For kind "media", pass
 * media: { buffer, mime, filename } and an optional caption in `text`.
 */
export async function sendMessage(ws, { contactId, kind = 'text', text, template, params = [], media, replyToId = null, userId = null, senderType = 'user' }) {
  const access = await workspaceAccess(ws);
  if (!access.ok) throw httpError(402, 'Sending is paused: this workspace has no active plan.');
  const c = await getContact(ws, contactId);
  if (!c) throw httpError(404, 'Conversation not found');
  let type = kind;
  if (kind === 'media') {
    type = mediaTypeFor(media?.mime, media?.buffer?.length);
    if (type === 'audio') text = ''; // WhatsApp has no captions on audio
  }
  if (kind === 'text' || kind === 'media') {
    if (kind === 'text' && !text?.trim()) throw httpError(400, 'Message is empty');
    if (!c.window_open) {
      throw httpError(409, 'The 24-hour reply window is closed. Send an approved template to restart the conversation.');
    }
  } else if (!template) {
    throw httpError(400, 'Template is required');
  }

  // Quoting a message: it must be in this conversation and known to WhatsApp.
  let quoted = null;
  if (replyToId && kind !== 'template') {
    quoted = await get('SELECT id, wa_message_id FROM messages WHERE workspace_id = ? AND contact_id = ? AND id = ?', ws, contactId, replyToId);
    if (!quoted?.wa_message_id) throw httpError(400, 'That message can no longer be replied to');
  }

  const body = kind === 'template' ? renderTemplate(template.body, params) : text || '';
  const ts = now();
  let mediaId = null;
  if (kind === 'media') {
    const file = await get(
      'INSERT INTO media_files (workspace_id, contact_id, mime, filename, size, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id',
      ws,
      contactId,
      media.mime,
      media.filename || null,
      media.buffer.length,
      media.buffer,
      ts
    );
    mediaId = `local:${file.id}`;
  }
  const { id } = await get(
    `INSERT INTO messages (workspace_id, contact_id, direction, type, body, media_id, media_mime, filename, status, sender_type, user_id, template_name, reply_to_id, created_at)
     VALUES (?, ?, 'out', ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?) RETURNING id`,
    ws,
    contactId,
    type,
    body,
    mediaId,
    kind === 'media' ? media.mime : null,
    kind === 'media' ? media.filename || null : null,
    senderType,
    userId,
    kind === 'template' ? template.name : null,
    quoted?.id || null,
    ts
  );
  await run(
    // A reply from a team member ends the contact's wait; automatic messages don't.
    `UPDATE contacts SET last_message_at = ?, last_message_preview = ?, last_outbound_at = ?${senderType === 'user' ? `, ${CLEAR_WAITING}` : ''} WHERE workspace_id = ? AND id = ?`,
    ts,
    preview(body || (type === 'document' && media?.filename ? `📎 ${media.filename}` : ''), type),
    ts,
    ws,
    contactId
  );
  emit(ws, 'message:new', await messageRow(ws, id));
  await pushContact(ws, contactId);

  const acct = await wa.getAccount(ws);
  try {
    const waId =
      kind === 'template'
        ? await wa.sendTemplate(acct, c.wa_id, template.name, template.language, params)
        : kind === 'media'
          ? await wa.sendMedia(acct, c.wa_id, type, { ...media, caption: body, replyTo: quoted?.wa_message_id })
          : await wa.sendText(acct, c.wa_id, text, quoted?.wa_message_id);
    // A status webhook may already have arrived; only move forward from "queued".
    await run(
      "UPDATE messages SET wa_message_id = ?, status = CASE WHEN status = 'queued' THEN 'sent' ELSE status END WHERE id = ?",
      waId,
      id
    );
    if (!acct) simulateReceipts(ws, waId);
  } catch (e) {
    console.error(`[whatsapp] ws ${ws} send failed:`, e.message);
    await run("UPDATE messages SET status = 'failed', error = ? WHERE id = ?", e.message, id);
  }
  const msg = await messageRow(ws, id);
  emit(ws, 'message:update', msg);
  return msg;
}

/** The team reacts to a message with an emoji; an empty emoji removes the reaction. */
export async function reactToMessage(ws, { messageId, emoji }) {
  const access = await workspaceAccess(ws);
  if (!access.ok) throw httpError(402, 'Sending is paused: this workspace has no active plan.');
  const m = await get('SELECT id, contact_id, wa_message_id, reaction_out FROM messages WHERE workspace_id = ? AND id = ?', ws, messageId);
  if (!m) throw httpError(404, 'Message not found');
  if (!m.wa_message_id) throw httpError(400, 'This message was not delivered to WhatsApp, so it cannot get a reaction');
  const c = await getContact(ws, m.contact_id);
  if (!c.window_open) throw httpError(409, 'The 24-hour reply window is closed. Reactions are only possible while it is open.');
  if ((m.reaction_out || '') !== (emoji || '')) {
    await wa.sendReaction(await wa.getAccount(ws), c.wa_id, m.wa_message_id, emoji);
    await run('UPDATE messages SET reaction_out = ? WHERE id = ?', emoji || null, m.id);
  }
  const row = await messageRow(ws, m.id);
  emit(ws, 'message:update', row);
  return row;
}

function simulateReceipts(ws, waMessageId) {
  const fire = (status) => handleStatus(ws, { id: waMessageId, status }).catch(() => {});
  setTimeout(() => fire('delivered'), 1200);
  setTimeout(() => fire('read'), 3500);
}

/** Delivery receipts: sent / delivered / read / failed. */
export async function handleStatus(ws, st) {
  const m = await get('SELECT id, status FROM messages WHERE workspace_id = ? AND wa_message_id = ?', ws, st.id);
  if (!m) return;
  if (st.status === 'failed') {
    const e = st.errors?.[0] || {};
    const reason = [e.title || e.message, e.error_data?.details].filter(Boolean).join(' — ') || 'Delivery failed';
    await run("UPDATE messages SET status = 'failed', error = ? WHERE id = ?", reason, m.id);
  } else if (st.status in STATUS_RANK && m.status !== 'failed' && STATUS_RANK[st.status] > (STATUS_RANK[m.status] ?? -1)) {
    await run('UPDATE messages SET status = ? WHERE id = ?', st.status, m.id);
  } else {
    return;
  }
  emit(ws, 'message:update', await messageRow(ws, m.id));
}

/** Turn a Cloud API message object into what we store. */
export function parseIncoming(msg) {
  const type = msg.type;
  const media = ['image', 'video', 'audio', 'document', 'sticker'];
  if (type === 'text') return { type, body: msg.text?.body || '' };
  if (media.includes(type)) {
    const m = msg[type] || {};
    return { type, body: m.caption || '', media_id: m.id, media_mime: m.mime_type, filename: m.filename };
  }
  if (type === 'location') {
    const l = msg.location || {};
    const label = [l.name, l.address].filter(Boolean).join(', ');
    return { type, body: `📍 ${label ? label + ' ' : ''}(${l.latitude}, ${l.longitude})` };
  }
  if (type === 'button') return { type, body: msg.button?.text || msg.button?.payload || '' };
  if (type === 'interactive') {
    const i = msg.interactive || {};
    return { type, body: i.button_reply?.title || i.list_reply?.title || '[Interactive reply]' };
  }
  if (type === 'reaction') return { type, body: `Reacted ${msg.reaction?.emoji || ''} to a message`.trim() };
  if (type === 'contacts') {
    const names = (msg.contacts || []).map((c) => c.name?.formatted_name).filter(Boolean);
    return { type, body: `Shared contact: ${names.join(', ') || 'unknown'}` };
  }
  return { type: 'unsupported', body: '[Message type not supported by WhatsApp Cloud API]' };
}

/**
 * Store an incoming message from a contact. Returns null for duplicates
 * (Meta retries webhooks), otherwise { contact, message, isNew }.
 * Messages are always stored, even when the workspace's plan has lapsed.
 */
export async function handleInbound(ws, { waId, profileName, msg }) {
  const ts = Math.min(now(), msg.timestamp ? Number(msg.timestamp) * 1000 : now());
  const stages = await getSetting(ws, 'stages');

  // Insert-or-update in one statement; xmax = 0 means the row was just inserted.
  const c = await get(
    `INSERT INTO contacts (workspace_id, wa_id, name, profile_name, stage, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (workspace_id, wa_id) DO UPDATE
       SET profile_name = COALESCE(EXCLUDED.profile_name, contacts.profile_name),
           name = COALESCE(contacts.name, EXCLUDED.profile_name)
     RETURNING *, (xmax = 0) AS inserted`,
    ws,
    waId,
    profileName || null,
    profileName || null,
    stages[0] || 'New',
    ts
  );

  // A reaction is shown on the message it belongs to, not as a message of its own: no unread
  // count and no automations. If we don't have that message, it is stored as a line of text below.
  const byWaId = (waMessageId) =>
    waMessageId ? get('SELECT id FROM messages WHERE workspace_id = ? AND contact_id = ? AND wa_message_id = ?', ws, c.id, waMessageId) : null;
  if (msg.type === 'reaction') {
    const target = await byWaId(msg.reaction?.message_id);
    if (target) {
      await run('UPDATE messages SET reaction_in = ? WHERE id = ?', msg.reaction.emoji || null, target.id);
      emit(ws, 'message:update', await messageRow(ws, target.id));
      return null;
    }
  }
  const replyTo = await byWaId(msg.context?.id);

  const p = parseIncoming(msg);
  const inserted = await get(
    `INSERT INTO messages (workspace_id, contact_id, direction, type, body, media_id, media_mime, filename, wa_message_id, reply_to_id, status, sender_type, created_at)
     VALUES (?, ?, 'in', ?, ?, ?, ?, ?, ?, ?, 'received', 'contact', ?)
     ON CONFLICT (workspace_id, wa_message_id) DO NOTHING RETURNING id`,
    ws,
    c.id,
    p.type,
    p.body,
    p.media_id,
    p.media_mime,
    p.filename,
    msg.id || null,
    replyTo?.id || null,
    ts
  );
  if (!inserted) return null; // duplicate delivery from Meta
  const isNew = c.inserted;
  if (isNew) await logEvent(ws, c.id, null, 'created', 'Contact started a conversation');

  await run(
    `UPDATE contacts SET last_inbound_at = ?, last_message_at = ?, last_message_preview = ?,
       unread = unread + 1, status = 'open', snoozed_until = NULL WHERE id = ?`,
    ts,
    ts,
    preview(p.body, p.type),
    c.id
  );
  if (c.status === 'closed') await logEvent(ws, c.id, null, 'reopened', 'Reopened: contact sent a new message');
  if (c.snoozed_until && c.snoozed_until > ts) await logEvent(ws, c.id, null, 'snooze', 'Snooze ended: contact sent a new message');
  if (!c.waiting_since) await startWaiting(ws, c.id, ts);

  const cancelled = await all(
    `UPDATE followups SET status = 'cancelled', error = 'Contact replied first'
     WHERE workspace_id = ? AND contact_id = ? AND status = 'pending' AND cancel_on_reply RETURNING id`,
    ws,
    c.id
  );
  if (cancelled.length) {
    for (const f of cancelled) emit(ws, 'followup:update', await followupRow(ws, f.id));
    const n = cancelled.length;
    await logEvent(ws, c.id, null, 'followup_cancelled', `${n} pending follow-up${n > 1 ? 's' : ''} cancelled: contact replied`);
  }

  const message = await messageRow(ws, inserted.id);
  emit(ws, 'message:new', message);
  const contact = await pushContact(ws, c.id);
  return { contact, message, isNew };
}
