// Broadcasts: one approved template sent to many contacts, in the background.
// Recipients are fixed when the broadcast is created; a worker then sends them in small
// batches so a large audience never blocks a request or bursts past WhatsApp's rate limits.
import { get, all, run, tx } from './db.js';
import { now, httpError } from './util.js';
import { sendMessage, getContact, fillPlaceholders } from './messaging.js';

/** Contacts carrying this tag never receive a broadcast. */
export const OPT_OUT_TAG = 'opt-out';
export const MAX_AUDIENCE = 10_000;
const BATCH = 20;
const TICK_MS = 2000;

/** WHERE clause and parameters for an audience: everyone, or narrowed by stage and/or tag. */
function audience(ws, { stage, tag }) {
  const where = ['c.workspace_id = ?'];
  const p = [ws];
  if (stage) {
    where.push('c.stage = ?');
    p.push(stage);
  }
  if (tag) {
    where.push('c.tags @> ?::jsonb');
    p.push(JSON.stringify([tag]));
  }
  return { where: where.join(' AND '), p };
}
const optedOut = `c.tags @> '${JSON.stringify([OPT_OUT_TAG])}'::jsonb`;

/** How many contacts a filter reaches, and how many it leaves out because they opted out. */
export async function previewAudience(ws, filter) {
  const { where, p } = audience(ws, filter);
  return get(
    `SELECT COUNT(*) FILTER (WHERE NOT ${optedOut})::int AS count, COUNT(*) FILTER (WHERE ${optedOut})::int AS opted_out FROM contacts c WHERE ${where}`,
    ...p
  );
}

export async function createBroadcast(ws, { name, template, params, filter, userId }) {
  const { count } = await previewAudience(ws, filter);
  if (!count) throw httpError(400, 'No contacts match this audience');
  if (count > MAX_AUDIENCE) throw httpError(400, `A broadcast can reach up to ${MAX_AUDIENCE} contacts. Narrow the audience by stage or tag.`);
  const { where, p } = audience(ws, filter);
  const id = await tx(async (db) => {
    const b = await db.get(
      `INSERT INTO broadcasts (workspace_id, name, template_id, template_name, params, filter, status, created_by, created_at)
       VALUES (?, ?, ?, ?, ?::jsonb, ?::jsonb, 'sending', ?, ?) RETURNING id`,
      ws,
      name,
      template.id,
      template.name,
      JSON.stringify(params),
      JSON.stringify(filter),
      userId,
      now()
    );
    await db.run(
      `INSERT INTO broadcast_recipients (broadcast_id, workspace_id, contact_id)
       SELECT ?, c.workspace_id, c.id FROM contacts c WHERE ${where} AND NOT ${optedOut}`,
      b.id,
      ...p
    );
    return b.id;
  });
  setTimeout(runBroadcasts, 0);
  return broadcastRow(ws, id);
}

const STATS = `
  SELECT b.*, u.name AS created_by_name,
    COUNT(r.id)::int AS total,
    COUNT(r.id) FILTER (WHERE r.status IN ('pending', 'sending'))::int AS queued,
    COUNT(r.id) FILTER (WHERE r.status = 'sent' AND m.status IS DISTINCT FROM 'failed')::int AS sent,
    COUNT(r.id) FILTER (WHERE m.status IN ('delivered', 'read'))::int AS delivered,
    COUNT(r.id) FILTER (WHERE m.status = 'read')::int AS read,
    COUNT(r.id) FILTER (WHERE r.status = 'failed' OR m.status = 'failed')::int AS failed,
    COUNT(r.id) FILTER (WHERE r.status = 'cancelled')::int AS cancelled,
    COUNT(r.id) FILTER (WHERE r.status = 'sent' AND EXISTS (
      SELECT 1 FROM messages i WHERE i.contact_id = r.contact_id AND i.direction = 'in' AND i.created_at > r.sent_at
    ))::int AS replied
  FROM broadcasts b
  LEFT JOIN users u ON u.id = b.created_by
  LEFT JOIN broadcast_recipients r ON r.broadcast_id = b.id
  LEFT JOIN messages m ON m.id = r.message_id
  WHERE b.workspace_id = ?`;

export const listBroadcasts = (ws) => all(`${STATS} GROUP BY b.id, u.name ORDER BY b.created_at DESC LIMIT 50`, ws);
export const broadcastRow = (ws, id) => get(`${STATS} AND b.id = ? GROUP BY b.id, u.name`, ws, id);

