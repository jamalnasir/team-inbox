import crypto from 'node:crypto';
import express from 'express';
import { get, all, run, getSetting, setSetting, getPublicSettings, DEFAULT_SETTINGS } from './db.js';
import {
  DEMO_ACCOUNTS,
  demoLoginsEnabled,
  requireAuth,
  requirePerm,
  requireSuperadmin,
  can,
  canSeeContact,
  ASSIGNABLE_ROLES,
  publicRoles,
  signToken,
  publicUser,
  hashPassword,
  checkPassword,
  createWorkspace,
  createLinkToken,
  findLinkToken,
  consumeLinkToken,
} from './auth.js';
import { emit, disconnect } from './realtime.js';
import { mailMode, sendPasswordReset, sendInvite } from './email.js';
import { parseCsv, toCsv, unguard } from './csv.js';
import { recomputeSla, CLEAR_WAITING } from './sla.js';
import { WEBHOOK_EVENTS, createApiKey, listApiKeys, listWebhooks, createWebhook, checkWebhookUrl, testWebhook, forget as forgetWebhooks } from './integrations.js';
import { OPT_OUT_TAG, previewAudience, createBroadcast, listBroadcasts, broadcastErrors, cancelBroadcast } from './broadcasts.js';
import * as wa from './whatsapp.js';
import {
  requireAccess,
  workspaceAccess,
  billingEnabled,
  billingSummary,
  createCheckout,
  createPortal,
  syncSeats,
  listWorkspacesForPlatform,
} from './billing.js';
import { now, httpError, str, toId, templateParamCount, normalizePhone } from './util.js';
import { getContact, serializeContact, pushContact, logEvent, sendMessage, noteRow, followupRow, contactName, MAX_UPLOAD_BYTES, reactToMessage } from './messaging.js';
import { scheduleNoReplyFollowups, validateBusinessHours } from './automation.js';
import { processMessage } from './webhook.js';
import { seedWorkspace } from './seed.js';
import { INDUSTRIES, DEFAULT_INDUSTRY, publicIndustries } from './industries.js';

