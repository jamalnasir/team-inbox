// Auto-assignment, auto-replies (welcome, after-hours, keyword rules) and scheduled follow-ups, per workspace.
import { get, all, run, getSetting, setSetting } from './db.js';
import { emit } from './realtime.js';
import { workspaceAccess } from './billing.js';
import { now, httpError } from './util.js';
import { sendMessage, logEvent, getContact, pushContact, fillPlaceholders, followupRow } from './messaging.js';
import { ASSIGNEE_ROLES } from './auth.js';

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const AFTER_HOURS_THROTTLE_MS = 12 * 60 * 60 * 1000;

// ---------- business hours ----------

const toMinutes = (hhmm) => {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + (m || 0);
};

export function isWithinBusinessHours(bh, date = new Date()) {
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone: bh.timezone || 'UTC',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
  } catch {
    return true; // invalid timezone: never claim we're closed
  }
  const pick = (t) => parts.find((p) => p.type === t)?.value;
  const day = DAY_NAMES.indexOf(pick('weekday'));
  const mins = Number(pick('hour')) * 60 + Number(pick('minute'));
  if (!bh.days?.includes(day)) return false;
  const start = toMinutes(bh.start);
  const end = toMinutes(bh.end);
  return end > start ? mins >= start && mins < end : mins >= start || mins < end; // overnight shifts
}

export function hoursLabel(bh) {
  const days = [...(bh.days || [])].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((d) => DAY_NAMES[d]);
  return `${days.join(', ')} ${bh.start}–${bh.end} (${bh.timezone})`;
}

export function validateBusinessHours(bh) {
  if (!bh || typeof bh !== 'object') throw httpError(400, 'Business hours are invalid');
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: bh.timezone });
  } catch {
    throw httpError(400, `Unknown timezone "${bh.timezone}"`);
  }
  const time = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (!time.test(bh.start) || !time.test(bh.end)) throw httpError(400, 'Use HH:MM for opening and closing time');
  const days = Array.isArray(bh.days) ? [...new Set(bh.days.map(Number))].filter((d) => d >= 0 && d <= 6) : [];
  return { timezone: bh.timezone, days, start: bh.start, end: bh.end };
}

// ---------- assignment ----------

export async function autoAssign(ws, contactId) {
  const mode = await getSetting(ws, 'auto_assign');
  if (mode === 'off') return;
  let pool = await all('SELECT id, name FROM users WHERE workspace_id = ? AND active AND invited_at IS NULL AND role = ANY(?) ORDER BY id', ws, ASSIGNEE_ROLES);
  if (!pool.length) pool = await all('SELECT id, name FROM users WHERE workspace_id = ? AND active AND invited_at IS NULL ORDER BY id', ws);
  if (!pool.length) return;

  let next;
  if (mode === 'least_busy') {
    const load = new Map(
      (
        await all(
          "SELECT assigned_to AS id, COUNT(*) AS n FROM contacts WHERE workspace_id = ? AND status = 'open' AND assigned_to IS NOT NULL GROUP BY assigned_to",
          ws
        )
      ).map((r) => [r.id, r.n])
    );
    next = pool.reduce((best, u) => ((load.get(u.id) || 0) < (load.get(best.id) || 0) ? u : best), pool[0]);
  } else {
    const last = await getSetting(ws, 'rr_last_user_id', 0);
    next = pool.find((u) => u.id > last) || pool[0];
    await setSetting(ws, 'rr_last_user_id', next.id);
  }
  const { changes } = await run(
    'UPDATE contacts SET assigned_to = ? WHERE workspace_id = ? AND id = ? AND assigned_to IS NULL',
    next.id,
    ws,
    contactId
  );
  if (changes) await logEvent(ws, contactId, null, 'assigned', `Auto-assigned to ${next.name}`);
}

// ---------- auto-replies ----------

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The first active message rule that fits: its keywords (if it has any) and every one of its conditions.
 * `contact` is the contact as it was before this message's rule ran; `inHours` is whether the
 * business is open right now.
 */
