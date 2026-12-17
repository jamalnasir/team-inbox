// Response-time target ("SLA"): how long a contact may wait for a reply from the team.
// A contact starts waiting with their first unanswered message (contacts.waiting_since) and
// stops when a team member replies or the conversation is closed. Automatic replies don't count.
// contacts.sla_due_at is when the wait goes over the target; a background check then flags the
// conversation and, if the workspace chose so, hands it to someone else.
import { get, all, run, getSetting } from './db.js';
import { now } from './util.js';
import { emit } from './realtime.js';
import { workspaceAccess } from './billing.js';
import { isWithinBusinessHours } from './automation.js';
import { logEvent, pushContact, contactName } from './messaging.js';

const MINUTE = 60_000;
const MAX_LOOKAHEAD = 14 * 24 * 60; // minutes

/**
 * The moment `minutes` of waiting have passed since `from`. With `businessOnly`, only minutes
 * inside business hours count, so a message at night is due some time after opening.
 * Returns null when the target can't be reached (no working days).
 */
export function dueAt(bh, from, minutes, businessOnly) {
  if (!businessOnly) return from + minutes * MINUTE;
  let counted = 0;
  for (let i = 0; i < MAX_LOOKAHEAD; i++) {
    if (isWithinBusinessHours(bh, new Date(from + i * MINUTE)) && ++counted >= minutes) return from + (i + 1) * MINUTE;
  }
  return null;
}

async function slaSettings(ws) {
  return {
    minutes: Number(await getSetting(ws, 'sla_minutes')) || 0,
    businessOnly: !!(await getSetting(ws, 'sla_business_hours')),
    bh: await getSetting(ws, 'business_hours'),
  };
}

/** A contact's message is now waiting for an answer (called when no earlier message was waiting). */
export async function startWaiting(ws, contactId, since) {
  const s = await slaSettings(ws);
  const due = s.minutes > 0 ? dueAt(s.bh, since, s.minutes, s.businessOnly) : null;
  await run('UPDATE contacts SET waiting_since = ?, sla_due_at = ?, sla_alerted_at = NULL WHERE id = ?', since, due, contactId);
}

/** SQL fragment that ends the wait, for use in UPDATE contacts statements. */
export const CLEAR_WAITING = 'waiting_since = NULL, sla_due_at = NULL, sla_alerted_at = NULL';

/** Snoozed conversations whose time has come go back into the inbox, and their owner is told. */
export async function wakeSnoozed() {
  const due = await all('UPDATE contacts SET snoozed_until = NULL WHERE snoozed_until IS NOT NULL AND snoozed_until <= ? RETURNING *', now());
  for (const c of due) {
    await logEvent(c.workspace_id, c.id, null, 'snooze', 'Snooze ended');
    await pushContact(c.workspace_id, c.id);
    emit(c.workspace_id, 'snooze:ended', { contact_id: c.id, name: contactName(c), assigned_to: c.assigned_to });
  }
}

/** After the target or the business hours change: work out every waiting contact's due time again. */
export async function recomputeSla(ws) {
  const s = await slaSettings(ws);
  for (const c of await all("SELECT id, waiting_since, sla_due_at, sla_alerted_at FROM contacts WHERE workspace_id = ? AND status = 'open' AND waiting_since IS NOT NULL", ws)) {
    const due = s.minutes > 0 ? dueAt(s.bh, c.waiting_since, s.minutes, s.businessOnly) : null;
    if (due === c.sla_due_at) continue;
    // Not overdue any more under the new target: it may be flagged again later.
    const alerted = due && due <= now() ? c.sla_alerted_at : null;
    await run('UPDATE contacts SET sla_due_at = ?, sla_alerted_at = ? WHERE id = ?', due, alerted, c.id);
    await pushContact(ws, c.id);
  }
}

async function escalate(c) {
  const ws = c.workspace_id;
  if (!(await workspaceAccess(ws)).ok) return; // plan lapsed: no automation
  const minutes = Number(await getSetting(ws, 'sla_minutes')) || 0;
  const mode = await getSetting(ws, 'sla_escalation');
  await logEvent(ws, c.id, null, 'sla', `Waiting longer than the ${minutes}-minute response target`);
  if (mode === 'queue' && c.assigned_to) {
    await run('UPDATE contacts SET assigned_to = NULL WHERE id = ?', c.id);
    await logEvent(ws, c.id, null, 'assigned', 'Returned to the unassigned queue (response target missed)');
  } else if (mode === 'user') {
    const u = await get('SELECT id, name FROM users WHERE workspace_id = ? AND id = ? AND active', ws, await getSetting(ws, 'sla_escalate_to'));
    if (u && u.id !== c.assigned_to) {
      await run('UPDATE contacts SET assigned_to = ? WHERE id = ?', u.id, c.id);
      await logEvent(ws, c.id, null, 'assigned', `Assigned to ${u.name} (response target missed)`);
    }
  }
  const fresh = await pushContact(ws, c.id);
  emit(ws, 'sla:overdue', { contact_id: c.id, name: contactName(c), minutes, assigned_to: fresh?.assigned_to ?? null });
}

let running = false;

async function runSlaCheck() {
  if (running) return;
  running = true;
  try {
    await wakeSnoozed();
    // Claiming with SKIP LOCKED means several app instances never flag the same chat twice.
    const overdue = await all(
      `UPDATE contacts SET sla_alerted_at = ?
       WHERE id IN (
         SELECT id FROM contacts WHERE status = 'open' AND sla_due_at <= ? AND sla_alerted_at IS NULL AND snoozed_until IS NULL
         ORDER BY sla_due_at LIMIT 100 FOR UPDATE SKIP LOCKED
       ) RETURNING *`,
      now(),
      now()
    );
    for (const c of overdue) await escalate(c).catch((e) => console.error(`[sla] contact ${c.id}:`, e.message));
  } catch (e) {
    console.error('[sla]', e);
  } finally {
    running = false;
  }
}

export function startSla() {
  runSlaCheck();
  setInterval(runSlaCheck, 30_000).unref();
}