const r = express.Router();
const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const appUrl = (req) => (process.env.APP_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');

// ---------- simple in-memory rate limiting ----------

function limiter(max, windowMs) {
  const hits = new Map();
  return (key) => {
    const t = now();
    const h = hits.get(key);
    if (!h || t - h.first > windowMs) {
      hits.set(key, { count: 1, first: t });
      return false;
    }
    h.count++;
    return h.count > max;
  };
}
const loginLimited = limiter(10, 15 * 60_000);
const forgotLimited = limiter(5, 60 * 60_000);
const signupLimited = limiter(5, 60 * 60_000);

// ---------- public ----------

r.get('/config', (req, res) => {
  res.json({
    signupEnabled: process.env.SIGNUP_ENABLED !== 'false',
    billingEnabled: billingEnabled(),
    trialDays: Number(process.env.TRIAL_DAYS || 14),
    appName: process.env.APP_NAME || 'Team Inbox',
    industries: publicIndustries(),
    roles: publicRoles(),
    demoAccounts: demoLoginsEnabled() ? DEMO_ACCOUNTS : [],
    // 'smtp': emails are sent. 'console': development, emails are printed in the server log. 'off': no email.
    mail: mailMode(),
  });
});

r.post(
  '/auth/login',
  ah(async (req, res) => {
    const email = str(req.body.email, 'Email', { required: true, max: 200 });
    if (loginLimited(`${req.ip}|${email.toLowerCase()}`)) throw httpError(429, 'Too many attempts. Try again in 15 minutes.');
    const u = await get('SELECT * FROM users WHERE lower(email) = lower(?)', email);
    if (!u || !u.active || !(await checkPassword(String(req.body.password || ''), u.password_hash))) {
      throw httpError(401, 'Wrong email or password');
    }
    res.json({ token: signToken(u), user: publicUser(u) });
  })
);

// Ask for a password reset link. The answer is the same whether or not the account exists.
r.post(
  '/auth/forgot',
  ah(async (req, res) => {
    if (mailMode() === 'off') throw httpError(503, 'Password reset by email is not set up here. Ask your workspace admin to reset your password.');
    const email = str(req.body.email, 'Email', { required: true, max: 200 });
    if (forgotLimited(req.ip) || forgotLimited(`e|${email.toLowerCase()}`)) throw httpError(429, 'Too many requests. Try again in an hour.');
    const u = await get('SELECT id, name, email FROM users WHERE lower(email) = lower(?) AND active', email);
    if (u) {
      const token = await createLinkToken(u.id, 'reset');
      // Not awaited into the response: a slow or failing mail server must not reveal which emails exist.
      sendPasswordReset({ to: u.email, name: u.name, url: `${appUrl(req)}/#reset/${token}` }).catch((e) => console.error('[email] reset failed:', e.message));
    }
    res.json({ ok: true });
  })
);

// What a reset or invite link is for, shown before the person chooses a password.
r.get(
  '/auth/link/:token',
  ah(async (req, res) => {
    if (loginLimited(`link|${req.ip}`)) throw httpError(429, 'Too many attempts. Try again in 15 minutes.');
    const link = await findLinkToken(req.params.token);
    if (!link) throw httpError(404, 'This link is no longer valid. It may have expired or been used already.');
    res.json({ kind: link.kind, name: link.user.name, email: link.user.email, workspace: link.workspace });
  })
);

// Use a reset or invite link: choose a password and sign in.
r.post(
  '/auth/link',
  ah(async (req, res) => {
    if (loginLimited(`link|${req.ip}`)) throw httpError(429, 'Too many attempts. Try again in 15 minutes.');
    const password = String(req.body.password || '');
    if (password.length < 8) throw httpError(400, 'Password must be at least 8 characters');
    const name = str(req.body.name, 'Name', { max: 80 });
    const u = await consumeLinkToken(str(req.body.token, 'Link', { required: true, max: 200 }), { password, name });
    if (!u) throw httpError(404, 'This link is no longer valid. It may have expired or been used already.');
    // Other sessions of this account are signed out; tell the team list about an accepted invite.
    disconnect({ ws: u.workspace_id, userId: u.id });
    emit(u.workspace_id, 'users:update', await listUsers(u.workspace_id));
    res.json({ token: signToken(u), user: publicUser(u) });
  })
);

r.post(
  '/auth/demo',
  ah(async (req, res) => {
    if (!demoLoginsEnabled()) throw httpError(404, 'Demo sign-in is off');
    const acct = DEMO_ACCOUNTS.find((a) => a.email === req.body.email);
    if (!acct) throw httpError(400, 'Unknown demo account');
    const u = await get('SELECT * FROM users WHERE lower(email) = lower(?)', acct.email);
    if (!u || !u.active) throw httpError(404, 'This demo account was removed or deactivated. Restart the server to recreate it.');
    res.json({ token: signToken(u), user: publicUser(u) });
  })
);

r.post(
  '/auth/signup',
  ah(async (req, res) => {
    if (process.env.SIGNUP_ENABLED === 'false') throw httpError(403, 'Sign-up is closed');
    if (signupLimited(req.ip)) throw httpError(429, 'Too many sign-ups from this network. Try again later.');
    const company = str(req.body.company, 'Company name', { required: true, max: 80 });
    const name = str(req.body.name, 'Your name', { required: true, max: 80 });
    const email = str(req.body.email, 'Email', { required: true, max: 200 });
    if (!/^\S+@\S+\.\S+$/.test(email)) throw httpError(400, 'Enter a valid email');
    const password = String(req.body.password || '');
    if (password.length < 8) throw httpError(400, 'Password must be at least 8 characters');
    if (await get('SELECT id FROM users WHERE lower(email) = lower(?)', email)) throw httpError(409, 'An account with this email already exists. Sign in instead.');
    const industry = INDUSTRIES[req.body.industry] ? req.body.industry : DEFAULT_INDUSTRY;
    const { workspace, user } = await createWorkspace({ company, name, email, password });
    await seedWorkspace(workspace.id, industry);
    res.json({ token: signToken(user), user: publicUser(user) });
  })
);

r.use(requireAuth);

// Requests made with an API key: a fair-use limit, and no access to account-level areas.
const apiKeyLimited = limiter(120, 60_000);
const KEY_OFF_LIMITS = /^\/(me|users|billing|api-keys|webhooks|integrations|whatsapp|platform)(\/|$)/;
r.use((req, res, next) => {
  if (!req.apiKeyId) return next();
  if (apiKeyLimited(`key|${req.apiKeyId}`)) return res.status(429).json({ error: 'Too many requests. An API key can make 120 requests a minute.' });
  if (KEY_OFF_LIMITS.test(req.path) && !(req.method === 'GET' && req.path === '/users')) {
    return res.status(403).json({ error: 'API keys cannot manage the team, billing, the WhatsApp connection or integrations. Sign in to do that.' });
  }
  next();
});

// ---------- available without an active plan ----------

const listUsers = async (ws) =>
  (await all('SELECT id, workspace_id, name, email, role, active, invited_at FROM users WHERE workspace_id = ? ORDER BY name', ws)).map(publicUser);

/**
 * Create an invite link for a team member and email it. Returns { email_sent, url }:
 * the link is only handed back when it was not emailed, so the admin can pass it on.
 */
async function invite(req, user) {
  const token = await createLinkToken(user.id, 'invite');
  const url = `${appUrl(req)}/#invite/${token}`;
  const w = await get('SELECT name FROM workspaces WHERE id = ?', req.ws);
  let sent = false;
  let error = null;
  try {
    sent = await sendInvite({ to: user.email, name: user.name, inviter: req.user.name, workspace: w.name, url });
  } catch (e) {
    console.error('[email] invite failed:', e.message);
    error = 'The invite email could not be sent.';
  }
  return sent ? { email_sent: true } : { email_sent: false, url, error };
}
const templatesList = (ws) => all('SELECT * FROM templates WHERE workspace_id = ? ORDER BY name, language', ws);
const cannedList = (ws) => all('SELECT * FROM canned WHERE workspace_id = ? ORDER BY title', ws);

async function connectionInfo(req) {
  const w = await get('SELECT webhook_key, webhook_verify_token FROM workspaces WHERE id = ?', req.ws);
  const account = await wa.publicAccount(req.ws);
  const admin = can(req.user, 'settings');
  return {
    connected: !!account,
    mock: !account,
    account,
    webhookUrl: admin ? `${appUrl(req)}/webhook/${w.webhook_key}` : null,
    verifyToken: admin ? w.webhook_verify_token : null,
  };
}

r.get(
  '/bootstrap',
  ah(async (req, res) => {
    const w = await get('SELECT id, name, status FROM workspaces WHERE id = ?', req.ws);
    res.json({
      user: req.user,
      workspace: { ...w, access: await workspaceAccess(req.ws) },
      users: await listUsers(req.ws),
      settings: await getPublicSettings(req.ws),
      templates: await templatesList(req.ws),
      canned: await cannedList(req.ws),
      whatsapp: await connectionInfo(req),
    });
  })
);

r.post(
  '/me/password',
  ah(async (req, res) => {
    const u = await get('SELECT * FROM users WHERE id = ?', req.user.id);
    if (!(await checkPassword(String(req.body.current || ''), u.password_hash))) throw httpError(400, 'Current password is wrong');
    const next = String(req.body.next || '');
    if (next.length < 8) throw httpError(400, 'New password must be at least 8 characters');
    await run('UPDATE users SET password_hash = ? WHERE id = ?', await hashPassword(next), u.id);
    res.json({ ok: true });
  })
);

r.get('/billing', requirePerm('billing'), ah(async (req, res) => res.json(await billingSummary(req.ws))));
r.post('/billing/checkout', requirePerm('billing'), ah(async (req, res) => res.json({ url: await createCheckout(req.ws, req.user, appUrl(req)) })));
r.post('/billing/portal', requirePerm('billing'), ah(async (req, res) => res.json({ url: await createPortal(req.ws, appUrl(req)) })));

// ---------- platform operator ----------

r.get('/platform/workspaces', requireSuperadmin, ah(async (req, res) => res.json(await listWorkspacesForPlatform())));

r.patch(
  '/platform/workspaces/:id',
  requireSuperadmin,
  ah(async (req, res) => {
    const id = toId(req.params.id);
    if (id === req.ws && req.body.status === 'suspended') throw httpError(400, "You can't suspend your own operator workspace");
    if ('status' in req.body) {
      if (!['active', 'suspended'].includes(req.body.status)) throw httpError(400, 'Unknown status');
      await run('UPDATE workspaces SET status = ? WHERE id = ?', req.body.status, id);
      if (req.body.status === 'suspended') disconnect({ ws: id });
    }
    if ('extend_trial_days' in req.body) {
      const days = Number(req.body.extend_trial_days);
      if (!(days > 0 && days <= 365)) throw httpError(400, 'Days must be between 1 and 365');
      await run('UPDATE workspaces SET trial_ends_at = GREATEST(COALESCE(trial_ends_at, 0), ?) + ? WHERE id = ?', now(), days * 86400_000, id);
    }
    res.json(await listWorkspacesForPlatform());
  })
);

// ---------- everything below needs an active trial or plan ----------

r.use(requireAccess);

// ----- WhatsApp connection -----

r.get('/whatsapp', requirePerm('settings'), ah(async (req, res) => res.json(await connectionInfo(req))));

r.put(
  '/whatsapp',
  requirePerm('settings'),
  ah(async (req, res) => {
    const phoneNumberId = str(req.body.phone_number_id, 'Phone number ID', { required: true, max: 40 });
    if (!/^\d+$/.test(phoneNumberId)) throw httpError(400, 'The Phone number ID is a long number from WhatsApp → API Setup (not the phone number itself)');
    const wabaId = str(req.body.waba_id, 'WhatsApp Business Account ID', { max: 40 });
    if (wabaId && !/^\d+$/.test(wabaId)) throw httpError(400, 'The WhatsApp Business Account ID should only contain digits');
    const existing = await wa.getAccount(req.ws);
    // Secrets may be left blank when editing: keep the stored ones.
    const token = str(req.body.access_token, 'Access token', { max: 1000 }) || existing?.token;
    const appSecret = str(req.body.app_secret, 'App secret', { max: 200 }) || existing?.appSecret;
    if (!token) throw httpError(400, 'Access token is required');
    if (!appSecret) throw httpError(400, 'App secret is required: it proves incoming webhooks really come from Meta');
    await wa.connectAccount(req.ws, { mode: 'byo', phoneNumberId, wabaId, token, appSecret });
    const info = await connectionInfo(req);
    emit(req.ws, 'whatsapp:update', { connected: true, mock: false, account: info.account });
    res.json(info);
  })
);

r.delete(
  '/whatsapp',
  requirePerm('settings'),
  ah(async (req, res) => {
    await wa.disconnectAccount(req.ws);
    emit(req.ws, 'whatsapp:update', { connected: false, mock: true, account: null });
    res.json(await connectionInfo(req));
  })
);

// ----- team -----

r.get('/users', ah(async (req, res) => res.json(await listUsers(req.ws))));

r.post(
  '/users',
  requirePerm('team'),
  ah(async (req, res) => {
    const name = str(req.body.name, 'Name', { required: true, max: 80 });
    const email = str(req.body.email, 'Email', { required: true, max: 200 });
    if (!/^\S+@\S+\.\S+$/.test(email)) throw httpError(400, 'Enter a valid email');
    // With a password the account is ready at once; without one the person gets an invite link
    // and chooses their own password.
    const password = String(req.body.password || '');
    const invited = !password;
    if (!invited && password.length < 8) throw httpError(400, 'Password must be at least 8 characters');
    const role = ASSIGNABLE_ROLES.includes(req.body.role) ? req.body.role : 'agent';
    if (await get('SELECT id FROM users WHERE lower(email) = lower(?)', email)) throw httpError(409, 'This email is already used by another account');
    const u = await get(
      'INSERT INTO users (workspace_id, name, email, password_hash, role, invited_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id, name, email',
      req.ws,
      name,
      email,
      // Nobody knows this password; the account opens with the invite link.
      await hashPassword(invited ? crypto.randomBytes(32).toString('hex') : password),
      role,
      invited ? now() : null,
      now()
    );
    await syncSeats(req.ws);
    const list = await listUsers(req.ws);
    emit(req.ws, 'users:update', list);
    res.json({ users: list, invite: invited ? await invite(req, u) : null });
  })
);

// Send the invite again with a fresh link; the earlier link stops working.
r.post(
  '/users/:id/invite',
  requirePerm('team'),
  ah(async (req, res) => {
    const u = await get('SELECT id, name, email, active, invited_at FROM users WHERE workspace_id = ? AND id = ?', req.ws, toId(req.params.id));
    if (!u) throw httpError(404, 'User not found');
    if (!u.invited_at) throw httpError(400, `${u.name} has already accepted the invite`);
    if (!u.active) throw httpError(400, 'Reactivate this person before inviting them again');
    res.json({ invite: await invite(req, u) });
  })
);

r.patch(
  '/users/:id',
  requirePerm('team'),
  ah(async (req, res) => {
    const id = toId(req.params.id);
    const u = await get('SELECT * FROM users WHERE workspace_id = ? AND id = ?', req.ws, id);
    if (!u) throw httpError(404, 'User not found');
    const b = req.body;
    if (u.role === 'owner' && (('role' in b && b.role !== 'owner') || b.active === false)) {
      throw httpError(400, "The workspace owner can't be demoted or deactivated");
    }
    if ('role' in b && u.role !== 'owner' && !ASSIGNABLE_ROLES.includes(b.role)) throw httpError(400, 'Unknown role');
    const role = u.role === 'owner' ? 'owner' : 'role' in b ? b.role : u.role;
    if (id === req.user.id && role !== u.role) throw httpError(400, "You can't change your own role");
    const active = 'active' in b ? !!b.active : u.active;
    if (id === req.user.id && !active) throw httpError(400, "You can't deactivate yourself");
    const name = 'name' in b ? str(b.name, 'Name', { required: true, max: 80 }) : u.name;
    await run('UPDATE users SET name = ?, role = ?, active = ? WHERE id = ?', name, role, active, id);
    if (b.password) {
      if (String(b.password).length < 8) throw httpError(400, 'Password must be at least 8 characters');
      // An admin-set password also settles a pending invite.
      await run('UPDATE users SET password_hash = ?, invited_at = NULL WHERE id = ?', await hashPassword(String(b.password)), id);
      await run("DELETE FROM auth_tokens WHERE user_id = ?", id);
    }
    if (u.active && !active) {
      // Hand their open conversations back to the team.
      const open = await all(
        "UPDATE contacts SET assigned_to = NULL WHERE workspace_id = ? AND assigned_to = ? AND status = 'open' RETURNING id",
        req.ws,
        id
      );
      for (const c of open) {
        await logEvent(req.ws, c.id, req.user.id, 'assigned', `Unassigned: ${u.name} was deactivated`);
        await pushContact(req.ws, c.id);
      }
      disconnect({ ws: req.ws, userId: id });
    }
    // New role: reconnect so live updates follow the new permissions.
    if (active && role !== u.role) disconnect({ ws: req.ws, userId: id });
    if (u.active !== active) await syncSeats(req.ws);
    const list = await listUsers(req.ws);
    emit(req.ws, 'users:update', list);
    res.json(list);
  })
);

// ----- conversations -----

// Lists are paged with a cursor "<timestamp>_<id>" pointing at the last row already shown.
const parseCursor = (v) => {
  const m = /^(\d{1,16})_(\d{1,16})$/.exec(String(v || ''));
  if (v && !m) throw httpError(400, 'Invalid cursor');
  return m ? [Number(m[1]), Number(m[2])] : null;
};
const pageSize = (v, def, max) => Math.min(max, Math.max(1, Number.parseInt(v, 10) || def));

/** One page of a conversation's messages, oldest first, ending just before `before`. */
async function messagePage(ws, contactId, before, limit) {
  const rows = await all(
    `SELECT m.*, u.name AS user_name FROM messages m LEFT JOIN users u ON u.id = m.user_id
     WHERE m.workspace_id = ? AND m.contact_id = ?${before ? ' AND (m.created_at, m.id) < (?::bigint, ?::bigint)' : ''}
     ORDER BY m.created_at DESC, m.id DESC LIMIT ${limit + 1}`,
    ws,
    contactId,
    ...(before || [])
  );
  const more = rows.length > limit;
  return { messages: rows.slice(0, limit).reverse(), more };
}

r.get(
  '/contacts',
  ah(async (req, res) => {
    const { filter = 'open', stage, tag, q } = req.query;
    const limit = pageSize(req.query.limit, 50, 500);
    const before = parseCursor(req.query.before);
    const where = ['c.workspace_id = ?'];
    const p = [req.ws];
    const limited = !can(req.user, 'inbox.all');
    if (limited) {
      where.push('(c.assigned_to IS NULL OR c.assigned_to = ?)');
      p.push(req.user.id);
    }
    // Snoozed conversations stay out of the working views until they wake up.
    const awake = `(c.snoozed_until IS NULL OR c.snoozed_until <= ${Number(now())})`;
    if (filter === 'open') where.push(`c.status = 'open' AND ${awake}`);
    else if (filter === 'mine') {
      where.push(`c.status = 'open' AND c.assigned_to = ? AND ${awake}`);
      p.push(req.user.id);
    } else if (filter === 'unassigned') where.push(`c.status = 'open' AND c.assigned_to IS NULL AND ${awake}`);
    else if (filter === 'snoozed') where.push(`c.status = 'open' AND NOT ${awake}`);
    else if (filter === 'closed') where.push("c.status = 'closed'");
    else if (filter === 'overdue') {
      where.push("c.status = 'open' AND c.sla_due_at <= ?");
      p.push(now());
    }
    if (stage) {
      where.push('c.stage = ?');
      p.push(String(stage));
    }
    if (tag) {
      where.push('c.tags @> ?::jsonb');
      p.push(JSON.stringify([String(tag)]));
    }
    const term = String(q || '').trim();
    if (term) {
      const like = `%${term.replace(/[\\%_]/g, (m) => '\\' + m)}%`;
      const ors = [
        'c.name ILIKE ?',
        'c.profile_name ILIKE ?',
        'EXISTS (SELECT 1 FROM messages m WHERE m.contact_id = c.id AND m.body ILIKE ?)',
        'EXISTS (SELECT 1 FROM notes n WHERE n.contact_id = c.id AND n.body ILIKE ?)',
        'EXISTS (SELECT 1 FROM jsonb_each_text(c.fields) f WHERE f.value ILIKE ?)',
      ];
      p.push(like, like, like, like, like);
      const digits = normalizePhone(term);
      if (digits.length >= 3) {
        ors.push('c.wa_id LIKE ?');
        p.push(`%${digits}%`);
      }
      where.push(`(${ors.join(' OR ')})`);
    }
    const sortKey = 'COALESCE(c.last_message_at, c.created_at)';
    const rows = await all(
      `SELECT c.*, u.name AS assignee_name FROM contacts c LEFT JOIN users u ON u.id = c.assigned_to
       WHERE ${where.join(' AND ')}${before ? ` AND (${sortKey}, c.id) < (?::bigint, ?::bigint)` : ''}
       ORDER BY ${sortKey} DESC, c.id DESC LIMIT ${limit + 1}`,
      ...p,
      ...(before || [])
    );
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const nextCursor = rows.length > limit ? `${last.last_message_at ?? last.created_at}_${last.id}` : null;
    const counts = await get(
      `SELECT COUNT(*) FILTER (WHERE status = 'open' AND ${awake}) AS open,
              COUNT(*) FILTER (WHERE status = 'open' AND assigned_to = ? AND ${awake}) AS mine,
              COUNT(*) FILTER (WHERE status = 'open' AND assigned_to IS NULL AND ${awake}) AS unassigned,
              COUNT(*) FILTER (WHERE status = 'open' AND NOT ${awake}) AS snoozed,
              COUNT(*) FILTER (WHERE status = 'closed') AS closed,
              COUNT(*) FILTER (WHERE status = 'open' AND sla_due_at <= ?) AS overdue,
              COUNT(*) AS "all"
       FROM contacts c WHERE workspace_id = ?${limited ? ' AND (assigned_to IS NULL OR assigned_to = ?)' : ''}`,
      req.user.id,
      now(),
      req.ws,
      ...(limited ? [req.user.id] : [])
    );
    res.json({ contacts: page.map(serializeContact), counts, next_cursor: nextCursor });
  })
);

async function findTemplate(ws, templateId) {
  const t = await get('SELECT * FROM templates WHERE workspace_id = ? AND id = ?', ws, toId(templateId, 'template'));
  if (!t) throw httpError(400, 'Template not found');
  return t;
}

function templateParams(t, params) {
  const n = templateParamCount(t.body);
  const list = Array.isArray(params) ? params.map((v) => String(v ?? '').trim()) : [];
  if (list.length < n || list.slice(0, n).some((v) => !v)) throw httpError(400, `Fill in all ${n} template variable(s)`);
  if (list.some((v) => v.length > 1000)) throw httpError(400, 'A template variable is too long');
  return list.slice(0, n);
}

/** The conversation, if it exists in this workspace and this user's role lets them see it. */
async function requireContact(req, id) {
  const c = await getContact(req.ws, id);
  if (!c || !canSeeContact(req.user, c)) throw httpError(404, 'Conversation not found');
  return c;
}

/** After a team member writes: clear unread, claim unassigned chats, queue "no reply" nudges. */
async function afterAgentSend(ws, contactId, user) {
  const c = await getContact(ws, contactId);
  await run('UPDATE contacts SET unread = 0 WHERE id = ?', contactId);
  if (!c.assigned_to) {
    await run('UPDATE contacts SET assigned_to = ? WHERE id = ?', user.id, contactId);
    await logEvent(ws, contactId, user.id, 'assigned', `Assigned to ${user.name} (replied first)`);
  }
  await scheduleNoReplyFollowups(ws, contactId);
  await pushContact(ws, contactId);
}

// ----- getting started -----

// Where a new workspace stands on the first steps. Each one is worked out from what exists,
// so it ticks itself off however the step was done.
r.get(
  '/onboarding',
  requirePerm('settings'),
  ah(async (req, res) => {
    const ws = req.ws;
    const has = async (sql, ...p) => !!(await get(sql, ws, ...p));
    res.json({
      dismissed: !!(await getSetting(ws, 'onboarding_dismissed', false)),
      steps: [
        { key: 'try', done: await has('SELECT 1 FROM contacts WHERE workspace_id = ? LIMIT 1') },
        { key: 'hours', done: await has("SELECT 1 FROM settings WHERE workspace_id = ? AND key = 'business_hours'") },
        { key: 'team', done: await has('SELECT 1 FROM users WHERE workspace_id = ? AND active AND id <> ? LIMIT 1', req.user.id) },
        { key: 'whatsapp', done: !!(await wa.getAccount(ws)) },
      ],
    });
  })
);

r.post(
  '/onboarding/dismiss',
  requirePerm('settings'),
  ah(async (req, res) => {
    await setSetting(req.ws, 'onboarding_dismissed', true);
    res.json({ ok: true });
  })
);

// ----- integrations: API keys and outgoing webhooks -----

r.get(
  '/integrations',
  requirePerm('integrations'),
  ah(async (req, res) => res.json({ api_keys: await listApiKeys(req.ws), webhooks: await listWebhooks(req.ws), events: WEBHOOK_EVENTS, api_url: `${appUrl(req)}/api` }))
);

// The key itself is only ever returned here, once.
r.post(
  '/api-keys',
  requirePerm('integrations'),
  ah(async (req, res) => {
    const name = str(req.body.name, 'Name', { required: true, max: 60 });
    if ((await listApiKeys(req.ws)).length >= 20) throw httpError(400, 'A workspace can have up to 20 API keys. Revoke one you no longer use.');
    res.json(await createApiKey(req.ws, req.user.id, name));
  })
);

r.delete(
  '/api-keys/:id',
  requirePerm('integrations'),
  ah(async (req, res) => {
    await run('DELETE FROM api_keys WHERE workspace_id = ? AND id = ?', req.ws, toId(req.params.id));
    res.json({ ok: true });
  })
);

async function webhookInput(b) {
  const url = await checkWebhookUrl(str(b.url, 'Address', { required: true, max: 500 }));
  const events = [...new Set(Array.isArray(b.events) ? b.events : [])].filter((e) => e in WEBHOOK_EVENTS);
  if (!events.length) throw httpError(400, 'Choose at least one event');
  return { url, events };
}

// The signing secret is only ever returned here, once.
r.post(
  '/webhooks',
  requirePerm('integrations'),
  ah(async (req, res) => {
    if ((await listWebhooks(req.ws)).length >= 10) throw httpError(400, 'A workspace can have up to 10 webhooks');
    res.json(await createWebhook(req.ws, await webhookInput(req.body)));
  })
);

r.put(
  '/webhooks/:id',
  requirePerm('integrations'),
  ah(async (req, res) => {
    const v = await webhookInput(req.body);
    // Saving also switches a webhook back on after it was turned off for failing.
    const row = await get(
      'UPDATE webhooks SET url = ?, events = ?::jsonb, active = ?, failures = 0 WHERE workspace_id = ? AND id = ? RETURNING id',
      v.url,
      JSON.stringify(v.events),
      req.body.active !== false,
      req.ws,
      toId(req.params.id)
    );
    if (!row) throw httpError(404, 'Webhook not found');
    forgetWebhooks(req.ws);
    res.json({ ok: true });
  })
);

r.delete(
  '/webhooks/:id',
  requirePerm('integrations'),
  ah(async (req, res) => {
    await run('DELETE FROM webhooks WHERE workspace_id = ? AND id = ?', req.ws, toId(req.params.id));
    forgetWebhooks(req.ws);
    res.json({ ok: true });
  })
);

r.post(
  '/webhooks/:id/test',
  requirePerm('integrations'),
  ah(async (req, res) => res.json(await testWebhook(req.ws, toId(req.params.id))))
);

// ----- broadcasts -----

const audienceFilter = (b) => ({ stage: str(b?.stage, 'Stage', { max: 40 }) || null, tag: str(b?.tag, 'Tag', { max: 40 }) || null });

r.get('/broadcasts', requirePerm('broadcasts'), ah(async (req, res) => res.json({ broadcasts: await listBroadcasts(req.ws), opt_out_tag: OPT_OUT_TAG })));

// How many contacts an audience reaches, before sending.
r.post('/broadcasts/preview', requirePerm('broadcasts'), ah(async (req, res) => res.json(await previewAudience(req.ws, audienceFilter(req.body)))));

r.post(
  '/broadcasts',
  requirePerm('broadcasts'),
  ah(async (req, res) => {
    const name = str(req.body.name, 'Name', { required: true, max: 80 });
    const template = await findTemplate(req.ws, req.body.template_id);
    const params = templateParams(template, req.body.params);
    res.json(await createBroadcast(req.ws, { name, template, params, filter: audienceFilter(req.body), userId: req.user.id }));
  })
);

r.get(
  '/broadcasts/:id/errors',
  requirePerm('broadcasts'),
  ah(async (req, res) => res.json(await broadcastErrors(req.ws, toId(req.params.id))))
);

r.post(
  '/broadcasts/:id/cancel',
  requirePerm('broadcasts'),
  ah(async (req, res) => res.json(await cancelBroadcast(req.ws, toId(req.params.id))))
);

// ----- contact fields, import and export -----

const slug = (label) => label.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30) || 'field';