async function matchMessageRule(ws, text, { contact, isNew, inHours }) {
  const t = String(text || '').trim().toLowerCase();
  for (const rule of await all("SELECT * FROM rules WHERE workspace_id = ? AND kind = 'keyword' AND active ORDER BY id", ws)) {
    const cond = rule.conditions || {};
    if (cond.when === 'first' && !isNew) continue;
    if (cond.hours === 'inside' && !inHours) continue;
    if (cond.hours === 'outside' && inHours) continue;
    if (cond.stage && contact.stage !== cond.stage) continue;
    if (cond.tag && !contact.tags.includes(cond.tag)) continue;
    const words = String(rule.keywords || '')
      .split(',')
      .map((w) => w.trim().toLowerCase())
      .filter(Boolean);
    if (!words.length) return rule; // no keywords: the conditions alone decide
    const hit = words.some((w) =>
      rule.match_type === 'exact' ? t === w : new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(w)}($|[^\\p{L}\\p{N}])`, 'iu').test(t)
    );
    if (t && hit) return rule;
  }
  return null;
}

/** The team member a rule assigns to, if they are still an active member of the workspace. */
const ruleAssignee = (ws, rule) =>
  rule?.assign_to ? get('SELECT id, name FROM users WHERE workspace_id = ? AND id = ? AND active', ws, rule.assign_to) : null;

async function applyRule(ws, rule, contactId) {
  const c = await getContact(ws, contactId);
  if (rule.set_stage && rule.set_stage !== c.stage && (await getSetting(ws, 'stages')).includes(rule.set_stage)) {
    await run('UPDATE contacts SET stage = ? WHERE id = ?', rule.set_stage, contactId);
    await logEvent(ws, contactId, null, 'stage', `Stage: ${c.stage} → ${rule.set_stage} (rule "${rule.name}")`);
  }
  if (rule.add_tag && !c.tags.includes(rule.add_tag)) {
    await run('UPDATE contacts SET tags = ?::jsonb WHERE id = ?', JSON.stringify([...c.tags, rule.add_tag]), contactId);
    await logEvent(ws, contactId, null, 'tags', `Tag added: ${rule.add_tag} (rule "${rule.name}")`);
  }
  const assignee = await ruleAssignee(ws, rule);
  if (assignee && assignee.id !== c.assigned_to) {
    await run('UPDATE contacts SET assigned_to = ? WHERE id = ?', assignee.id, contactId);
    await logEvent(ws, contactId, null, 'assigned', `Assigned to ${assignee.name} (rule "${rule.name}")`);
  }
  await pushContact(ws, contactId);
  if (rule.reply_text) {
    const text = await fillPlaceholders(ws, rule.reply_text, await getContact(ws, contactId));
    await sendMessage(ws, { contactId, text, senderType: 'automation' });
    await logEvent(ws, contactId, null, 'automation', `Auto-reply sent by rule "${rule.name}"`);
    return true;
  }
  return false;
}

/** Runs after every new incoming message. At most one auto-reply per message. */
export async function onInbound(ws, { contact, message, isNew }) {
  try {
    if (!(await workspaceAccess(ws)).ok) return; // plan lapsed: store messages, but no automation
    const s = {
      welcome_enabled: await getSetting(ws, 'welcome_enabled'),
      welcome_text: await getSetting(ws, 'welcome_text'),
      after_hours_enabled: await getSetting(ws, 'after_hours_enabled'),
      after_hours_text: await getSetting(ws, 'after_hours_text'),
      business_hours: await getSetting(ws, 'business_hours'),
    };

    let replied = false;
    const rule = await matchMessageRule(ws, message.body, { contact, isNew, inHours: isWithinBusinessHours(s.business_hours) });
    // A rule that assigns the conversation takes the place of auto-assignment.
    if (isNew && !(await ruleAssignee(ws, rule))) await autoAssign(ws, contact.id);
    if (rule) replied = await applyRule(ws, rule, contact.id);

    const c = await getContact(ws, contact.id);
    const offHours = s.after_hours_enabled && !isWithinBusinessHours(s.business_hours);
    if (!replied && offHours && s.after_hours_text && (!c.after_hours_sent_at || now() - c.after_hours_sent_at > AFTER_HOURS_THROTTLE_MS)) {
      const text = await fillPlaceholders(ws, s.after_hours_text, c, { hours: hoursLabel(s.business_hours) });
      await sendMessage(ws, { contactId: c.id, text, senderType: 'automation' });
      await run('UPDATE contacts SET after_hours_sent_at = ? WHERE id = ?', now(), c.id);
      await logEvent(ws, c.id, null, 'automation', 'After-hours auto-reply sent');
      replied = true;
    }
    if (!replied && isNew && s.welcome_enabled && s.welcome_text) {
      await sendMessage(ws, { contactId: c.id, text: await fillPlaceholders(ws, s.welcome_text, c), senderType: 'automation' });
      await logEvent(ws, c.id, null, 'automation', 'Welcome message sent');
    }
  } catch (e) {
    console.error(`[automation] ws ${ws} inbound handling failed:`, e);
  }
}

// ---------- follow-ups ----------

/** After a team member writes, (re)queue the workspace's "no reply" nudges for this contact. */
export async function scheduleNoReplyFollowups(ws, contactId) {
  const superseded = await all(
    `UPDATE followups SET status = 'cancelled', error = 'Replaced by a newer follow-up'
     WHERE workspace_id = ? AND contact_id = ? AND status = 'pending' AND rule_id IS NOT NULL RETURNING id`,
    ws,
    contactId
  );
  for (const f of superseded) emit(ws, 'followup:update', await followupRow(ws, f.id));

  for (const rule of await all("SELECT * FROM rules WHERE workspace_id = ? AND kind = 'no_reply' AND active", ws)) {
    const { id } = await get(
      `INSERT INTO followups (workspace_id, contact_id, rule_id, send_at, kind, body, template_id, template_params, cancel_on_reply, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?::jsonb, TRUE, ?) RETURNING id`,
      ws,
      contactId,
      rule.id,
      now() + Number(rule.delay_hours || 24) * 3600_000,
      rule.template_id ? 'template' : 'text',
      rule.reply_text,
      rule.template_id,
      JSON.stringify(rule.template_params || []),
      now()
    );
    emit(ws, 'followup:update', await followupRow(ws, id));
  }
}

async function sendFollowup(f) {
  const ws = f.workspace_id;
  try {
    const c = await getContact(ws, f.contact_id);
    if (!c) throw new Error('Conversation no longer exists');
    let msg;
    if (f.kind === 'template') {
      const t = await get('SELECT * FROM templates WHERE workspace_id = ? AND id = ?', ws, f.template_id);
      if (!t) throw new Error('The template was deleted');
      const params = [];
      for (const p of f.template_params || []) params.push(await fillPlaceholders(ws, p, c));
      msg = await sendMessage(ws, { contactId: c.id, kind: 'template', template: t, params, userId: f.created_by, senderType: 'automation' });
    } else {
      msg = await sendMessage(ws, { contactId: c.id, text: await fillPlaceholders(ws, f.body, c), userId: f.created_by, senderType: 'automation' });
    }
    if (msg.status === 'failed') throw new Error(msg.error || 'Not delivered');
    await run("UPDATE followups SET status = 'sent', message_id = ? WHERE id = ?", msg.id, f.id);
    await logEvent(ws, c.id, null, 'followup_sent', 'Follow-up sent');
  } catch (e) {
    await run("UPDATE followups SET status = 'failed', error = ? WHERE id = ?", e.message, f.id);
    if (await get('SELECT id FROM contacts WHERE id = ?', f.contact_id)) {
      await logEvent(ws, f.contact_id, null, 'followup_failed', `Follow-up failed: ${e.message}`).catch(() => {});
    }
  }
  emit(ws, 'followup:update', await followupRow(ws, f.id));
}

let running = false;

async function runDueFollowups() {
  if (running) return;
  running = true;
  try {
    // SKIP LOCKED lets several app instances share the queue without double-sending.
    const due = await all(
      `UPDATE followups SET status = 'sending'
       WHERE id IN (
         SELECT id FROM followups WHERE status = 'pending' AND send_at <= ?
         ORDER BY send_at LIMIT 50 FOR UPDATE SKIP LOCKED
       ) RETURNING *`,
      now()
    );
    for (const f of due) await sendFollowup(f);
  } catch (e) {
    console.error('[scheduler]', e);
  } finally {
    running = false;
  }
}

export async function startScheduler() {
  // Follow-ups stuck in "sending" for 10+ minutes (crash mid-send) go back to the queue.
  await run("UPDATE followups SET status = 'pending' WHERE status = 'sending' AND send_at < ?", now() - 10 * 60_000);
  runDueFollowups();
  setInterval(runDueFollowups, 15_000).unref();
}