/** The most common reasons recipients failed, for the detail view. */
export const broadcastErrors = (ws, id) =>
  all(
    `SELECT COALESCE(r.error, m.error, 'Not delivered') AS reason, COUNT(*)::int AS n
     FROM broadcast_recipients r LEFT JOIN messages m ON m.id = r.message_id
     WHERE r.workspace_id = ? AND r.broadcast_id = ? AND (r.status = 'failed' OR m.status = 'failed')
     GROUP BY 1 ORDER BY n DESC LIMIT 5`,
    ws,
    id
  );

/** Stop a broadcast: whoever has not been sent to yet is left out. */
export async function cancelBroadcast(ws, id) {
  const b = await get("UPDATE broadcasts SET status = 'cancelled', finished_at = ? WHERE workspace_id = ? AND id = ? AND status = 'sending' RETURNING id", now(), ws, id);
  if (!b) throw httpError(400, 'This broadcast has already finished');
  await run("UPDATE broadcast_recipients SET status = 'cancelled' WHERE broadcast_id = ? AND status = 'pending'", id);
  return broadcastRow(ws, id);
}

async function sendOne(r, cache) {
  try {
    const b = (cache[r.broadcast_id] ||= await get('SELECT * FROM broadcasts WHERE id = ?', r.broadcast_id));
    const t = (cache[`t${b.template_id}`] ||= await get('SELECT * FROM templates WHERE workspace_id = ? AND id = ?', b.workspace_id, b.template_id));
    if (!t) throw new Error('The template was deleted');
    const c = await getContact(b.workspace_id, r.contact_id);
    if (!c) throw new Error('Contact no longer exists');
    if (c.tags.includes(OPT_OUT_TAG)) throw new Error('Opted out');
    const params = [];
    for (const p of b.params || []) params.push(await fillPlaceholders(b.workspace_id, p, c));
    const msg = await sendMessage(b.workspace_id, { contactId: c.id, kind: 'template', template: t, params, userId: b.created_by, senderType: 'automation' });
    await run(
      'UPDATE broadcast_recipients SET status = ?, message_id = ?, error = ?, sent_at = ? WHERE id = ?',
      msg.status === 'failed' ? 'failed' : 'sent',
      msg.id,
      msg.status === 'failed' ? msg.error || 'Not delivered' : null,
      now(),
      r.id
    );
  } catch (e) {
    await run("UPDATE broadcast_recipients SET status = 'failed', error = ?, sent_at = ? WHERE id = ?", String(e.message).slice(0, 300), now(), r.id);
  }
}

let running = false;

async function runBroadcasts() {
  if (running) return;
  running = true;
  try {
    for (;;) {
      // SKIP LOCKED lets several app instances share the queue without double-sending.
      const batch = await all(
        `UPDATE broadcast_recipients SET status = 'sending', claimed_at = ?
         WHERE id IN (
           SELECT r.id FROM broadcast_recipients r JOIN broadcasts b ON b.id = r.broadcast_id
           WHERE r.status = 'pending' AND b.status = 'sending'
           ORDER BY r.id LIMIT ${BATCH} FOR UPDATE OF r SKIP LOCKED
         ) RETURNING *`,
        now()
      );
      const cache = {};
      for (const r of batch) await sendOne(r, cache);
      await run(
        `UPDATE broadcasts b SET status = 'done', finished_at = ? WHERE b.status = 'sending'
           AND NOT EXISTS (SELECT 1 FROM broadcast_recipients r WHERE r.broadcast_id = b.id AND r.status IN ('pending', 'sending'))`,
        now()
      );
      if (batch.length < BATCH) break;
      // A short pause between batches keeps the pace around 10 messages a second.
      await new Promise((r) => setTimeout(r, TICK_MS));
    }
  } catch (e) {
    console.error('[broadcasts]', e);
  } finally {
    running = false;
  }
}

export async function startBroadcasts() {
  // A recipient stuck in "sending" (the app stopped mid-send) may or may not have received the
  // message. It is marked failed rather than sent again, so nobody gets a broadcast twice.
  await run(
    "UPDATE broadcast_recipients SET status = 'failed', error = 'Interrupted: the server restarted while sending' WHERE status = 'sending' AND claimed_at < ?",
    now() - 10 * 60_000
  );
  runBroadcasts();
  setInterval(runBroadcasts, 15_000).unref();
}