// Define the workspace's contact fields. A field keeps its key when it is renamed, so values stay attached.
r.put(
  '/contact-fields',
  requirePerm('contacts.manage'),
  ah(async (req, res) => {
    if (!Array.isArray(req.body.fields)) throw httpError(400, 'Fields must be a list');
    if (req.body.fields.length > 20) throw httpError(400, 'A workspace can have up to 20 contact fields');
    const existing = new Set((await getSetting(req.ws, 'contact_fields')).map((f) => f.key));
    const out = [];
    for (const f of req.body.fields) {
      const label = str(f?.label, 'Field name', { required: true, max: 40 });
      if (out.some((o) => o.label.toLowerCase() === label.toLowerCase())) throw httpError(400, `Two fields are called "${label}"`);
      let key = existing.has(f.key) && !out.some((o) => o.key === f.key) ? f.key : slug(label);
      for (let n = 2; out.some((o) => o.key === key); n++) key = `${slug(label)}_${n}`;
      out.push({ key, label });
    }
    await setSetting(req.ws, 'contact_fields', out);
    const s = await getPublicSettings(req.ws);
    emit(req.ws, 'settings:update', s);
    res.json(s);
  })
);

// Download every contact as a spreadsheet.
r.get(
  '/contacts.csv',
  requirePerm('contacts.manage'),
  ah(async (req, res) => {
    const defs = await getSetting(req.ws, 'contact_fields');
    const rows = await all(
      `SELECT c.*, u.name AS assignee_name FROM contacts c LEFT JOIN users u ON u.id = c.assigned_to
       WHERE c.workspace_id = ? ORDER BY c.created_at, c.id`,
      req.ws
    );
    const iso = (t) => (t ? new Date(t).toISOString() : '');
    const csv = toCsv([
      ['Phone', 'Name', 'WhatsApp name', 'Stage', 'Tags', 'Status', 'Assigned to', 'First contact', 'Last message', ...defs.map((d) => d.label)],
      ...rows.map((c) => [
        c.wa_id,
        c.name,
        c.profile_name,
        c.stage,
        c.tags.join('; '),
        c.status,
        c.assignee_name,
        iso(c.created_at),
        iso(c.last_message_at),
        ...defs.map((d) => c.fields?.[d.key]),
      ]),
    ]);
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', 'attachment; filename="contacts.csv"');
    res.send(csv);
  })
);

// Import contacts from CSV text. Rows are matched to existing contacts by phone number.
// New contacts are added closed (no open conversation) and nothing is sent to them.
const IMPORT_MAX_ROWS = 5000;
const HEADER_ALIASES = {
  phone: ['phone', 'phone number', 'number', 'whatsapp', 'whatsapp number', 'mobile', 'wa_id'],
  name: ['name', 'full name', 'contact name'],
  stage: ['stage'],
  tags: ['tags', 'tag'],
};
r.post(
  '/contacts/import',
  requirePerm('contacts.manage'),
  ah(async (req, res) => {
    const rows = parseCsv(str(req.body.csv, 'CSV file', { required: true, max: 2_000_000 }));
    if (rows.length < 2) throw httpError(400, 'The file needs a header row and at least one contact');
    if (rows.length - 1 > IMPORT_MAX_ROWS) throw httpError(400, `A file can hold up to ${IMPORT_MAX_ROWS} contacts. Split it and import the parts one after another.`);
    const defs = await getSetting(req.ws, 'contact_fields');
    const stages = await getSetting(req.ws, 'stages');

    // Which column is what: built-in columns by their names, custom fields by label or key.
    const columns = rows[0].map((raw) => {
      const hd = raw.trim().toLowerCase();
      const builtin = Object.keys(HEADER_ALIASES).find((k) => HEADER_ALIASES[k].includes(hd));
      if (builtin) return { kind: builtin };
      const def = defs.find((d) => d.label.toLowerCase() === hd || d.key === hd);
      return def ? { kind: 'field', key: def.key } : { kind: 'ignored', header: raw.trim() };
    });
    if (!columns.some((c) => c.kind === 'phone')) throw httpError(400, 'The file needs a "Phone" column with the WhatsApp number including country code');

    const result = { created: 0, updated: 0, skipped: [], skipped_count: 0, unknown_stages: [], ignored_columns: columns.filter((c) => c.kind === 'ignored' && c.header).map((c) => c.header) };
    const skip = (line, reason) => {
      result.skipped_count++;
      if (result.skipped.length < 50) result.skipped.push({ line, reason });
    };
    const ts = now();
    for (let i = 1; i < rows.length; i++) {
      const rec = { fields: {} };
      columns.forEach((col, n) => {
        const v = unguard(rows[i][n]);
        if (col.kind === 'field') {
          if (v) rec.fields[col.key] = v.slice(0, 500);
        } else if (col.kind !== 'ignored') rec[col.kind] = v;
      });
      const waId = normalizePhone(rec.phone);
      if (waId.length < 8 || waId.length > 15) {
        skip(i + 1, rec.phone ? `"${rec.phone.slice(0, 30)}" is not a full phone number with country code` : 'No phone number');
        continue;
      }
      const name = (rec.name || '').slice(0, 120) || null;
      const tags = [...new Set((rec.tags || '').split(/[;,|]/).map((t) => t.trim().slice(0, 40)).filter(Boolean))].slice(0, 20);
      let stage = null;
      if (rec.stage) {
        stage = stages.find((s) => s.toLowerCase() === rec.stage.toLowerCase()) || null;
        if (!stage && !result.unknown_stages.includes(rec.stage) && result.unknown_stages.length < 20) result.unknown_stages.push(rec.stage);
      }
      const c = await get(
        `INSERT INTO contacts (workspace_id, wa_id, name, stage, tags, fields, status, created_at)
         VALUES (?, ?, ?, ?, ?::jsonb, ?::jsonb, 'closed', ?)
         ON CONFLICT (workspace_id, wa_id) DO UPDATE SET
           name = COALESCE(EXCLUDED.name, contacts.name),
           stage = COALESCE(?, contacts.stage),
           tags = (SELECT COALESCE(jsonb_agg(DISTINCT t), '[]'::jsonb) FROM jsonb_array_elements_text(contacts.tags || EXCLUDED.tags) t),
           fields = contacts.fields || EXCLUDED.fields
         RETURNING id, (xmax = 0) AS inserted`,
        req.ws,
        waId,
        name,
        stage || stages[0] || 'New',
        JSON.stringify(tags),
        JSON.stringify(rec.fields),
        ts,
        stage
      );
      if (c.inserted) {
        result.created++;
        await logEvent(req.ws, c.id, req.user.id, 'created', `Imported from a file by ${req.user.name}`);
      } else result.updated++;
    }
    res.json(result);
  })
);

// Start a conversation: business-initiated chats must open with an approved template.
r.post(
  '/contacts',
  requirePerm('inbox.reply'),
  ah(async (req, res) => {
    const waId = normalizePhone(req.body.phone);
    if (waId.length < 8 || waId.length > 15) throw httpError(400, 'Enter the full phone number with country code, e.g. 447700900123');
    const existing = await get('SELECT * FROM contacts WHERE workspace_id = ? AND wa_id = ?', req.ws, waId);
    if (existing && !canSeeContact(req.user, existing)) {
      throw httpError(403, 'This number is already in a conversation assigned to someone else');
    }
    const name = str(req.body.name, 'Name', { max: 120 });
    const t = await findTemplate(req.ws, req.body.template_id);
    const params = templateParams(t, req.body.params);
    const stages = await getSetting(req.ws, 'stages');

    const c = await get(
      `INSERT INTO contacts (workspace_id, wa_id, name, stage, assigned_to, created_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (workspace_id, wa_id) DO UPDATE SET name = COALESCE(contacts.name, EXCLUDED.name)
       RETURNING *, (xmax = 0) AS inserted`,
      req.ws,
      waId,
      name,
      stages[0] || 'New',
      req.user.id,
      now()
    );
    if (c.inserted) await logEvent(req.ws, c.id, req.user.id, 'created', `Conversation started by ${req.user.name}`);
    else if (c.status === 'closed') {
      await run("UPDATE contacts SET status = 'open' WHERE id = ?", c.id);
      await logEvent(req.ws, c.id, req.user.id, 'reopened', 'Conversation reopened');
    }
    const msg = await sendMessage(req.ws, { contactId: c.id, kind: 'template', template: t, params, userId: req.user.id });
    if (msg.status !== 'failed') await afterAgentSend(req.ws, c.id, req.user);
    else await pushContact(req.ws, c.id);
    res.json({ contact: await getContact(req.ws, c.id), message: msg });
  })
);

r.get(
  '/contacts/:id',
  ah(async (req, res) => {
    const id = toId(req.params.id);
    const contact = await requireContact(req, id);
    // The newest messages; older ones are fetched page by page from /contacts/:id/messages.
    const { messages, more } = await messagePage(req.ws, id, null, 60);
    const { n: messageCount } = await get('SELECT COUNT(*)::int AS n FROM messages WHERE workspace_id = ? AND contact_id = ?', req.ws, id);
    const notes = await all(
      'SELECT n.*, u.name AS user_name FROM notes n LEFT JOIN users u ON u.id = n.user_id WHERE n.workspace_id = ? AND n.contact_id = ? ORDER BY n.created_at',
      req.ws,
      id
    );
    const events = await all(
      'SELECT e.*, u.name AS user_name FROM events e LEFT JOIN users u ON u.id = e.user_id WHERE e.workspace_id = ? AND e.contact_id = ? ORDER BY e.created_at',
      req.ws,
      id
    );
    const followups = [];
    for (const f of await all('SELECT id FROM followups WHERE workspace_id = ? AND contact_id = ? ORDER BY send_at DESC LIMIT 50', req.ws, id)) {
      followups.push(await followupRow(req.ws, f.id));
    }
    res.json({ contact, messages, more, message_count: messageCount, notes, events, followups });
  })
);

// Older messages of a conversation: ?before=<created_at>_<id> of the oldest one already loaded.
r.get(
  '/contacts/:id/messages',
  ah(async (req, res) => {
    const id = toId(req.params.id);
    await requireContact(req, id);
    res.json(await messagePage(req.ws, id, parseCursor(req.query.before), pageSize(req.query.limit, 60, 200)));
  })
);

r.patch(
  '/contacts/:id',
  requirePerm('inbox.reply'),
  ah(async (req, res) => {
    const ws = req.ws;
    const id = toId(req.params.id);
    const c = await requireContact(req, id);
    const b = req.body;
    const uid = req.user.id;

    if ('name' in b) {
      const name = str(b.name, 'Name', { max: 120 });
      if (name !== c.name) {
        await run('UPDATE contacts SET name = ? WHERE id = ?', name, id);
        await logEvent(ws, id, uid, 'renamed', `Renamed to ${name || contactName({ ...c, name: null })}`);
      }
    }
    if ('stage' in b) {
      if (!(await getSetting(ws, 'stages')).includes(b.stage)) throw httpError(400, 'Unknown stage');
      if (b.stage !== c.stage) {
        await run('UPDATE contacts SET stage = ? WHERE id = ?', b.stage, id);
        await logEvent(ws, id, uid, 'stage', `Stage: ${c.stage} → ${b.stage}`);
      }
    }
    if ('assigned_to' in b) {
      const to = b.assigned_to == null || b.assigned_to === '' ? null : toId(b.assigned_to, 'user');
      let user = null;
      if (to) {
        user = await get('SELECT id, name, active FROM users WHERE workspace_id = ? AND id = ?', ws, to);
        if (!user?.active) throw httpError(400, 'That user is not an active member of this workspace');
      }
      if (to !== c.assigned_to && !can(req.user, 'inbox.assign') && to !== null && to !== uid) {
        throw httpError(403, 'You can only take conversations yourself or release your own');
      }
      if (to !== c.assigned_to) {
        await run('UPDATE contacts SET assigned_to = ? WHERE id = ?', to, id);
        await logEvent(ws, id, uid, 'assigned', to ? `Assigned to ${user.name}` : 'Unassigned');
      }
    }
    if ('snoozed_until' in b) {
      // A time in the future snoozes the conversation; null wakes it.
      const until = b.snoozed_until == null ? null : Number(b.snoozed_until);
      if (until != null) {
        if (!Number.isFinite(until) || until <= now()) throw httpError(400, 'Choose a time in the future');
        if (until > now() + 366 * 86400_000) throw httpError(400, 'A conversation can be snoozed for up to a year');
        if (c.status !== 'open' || b.status === 'closed') throw httpError(400, 'Only open conversations can be snoozed');
      }
      if (until !== (c.snoozed_until ?? null)) {
        await run('UPDATE contacts SET snoozed_until = ? WHERE id = ?', until, id);
        await logEvent(ws, id, uid, 'snooze', until ? `Snoozed until ${new Date(until).toISOString().slice(0, 16).replace('T', ' ')} UTC` : 'Snooze ended');
      }
    }
    if ('fields' in b) {
      if (!b.fields || typeof b.fields !== 'object' || Array.isArray(b.fields)) throw httpError(400, 'Fields must be an object');
      const next = { ...c.fields };
      for (const def of await getSetting(ws, 'contact_fields')) {
        if (!(def.key in b.fields)) continue;
        const v = str(b.fields[def.key], def.label, { max: 500 });
        if ((next[def.key] || null) === v) continue;
        if (v) next[def.key] = v;
        else delete next[def.key];
        await logEvent(ws, id, uid, 'field', v ? `${def.label}: ${v}` : `${def.label} cleared`);
      }
      await run('UPDATE contacts SET fields = ?::jsonb WHERE id = ?', JSON.stringify(next), id);
    }
    if ('tags' in b) {
      if (!Array.isArray(b.tags)) throw httpError(400, 'Tags must be a list');
      const tags = [...new Set(b.tags.map((t) => String(t).trim().slice(0, 40)).filter(Boolean))].slice(0, 20);
      const added = tags.filter((t) => !c.tags.includes(t));
      const removed = c.tags.filter((t) => !tags.includes(t));
      if (added.length || removed.length) {
        await run('UPDATE contacts SET tags = ?::jsonb WHERE id = ?', JSON.stringify(tags), id);
        const parts = [added.length && `added ${added.join(', ')}`, removed.length && `removed ${removed.join(', ')}`].filter(Boolean);
        await logEvent(ws, id, uid, 'tags', `Tags ${parts.join('; ')}`);
      }
    }
    if ('status' in b) {
      if (!['open', 'closed'].includes(b.status)) throw httpError(400, 'Unknown status');
      if (b.status !== c.status) {
        await run(
          `UPDATE contacts SET status = ?, unread = CASE WHEN ? = 'closed' THEN 0 ELSE unread END${b.status === 'closed' ? `, snoozed_until = NULL, ${CLEAR_WAITING}` : ''} WHERE id = ?`,
          b.status,
          b.status,
          id
        );
        await logEvent(ws, id, uid, b.status, b.status === 'closed' ? 'Conversation closed' : 'Conversation reopened');
      }
    }
    res.json(await pushContact(ws, id));
  })
);

r.delete(
  '/contacts/:id',
  requirePerm('contacts.delete'),
  ah(async (req, res) => {
    const id = toId(req.params.id);
    await run('DELETE FROM contacts WHERE workspace_id = ? AND id = ?', req.ws, id);
    emit(req.ws, 'contact:delete', { id });
    res.json({ ok: true });
  })
);

r.post(
  '/contacts/:id/read',
  requirePerm('inbox.reply'), // also sends a read receipt to the contact, so viewers can't
  ah(async (req, res) => {
    const id = toId(req.params.id);
    await requireContact(req, id);
    await run('UPDATE contacts SET unread = 0 WHERE workspace_id = ? AND id = ?', req.ws, id);
    await pushContact(req.ws, id);
    const last = await get(
      "SELECT wa_message_id FROM messages WHERE workspace_id = ? AND contact_id = ? AND direction = 'in' ORDER BY created_at DESC, id DESC LIMIT 1",
      req.ws,
      id
    );
    const acct = await wa.getAccount(req.ws);
    wa.markRead(acct, last?.wa_message_id).catch((e) => console.warn('[whatsapp] mark read failed:', e.message));
    res.json({ ok: true });
  })
);

r.post(
  '/contacts/:id/messages',
  requirePerm('inbox.reply'),
  ah(async (req, res) => {
    const id = toId(req.params.id);
    await requireContact(req, id);
    let msg;
    if (req.body.kind === 'template') {
      const t = await findTemplate(req.ws, req.body.template_id);
      msg = await sendMessage(req.ws, { contactId: id, kind: 'template', template: t, params: templateParams(t, req.body.params), userId: req.user.id });
    } else {
      const text = str(req.body.text, 'Message', { required: true, max: 4096 });
      const replyToId = req.body.reply_to ? toId(req.body.reply_to, 'reply_to') : null;
      msg = await sendMessage(req.ws, { contactId: id, text, replyToId, userId: req.user.id });
    }
    if (msg.status !== 'failed') await afterAgentSend(req.ws, id, req.user);
    res.json(msg);
  })
);

// Send a file. The body is the raw file; its name, type and caption travel in URL-encoded headers.
const header = (req, name) => {
  try {
    return decodeURIComponent(String(req.get(name) || ''));
  } catch {
    return '';
  }
};
r.post(
  '/contacts/:id/media',
  requirePerm('inbox.reply'),
  express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES }),
  ah(async (req, res) => {
    const id = toId(req.params.id);
    await requireContact(req, id);
    if (!Buffer.isBuffer(req.body)) throw httpError(400, 'No file received');
    const mime = header(req, 'X-File-Type').toLowerCase().split(';')[0].trim();
    // Keep only the base name, without control characters.
    const filename = (str(header(req, 'X-File-Name'), 'File name', { max: 240 }) || '').replace(/[\u0000-\u001f]/g, '').split(/[\\/]/).pop() || null;
    const caption = str(header(req, 'X-Caption'), 'Caption', { max: 1024 }) || '';
    const replyToId = req.get('X-Reply-To') ? toId(req.get('X-Reply-To'), 'reply_to') : null;
    const msg = await sendMessage(req.ws, { contactId: id, kind: 'media', text: caption, media: { buffer: req.body, mime, filename }, replyToId, userId: req.user.id });
    if (msg.status !== 'failed') await afterAgentSend(req.ws, id, req.user);
    res.json(msg);
  })
);

// React to a message with an emoji; an empty emoji removes the team's reaction.
r.post(
  '/messages/:id/reaction',
  requirePerm('inbox.reply'),
  ah(async (req, res) => {
    const id = toId(req.params.id);
    const m = await get('SELECT contact_id FROM messages WHERE workspace_id = ? AND id = ?', req.ws, id);
    if (!m) throw httpError(404, 'Message not found');
    await requireContact(req, m.contact_id);
    const emoji = str(req.body.emoji, 'Emoji', { max: 16 }) || '';
    res.json(await reactToMessage(req.ws, { messageId: id, emoji }));
  })
);

r.post(
  '/contacts/:id/notes',
  requirePerm('inbox.reply'),
  ah(async (req, res) => {
    const id = toId(req.params.id);
    await requireContact(req, id);
    const body = str(req.body.body, 'Note', { required: true, max: 4000 });
    const { id: noteId } = await get(
      'INSERT INTO notes (workspace_id, contact_id, user_id, body, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id',
      req.ws,
      id,
      req.user.id,
      body,
      now()
    );
    const note = await noteRow(req.ws, noteId);
    emit(req.ws, 'note:new', note);
    res.json(note);
  })
);

r.post(
  '/contacts/:id/followups',
  requirePerm('inbox.reply'),
  ah(async (req, res) => {
    const id = toId(req.params.id);
    await requireContact(req, id);
    const sendAt = typeof req.body.send_at === 'number' ? req.body.send_at : Date.parse(req.body.send_at);
    if (!Number.isFinite(sendAt) || sendAt < now() - 60_000) throw httpError(400, 'Pick a time in the future');
    if (sendAt > now() + 180 * 86400_000) throw httpError(400, 'Follow-ups can be scheduled up to 180 days ahead');
    const kind = req.body.kind === 'template' ? 'template' : 'text';
    let body = null;
    let templateId = null;
    let params = [];
    if (kind === 'template') {
      const t = await findTemplate(req.ws, req.body.template_id);
      templateId = t.id;
      params = templateParams(t, req.body.params);
    } else {
      body = str(req.body.body, 'Message', { required: true, max: 4096 });
    }
    const { id: fid } = await get(
      `INSERT INTO followups (workspace_id, contact_id, created_by, send_at, kind, body, template_id, template_params, cancel_on_reply, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?) RETURNING id`,
      req.ws,
      id,
      req.user.id,
      sendAt,
      kind,
      body,
      templateId,
      JSON.stringify(params),
      req.body.cancel_on_reply !== false,
      now()
    );
    await logEvent(req.ws, id, req.user.id, 'followup_scheduled', 'Follow-up scheduled');
    const f = await followupRow(req.ws, fid);
    emit(req.ws, 'followup:update', f);
    res.json(f);
  })
);

r.delete(
  '/followups/:id',
  requirePerm('inbox.reply'),
  ah(async (req, res) => {
    const id = toId(req.params.id);
    const f = await get('SELECT * FROM followups WHERE workspace_id = ? AND id = ?', req.ws, id);
    if (!f) throw httpError(404, 'Follow-up not found');
    await requireContact(req, f.contact_id);
    if (f.status !== 'pending') throw httpError(409, 'Only pending follow-ups can be cancelled');
    await run("UPDATE followups SET status = 'cancelled', error = ? WHERE id = ?", `Cancelled by ${req.user.name}`, id);
    await logEvent(req.ws, f.contact_id, req.user.id, 'followup_cancelled', 'Follow-up cancelled');
    const row = await followupRow(req.ws, id);
    emit(req.ws, 'followup:update', row);
    res.json(row);
  })
);

r.get(
  '/contacts/:id/export',
  requirePerm('export'),
  ah(async (req, res) => {
    const ws = req.ws;
    const id = toId(req.params.id);
    const c = await requireContact(req, id);
    const fmt = (t) => new Date(t).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
    const msgs = await all('SELECT m.*, u.name AS user_name FROM messages m LEFT JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? AND m.contact_id = ?', ws, id);
    const notes = await all('SELECT n.*, u.name AS user_name FROM notes n LEFT JOIN users u ON u.id = n.user_id WHERE n.workspace_id = ? AND n.contact_id = ?', ws, id);
    const events = await all('SELECT e.*, u.name AS user_name FROM events e LEFT JOIN users u ON u.id = e.user_id WHERE e.workspace_id = ? AND e.contact_id = ?', ws, id);
    const items = [
      ...msgs.map((m) => ({
        t: m.created_at,
        line:
          m.direction === 'in'
            ? `Contact: ${m.body || `[${m.type}]`}`
            : `${m.sender_type === 'automation' ? 'Automation' : m.user_name || 'Team'}${m.template_name ? ` (template ${m.template_name})` : ''}: ${m.body}${m.status === 'failed' ? `  [NOT DELIVERED: ${m.error}]` : ''}`,
      })),
      ...notes.map((n) => ({ t: n.created_at, line: `NOTE by ${n.user_name || 'unknown'}: ${n.body}` })),
      ...events.map((e) => ({ t: e.created_at, line: `-- ${e.detail}${e.user_name ? ` (${e.user_name})` : ''} --` })),
    ].sort((a, b) => a.t - b.t);
    const text = [
      `Conversation with ${contactName(c)} (+${c.wa_id})`,
      `Stage: ${c.stage} | Tags: ${c.tags.join(', ') || '-'} | Assigned: ${c.assignee_name || '-'}`,
      `Exported ${fmt(now())}`,
      '',
      ...items.map((i) => `[${fmt(i.t)}] ${i.line}`),
    ].join('\n');
    res.set('Content-Type', 'text/plain; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="conversation-${c.wa_id}.txt"`);
    res.send(text);
  })
);

// Media proxy: the browser fetches with its token, we fetch from Meta with the workspace's token.
const SAFE_MIME = /^(image|audio|video)\/|^application\/pdf$/;
r.get(
  '/media/:mediaId',
  ah(async (req, res) => {
    const mediaId = String(req.params.mediaId);
    const owner = await get('SELECT contact_id FROM messages WHERE workspace_id = ? AND media_id = ?', req.ws, mediaId);
    if (!owner) throw httpError(404, 'File not found');
    await requireContact(req, owner.contact_id);
    let file;
    if (mediaId.startsWith('local:')) {
      const row = await get('SELECT mime, data FROM media_files WHERE workspace_id = ? AND id = ?', req.ws, toId(mediaId.slice(6)));
      if (!row) throw httpError(404, 'File not found');
      file = { mime: row.mime, buffer: row.data };
    } else {
      file = await wa.downloadMedia(await wa.getAccount(req.ws), mediaId);
    }
    const { mime, buffer } = file;
    res.set('Content-Type', SAFE_MIME.test(mime) ? mime : 'application/octet-stream');
    res.set('Cache-Control', 'private, max-age=3600');
    res.send(buffer);
  })
);

// ----- settings & automation -----

r.get('/settings', ah(async (req, res) => res.json(await getPublicSettings(req.ws))));

r.put(
  '/settings',
  requirePerm('settings'),
  ah(async (req, res) => {
    const b = req.body || {};
    for (const key of Object.keys(b)) {
      if (!(key in DEFAULT_SETTINGS)) continue;
      let v = b[key];
      switch (key) {
        case 'company_name':
          v = str(v, 'Company name', { required: true, max: 80 });
          break;
        case 'welcome_text':
        case 'after_hours_text':
          v = str(v, 'Message', { max: 4096 }) || '';
          break;
        case 'welcome_enabled':
        case 'after_hours_enabled':
          v = !!v;
          break;
        case 'auto_assign':
          if (!['off', 'round_robin', 'least_busy'].includes(v)) throw httpError(400, 'Unknown assignment mode');
          break;
        case 'sla_minutes':
          v = Math.round(Number(v));
          if (!(v >= 0 && v <= 10080)) throw httpError(400, 'The response target must be between 0 and 10080 minutes');
          break;
        case 'sla_business_hours':
          v = !!v;
          break;
        case 'sla_escalation':
          if (!['none', 'queue', 'user'].includes(v)) throw httpError(400, 'Unknown escalation');
          break;
        case 'sla_escalate_to':
          if (v != null && v !== '') {
            const u = await get('SELECT id FROM users WHERE workspace_id = ? AND id = ? AND active', req.ws, toId(v, 'user'));
            if (!u) throw httpError(400, 'That user is not an active member of this workspace');
            v = u.id;
          } else v = null;
          break;
        case 'contact_fields':
          continue; // has its own endpoint and permission: PUT /contact-fields
        case 'stages':
          if (!Array.isArray(v)) throw httpError(400, 'Stages must be a list');
          v = [...new Set(v.map((s) => String(s).trim().slice(0, 40)).filter(Boolean))];
          if (!v.length) throw httpError(400, 'Keep at least one stage');
          break;
        case 'business_hours':
          v = validateBusinessHours(v);
          break;
      }
      await setSetting(req.ws, key, v);
    }
    if (b.company_name) await run('UPDATE workspaces SET name = ? WHERE id = ?', str(b.company_name, 'Company name', { max: 80 }), req.ws);
    if (b.sla_escalation === 'user' && !(await getSetting(req.ws, 'sla_escalate_to'))) throw httpError(400, 'Choose who overdue conversations go to');
    if (['sla_minutes', 'sla_business_hours', 'business_hours'].some((k) => k in b)) await recomputeSla(req.ws);
    const s = await getPublicSettings(req.ws);
    emit(req.ws, 'settings:update', s);
    res.json(s);
  })
);

async function ruleInput(ws, b) {
  const kind = b.kind === 'no_reply' ? 'no_reply' : 'keyword';
  const out = {
    kind,
    name: str(b.name, 'Name', { required: true, max: 80 }),
    active: b.active !== false,
    keywords: kind === 'keyword' ? str(b.keywords, 'Keywords', { max: 500 }) : null,
    conditions: '{}',
    assign_to: null,
    match_type: b.match_type === 'exact' ? 'exact' : 'contains',
    reply_text: str(b.reply_text, 'Reply', { max: 4096 }),
    template_id: null,
    template_params: '[]',
    set_stage: kind === 'keyword' ? str(b.set_stage, 'Stage', { max: 40 }) : null,
    add_tag: kind === 'keyword' ? str(b.add_tag, 'Tag', { max: 40 }) : null,
    delay_hours: null,
  };
  if (out.set_stage && !(await getSetting(ws, 'stages')).includes(out.set_stage)) throw httpError(400, 'Unknown stage');
  if (kind === 'no_reply') {
    out.delay_hours = Number(b.delay_hours);
    if (!(out.delay_hours > 0 && out.delay_hours <= 720)) throw httpError(400, 'Delay must be between 0 and 720 hours');
    if (b.template_id) {
      out.template_id = (await findTemplate(ws, b.template_id)).id;
      out.template_params = JSON.stringify(Array.isArray(b.template_params) ? b.template_params.map((p) => String(p).trim()) : []);
    }
    if (!out.reply_text && !out.template_id) throw httpError(400, 'Choose a template or write a message');
  } else {
    const src = b.conditions && typeof b.conditions === 'object' ? b.conditions : {};
    const cond = {};
    if (src.when === 'first') cond.when = 'first';
    if (src.hours === 'inside' || src.hours === 'outside') cond.hours = src.hours;
    const stage = str(src.stage, 'Stage', { max: 40 });
    if (stage) {
      if (!(await getSetting(ws, 'stages')).includes(stage)) throw httpError(400, 'Unknown stage');
      cond.stage = stage;
    }
    const tag = str(src.tag, 'Tag', { max: 40 });
    if (tag) cond.tag = tag;
    out.conditions = JSON.stringify(cond);
    if (b.assign_to) {
      const u = await get('SELECT id FROM users WHERE workspace_id = ? AND id = ? AND active', ws, toId(b.assign_to, 'user'));
      if (!u) throw httpError(400, 'That user is not an active member of this workspace');
      out.assign_to = u.id;
    }
    if (!out.keywords && !Object.keys(cond).length) throw httpError(400, 'Add keywords or at least one condition, so the rule does not run on every message');
    // Without keywords a reply would go out on every matching message; only the first message is safe.
    if (!out.keywords && out.reply_text && cond.when !== 'first') {
      throw httpError(400, "A rule without keywords can only auto-reply to a contact's first message. Add keywords, or limit the rule to the first message.");
    }
    if (!out.reply_text && !out.set_stage && !out.add_tag && !out.assign_to) {
      throw httpError(400, 'Add at least one action: a reply, a stage, a tag or an assignee');
    }
  }
  return out;
}

const rulesList = (ws) =>
  all(
    `SELECT r.*, t.name AS template_name, u.name AS assignee_name FROM rules r
       LEFT JOIN templates t ON t.id = r.template_id LEFT JOIN users u ON u.id = r.assign_to
     WHERE r.workspace_id = ? ORDER BY r.kind, r.id`,
    ws
  );

r.get('/rules', requirePerm('automations'), ah(async (req, res) => res.json(await rulesList(req.ws))));

r.post(
  '/rules',
  requirePerm('automations'),
  ah(async (req, res) => {
    const v = await ruleInput(req.ws, req.body);
    await run(
      `INSERT INTO rules (workspace_id, name, kind, active, keywords, match_type, reply_text, template_id, template_params, set_stage, add_tag, delay_hours, conditions, assign_to, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?, ?, ?::jsonb, ?, ?)`,
      req.ws, v.name, v.kind, v.active, v.keywords, v.match_type, v.reply_text, v.template_id, v.template_params, v.set_stage, v.add_tag, v.delay_hours, v.conditions, v.assign_to, now()
    );
    res.json(await rulesList(req.ws));
  })
);

r.put(
  '/rules/:id',
  requirePerm('automations'),
  ah(async (req, res) => {
    const id = toId(req.params.id);
    const v = await ruleInput(req.ws, req.body);
    await run(
      `UPDATE rules SET name = ?, kind = ?, active = ?, keywords = ?, match_type = ?, reply_text = ?, template_id = ?,
         template_params = ?::jsonb, set_stage = ?, add_tag = ?, delay_hours = ?, conditions = ?::jsonb, assign_to = ? WHERE workspace_id = ? AND id = ?`,
      v.name, v.kind, v.active, v.keywords, v.match_type, v.reply_text, v.template_id, v.template_params, v.set_stage, v.add_tag, v.delay_hours, v.conditions, v.assign_to, req.ws, id
    );
    res.json(await rulesList(req.ws));
  })
);

r.delete(
  '/rules/:id',
  requirePerm('automations'),
  ah(async (req, res) => {
    const id = toId(req.params.id);
    await run("UPDATE followups SET status = 'cancelled', error = 'Rule deleted' WHERE workspace_id = ? AND rule_id = ? AND status = 'pending'", req.ws, id);
    await run('DELETE FROM rules WHERE workspace_id = ? AND id = ?', req.ws, id);
    res.json(await rulesList(req.ws));
  })
);

// ----- templates -----

function templateInput(b) {
  const name = str(b.name, 'Template name', { required: true, max: 512 });
  if (!/^[a-z0-9_]+$/.test(name)) throw httpError(400, 'Template names use lowercase letters, numbers and underscores, exactly as approved in Meta');
  const language = str(b.language, 'Language', { max: 10 }) || 'en_US';
  if (!/^[a-zA-Z]{2,3}(_[a-zA-Z]{2,4})?$/.test(language)) throw httpError(400, 'Language code looks wrong (e.g. en_US, en, ar, es_MX)');
  return { name, language, category: str(b.category, 'Category', { max: 40 }), body: str(b.body, 'Template text', { required: true, max: 1024 }) };
}

async function pushTemplates(ws) {
  const list = await templatesList(ws);
  emit(ws, 'templates:update', list);
  return list;
}

r.get('/templates', ah(async (req, res) => res.json(await templatesList(req.ws))));

r.post(
  '/templates',
  requirePerm('templates'),
  ah(async (req, res) => {
    const t = templateInput(req.body);
    const ins = await run(
      `INSERT INTO templates (workspace_id, name, language, category, body, created_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (workspace_id, name, language) DO NOTHING`,
      req.ws, t.name, t.language, t.category, t.body, now()
    );
    if (!ins.changes) throw httpError(409, 'This template already exists');
    res.json(await pushTemplates(req.ws));
  })
);

r.put(
  '/templates/:id',
  requirePerm('templates'),
  ah(async (req, res) => {
    const t = templateInput(req.body);
    await run(
      'UPDATE templates SET name = ?, language = ?, category = ?, body = ? WHERE workspace_id = ? AND id = ?',
      t.name, t.language, t.category, t.body, req.ws, toId(req.params.id)
    );
    res.json(await pushTemplates(req.ws));
  })
);

r.delete(
  '/templates/:id',
  requirePerm('templates'),
  ah(async (req, res) => {
    await run('DELETE FROM templates WHERE workspace_id = ? AND id = ?', req.ws, toId(req.params.id));
    res.json(await pushTemplates(req.ws));
  })
);

r.post(
  '/templates/sync',
  requirePerm('templates'),
  ah(async (req, res) => {
    const acct = await wa.getAccount(req.ws);
    if (!acct) throw httpError(400, 'Connect your WhatsApp number first');
    const remote = await wa.listTemplates(acct);
    let imported = 0;
    let skipped = 0;
    for (const t of remote) {
      const body = t.components?.find((c) => c.type === 'BODY')?.text;
      if (t.status !== 'APPROVED' || !body) {
        skipped++;
        continue;
      }
      await run(
        `INSERT INTO templates (workspace_id, name, language, category, body, created_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (workspace_id, name, language) DO UPDATE SET body = EXCLUDED.body, category = EXCLUDED.category`,
        req.ws, t.name, t.language, t.category?.toLowerCase() || null, body, now()
      );
      imported++;
    }
    res.json({ imported, skipped, templates: await pushTemplates(req.ws) });
  })
);

// ----- quick replies (any team member) -----

async function pushCanned(ws) {
  const list = await cannedList(ws);
  emit(ws, 'canned:update', list);
  return list;
}

r.post(
  '/canned',
  requirePerm('canned'),
  ah(async (req, res) => {
    const title = str(req.body.title, 'Title', { required: true, max: 80 });
    const body = str(req.body.body, 'Text', { required: true, max: 4096 });
    await run('INSERT INTO canned (workspace_id, title, body, created_at) VALUES (?, ?, ?, ?)', req.ws, title, body, now());
    res.json(await pushCanned(req.ws));
  })
);

r.put(
  '/canned/:id',
  requirePerm('canned'),
  ah(async (req, res) => {
    const title = str(req.body.title, 'Title', { required: true, max: 80 });
    const body = str(req.body.body, 'Text', { required: true, max: 4096 });
    await run('UPDATE canned SET title = ?, body = ? WHERE workspace_id = ? AND id = ?', title, body, req.ws, toId(req.params.id));
    res.json(await pushCanned(req.ws));
  })
);

r.delete(
  '/canned/:id',
  requirePerm('canned'),
  ah(async (req, res) => {
    await run('DELETE FROM canned WHERE workspace_id = ? AND id = ?', req.ws, toId(req.params.id));
    res.json(await pushCanned(req.ws));
  })
);

// ----- reporting -----

r.get(
  '/stats',
  requirePerm('reports'),
  ah(async (req, res) => {
    const ws = req.ws;
    const week = now() - 7 * 86400_000;
    const day = now() - 86400_000;
    const totals = await get(
      `SELECT COUNT(*) FILTER (WHERE status = 'open') AS open,
              COUNT(*) FILTER (WHERE status = 'open' AND assigned_to IS NULL) AS unassigned,
              COUNT(*) FILTER (WHERE status = 'open' AND unread > 0) AS awaiting_reply,
              COUNT(*) FILTER (WHERE status = 'open' AND sla_due_at <= ?) AS overdue,
              COUNT(*) FILTER (WHERE created_at >= ?) AS new_7d,
              COUNT(*) AS total
       FROM contacts WHERE workspace_id = ?`,
      now(),
      week,
      ws
    );
    const traffic = await get(
      `SELECT COUNT(*) FILTER (WHERE direction = 'in') AS received_24h,
              COUNT(*) FILTER (WHERE direction = 'out' AND sender_type = 'user') AS sent_24h,
              COUNT(*) FILTER (WHERE direction = 'out' AND sender_type = 'automation') AS automated_24h,
              COUNT(*) FILTER (WHERE status = 'failed') AS failed_24h
       FROM messages WHERE workspace_id = ? AND created_at >= ?`,
      ws,
      day
    );
    const firstResponse = await get(
      `SELECT AVG(fr - fi)::float8 AS avg_ms, COUNT(*) AS n FROM (
         SELECT x.fi, (SELECT MIN(m2.created_at) FROM messages m2
                       WHERE m2.contact_id = x.id AND m2.sender_type = 'user' AND m2.created_at >= x.fi) AS fr
         FROM (SELECT c.id, (SELECT MIN(created_at) FROM messages WHERE contact_id = c.id AND direction = 'in') AS fi
               FROM contacts c WHERE c.workspace_id = ? AND c.created_at >= ?) x
       ) y WHERE fi IS NOT NULL AND fr IS NOT NULL`,
      ws,
      week
    );
    const team = await all(
      `SELECT u.id, u.name, u.role, u.active,
         (SELECT COUNT(*) FROM contacts c WHERE c.assigned_to = u.id AND c.status = 'open') AS open_chats,
         (SELECT COUNT(*) FROM contacts c WHERE c.assigned_to = u.id AND c.status = 'open' AND c.unread > 0) AS awaiting_reply,
         (SELECT COUNT(*) FROM messages m WHERE m.user_id = u.id AND m.sender_type = 'user' AND m.created_at >= ?) AS sent_7d
       FROM users u WHERE u.workspace_id = ? ORDER BY u.active DESC, u.name`,
      week,
      ws
    );
    const stages = await all('SELECT stage, COUNT(*) AS n FROM contacts WHERE workspace_id = ? GROUP BY stage', ws);
    const pendingFollowups = (await get("SELECT COUNT(*) AS n FROM followups WHERE workspace_id = ? AND status = 'pending'", ws)).n;

    // ----- the chosen period: the last N days, counted in the workspace's time zone -----
    const days = pageSize(req.query.days, 7, 365);
    const tz = (await getSetting(ws, 'business_hours')).timezone || 'UTC';
    const { from } = await get(
      `SELECT (EXTRACT(EPOCH FROM (((now() AT TIME ZONE ?)::date - (?::int - 1))::timestamp AT TIME ZONE ?)) * 1000)::bigint AS "from"`,
      tz,
      days,
      tz
    );
    const to = now();
    const prevFrom = from - days * 86400_000;

    // A "response" is a team member's reply to a waiting contact: from the contact's first
    // unanswered message to that reply. Clock time, not working hours.
    const RESPONSES = `
      WITH m AS (
        SELECT contact_id, created_at, user_id, direction, sender_type,
          COALESCE(SUM((sender_type = 'user')::int) OVER (PARTITION BY contact_id ORDER BY created_at, id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS g
        FROM messages WHERE workspace_id = ? AND created_at >= ? AND (direction = 'in' OR sender_type = 'user')
      ),
      waits AS (SELECT contact_id, g, MIN(created_at) AS started FROM m WHERE direction = 'in' GROUP BY contact_id, g),
      r AS (
        SELECT m.user_id, m.created_at - w.started AS ms FROM m JOIN waits w ON w.contact_id = m.contact_id AND w.g = m.g
        WHERE m.sender_type = 'user' AND m.created_at >= ? AND m.created_at < ?
      )`;
    const LOOKBACK = 30 * 86400_000; // how far before the period a wait may have started
    const period = async (a, b) => ({
      ...(await get(
        `SELECT COUNT(*) FILTER (WHERE direction = 'in')::int AS received,
                COUNT(*) FILTER (WHERE direction = 'out' AND sender_type = 'user')::int AS sent,
                COUNT(*) FILTER (WHERE direction = 'out' AND sender_type = 'automation')::int AS automated,
                COUNT(*) FILTER (WHERE status = 'failed')::int AS failed
         FROM messages WHERE workspace_id = ? AND created_at >= ? AND created_at < ?`,
        ws, a, b
      )),
      new_contacts: (await get('SELECT COUNT(*)::int AS n FROM contacts WHERE workspace_id = ? AND created_at >= ? AND created_at < ?', ws, a, b)).n,
      closed: (await get("SELECT COUNT(*)::int AS n FROM events WHERE workspace_id = ? AND type = 'closed' AND created_at >= ? AND created_at < ?", ws, a, b)).n,
      ...(await get(
        `${RESPONSES} SELECT COUNT(*)::int AS responses, (PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY ms))::float8 AS response_median_ms FROM r`,
        ws, a - LOOKBACK, a, b
      )),
    });
    const series = await all(
      `WITH d AS (
         SELECT generate_series((now() AT TIME ZONE ?)::date - (?::int - 1), (now() AT TIME ZONE ?)::date, interval '1 day')::date AS day
       ), x AS (
         SELECT (to_timestamp(created_at / 1000.0) AT TIME ZONE ?)::date AS day,
           COUNT(*) FILTER (WHERE direction = 'in')::int AS received,
           COUNT(*) FILTER (WHERE direction = 'out' AND sender_type = 'user')::int AS sent,
           COUNT(*) FILTER (WHERE direction = 'out' AND sender_type = 'automation')::int AS automated
         FROM messages WHERE workspace_id = ? AND created_at >= ? GROUP BY 1
       )
       SELECT to_char(d.day, 'YYYY-MM-DD') AS day, COALESCE(x.received, 0) AS received, COALESCE(x.sent, 0) AS sent, COALESCE(x.automated, 0) AS automated
       FROM d LEFT JOIN x USING (day) ORDER BY d.day`,
      tz, days, tz, tz, ws, from
    );
    const agents = await all(
      `${RESPONSES}
       SELECT u.id,
         (SELECT COUNT(*)::int FROM messages s WHERE s.user_id = u.id AND s.sender_type = 'user' AND s.created_at >= ? AND s.created_at < ?) AS sent,
         (SELECT COUNT(*)::int FROM events e WHERE e.user_id = u.id AND e.type = 'closed' AND e.created_at >= ? AND e.created_at < ?) AS closed,
         (SELECT COUNT(*)::int FROM r WHERE r.user_id = u.id) AS responses,
         (SELECT (PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY ms))::float8 FROM r WHERE r.user_id = u.id) AS response_median_ms
       FROM users u WHERE u.workspace_id = ?`,
      ws, from - LOOKBACK, from, to, from, to, from, to, ws
    );
    const byId = new Map(agents.map((a) => [a.id, a]));
    res.json({
      totals,
      traffic,
      firstResponse,
      team: team.map((u) => ({ ...u, period: byId.get(u.id) })),
      stages,
      pendingFollowups,
      range: { days, timezone: tz, from, to, current: await period(from, to), previous: await period(prevFrom, from), series },
    });
  })
);

// ----- demo mode: try the inbox before connecting a number -----

r.post(
  '/dev/simulate',
  requirePerm('inbox.reply'),
  ah(async (req, res) => {
    if (await wa.getAccount(req.ws)) throw httpError(403, 'Simulation is only available before a WhatsApp number is connected');
    const waId = normalizePhone(req.body.phone);
    if (waId.length < 8 || waId.length > 15) throw httpError(400, 'Enter a phone number with country code');
    // Optional, for trying out replies and reactions: reply_to / react_to are message ids in this workspace.
    const waIdOf = async (v) => (v ? (await get('SELECT wa_message_id FROM messages WHERE workspace_id = ? AND id = ?', req.ws, toId(v)))?.wa_message_id : null);
    const base = { id: `sim.${crypto.randomUUID()}`, from: waId, timestamp: String(Math.floor(now() / 1000)) };
    let msg;
    if (req.body.react_to) {
      msg = { ...base, type: 'reaction', reaction: { message_id: await waIdOf(req.body.react_to), emoji: str(req.body.emoji, 'Emoji', { max: 16 }) || '' } };
    } else {
      const text = str(req.body.text, 'Message', { required: true, max: 4096 });
      const quoted = await waIdOf(req.body.reply_to);
      msg = { ...base, type: 'text', text: { body: text }, ...(quoted ? { context: { id: quoted } } : {}) };
    }
    const result = await processMessage(req.ws, waId, str(req.body.name, 'Name', { max: 120 }), msg);
    res.json({ ok: true, contactId: result?.contact.id });
  })
);

export default r;
