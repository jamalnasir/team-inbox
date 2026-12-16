import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { get, tx, getPlatformSetting, setPlatformSetting } from './db.js';
import { now } from './util.js';
import { randomToken } from './secrets.js';

let secret;

export async function initAuth() {
  secret = process.env.JWT_SECRET;
  if (secret) return;
  if (process.env.NODE_ENV === 'production') throw new Error('JWT_SECRET is required in production (openssl rand -base64 48)');
  secret = await getPlatformSetting('dev_jwt_secret');
  if (!secret) {
    secret = crypto.randomBytes(48).toString('hex');
    await setPlatformSetting('dev_jwt_secret', secret);
  }
}

export const publicUser = (u) =>
  u && {
    id: u.id,
    workspace_id: u.workspace_id,
    name: u.name,
    email: u.email,
    role: u.role,
    active: !!u.active,
    is_superadmin: !!u.is_superadmin,
    permissions: permissionsOf(u.role),
  };

export const signToken = (user) => jwt.sign({ uid: user.id }, secret, { expiresIn: '7d' });

export async function userFromToken(token) {
  if (!token) return null;
  let uid;
  try {
    ({ uid } = jwt.verify(token, secret));
  } catch {
    return null;
  }
  const u = await get('SELECT id, workspace_id, name, email, role, active, is_superadmin FROM users WHERE id = ?', uid);
  return u && u.active ? publicUser(u) : null;
}

export async function requireAuth(req, res, next) {
  try {
    const header = req.get('authorization') || '';
    const user = await userFromToken(header.startsWith('Bearer ') ? header.slice(7) : null);
    if (!user) return res.status(401).json({ error: 'Please sign in again' });
    req.user = user;
    req.ws = user.workspace_id;
    next();
  } catch (e) {
    next(e);
  }
}

// ---------- roles & permissions ----------
// One table decides what each role may do; the API and the web app both read it.
//   inbox.all          see every conversation (otherwise: only own + unassigned)
//   inbox.reply        send messages, notes, follow-ups; change stage, tags, status; start chats
//   inbox.assign       assign conversations to anyone (otherwise: only take or release your own)
//   export             download a conversation transcript
//   contacts.delete    delete a conversation for good
//   canned             create and edit quick replies (everyone can use them)
//   reports            dashboard
//   automations, templates, settings (workspace settings + WhatsApp connection), team, billing
const ALL_PERMISSIONS = [
  'inbox.all', 'inbox.reply', 'inbox.assign', 'export', 'contacts.delete', 'canned', 'reports',
  'automations', 'templates', 'settings', 'team', 'billing',
];

export const ROLES = {
  owner: { label: 'Owner', description: 'Everything, including billing. One per workspace.', permissions: ALL_PERMISSIONS },
  admin: { label: 'Admin', description: 'Everything, including team, settings and billing.', permissions: ALL_PERMISSIONS },
  manager: {
    label: 'Manager',
    description: 'All chats, dashboard, quick replies, automations and templates. No team, settings or billing.',
    permissions: ['inbox.all', 'inbox.reply', 'inbox.assign', 'export', 'canned', 'reports', 'automations', 'templates'],
  },
  agent: {
    label: 'Agent',
    description: 'Works every chat and manages quick replies.',
    permissions: ['inbox.all', 'inbox.reply', 'inbox.assign', 'export', 'canned'],
  },
  limited_agent: {
    label: 'Limited agent',
    description: 'Sees only chats assigned to them and the unassigned queue.',
    permissions: ['inbox.reply'],
  },
  viewer: {
    label: 'Viewer',
    description: 'Read-only: every chat and the dashboard. Cannot send or change anything.',
    permissions: ['inbox.all', 'export', 'reports'],
  },
};

/** Roles an admin can give someone (the owner role is never handed out). */
export const ASSIGNABLE_ROLES = Object.keys(ROLES).filter((r) => r !== 'owner');
/** Who auto-assignment hands new chats to. */
export const ASSIGNEE_ROLES = ['agent', 'limited_agent'];

export const permissionsOf = (role) => ROLES[role]?.permissions || [];
export const can = (user, perm) => permissionsOf(user?.role).includes(perm);
export const isAdminRole = (role) => role === 'owner' || role === 'admin';

/** Can this user see this conversation? */
export const canSeeContact = (user, c) => can(user, 'inbox.all') || c.assigned_to == null || c.assigned_to === user.id;

export const requirePerm = (perm) => (req, res, next) => {
  if (!can(req.user, perm)) return res.status(403).json({ error: "Your role doesn't allow this" });
  next();
};
export const requireAdmin = requirePerm('team');

export const publicRoles = () => Object.entries(ROLES).map(([key, r]) => ({ key, label: r.label, description: r.description, permissions: r.permissions }));

export function requireSuperadmin(req, res, next) {
  if (!req.user?.is_superadmin) return res.status(403).json({ error: 'Platform operators only' });
  next();
}

export const hashPassword = (pw) => bcrypt.hash(pw, 10);
export const checkPassword = (pw, hash) => bcrypt.compare(pw, hash);

const TRIAL_DAYS = () => Number(process.env.TRIAL_DAYS || 14);

/** New customer: workspace + owner account, inside one transaction. */
export async function createWorkspace({ company, name, email, password, superadmin = false }) {
  const hash = await hashPassword(password);
  return tx(async (db) => {
    const w = await db.get(
      `INSERT INTO workspaces (name, webhook_key, webhook_verify_token, trial_ends_at, created_at)
       VALUES (?, ?, ?, ?, ?) RETURNING *`,
      company,
      randomToken(18),
      randomToken(18),
      now() + TRIAL_DAYS() * 86400_000,
      now()
    );
    const u = await db.get(
      `INSERT INTO users (workspace_id, name, email, password_hash, role, is_superadmin, created_at)
       VALUES (?, ?, ?, ?, 'owner', ?, ?) RETURNING *`,
      w.id,
      name,
      email,
      hash,
      superadmin,
      now()
    );
    await db.run(
      `INSERT INTO settings (workspace_id, key, value) VALUES (?, 'company_name', ?::jsonb)`,
      w.id,
      JSON.stringify(company)
    );
    return { workspace: w, user: u };
  });
}

/** Platform operator account from SUPERADMIN_EMAIL / SUPERADMIN_PASSWORD (first boot only). */
export async function seedSuperadmin() {
  const email = process.env.SUPERADMIN_EMAIL;
  if (!email || (await get('SELECT id FROM users WHERE is_superadmin')) ) return null;
  let password = process.env.SUPERADMIN_PASSWORD;
  if (!password) {
    password = crypto.randomBytes(9).toString('base64url');
    console.log(`\n[setup] Platform operator ${email} created with generated password: ${password}\n`);
  }
  if (await get('SELECT id FROM users WHERE lower(email) = lower(?)', email)) return null;
  const { workspace } = await createWorkspace({ company: 'Platform operator', name: 'Platform operator', email, password, superadmin: true });
  console.log(`[setup] Platform operator account ${email} created`);
  return workspace.id;
}

// ---------- demo sign-ins (local / staging only) ----------
export const DEMO_PASSWORD = 'demo1234';
export const DEMO_ACCOUNTS = [
  { email: 'owner@demo.test', name: 'Olivia Owner', role: 'owner' },
  { email: 'admin@demo.test', name: 'Adam Admin', role: 'admin' },
  { email: 'manager@demo.test', name: 'Maya Manager', role: 'manager' },
  { email: 'agent@demo.test', name: 'Alex Agent', role: 'agent' },
  { email: 'limited@demo.test', name: 'Lee Limited', role: 'limited_agent' },
  { email: 'viewer@demo.test', name: 'Val Viewer', role: 'viewer' },
];

/** On unless DEMO_LOGINS=false; never on in production unless DEMO_LOGINS=true. */
export const demoLoginsEnabled = () =>
  process.env.DEMO_LOGINS === 'true' || (process.env.DEMO_LOGINS !== 'false' && process.env.NODE_ENV !== 'production');

/** Creates the "Demo Company" workspace and one user per role. Returns the new workspace id, or null. */
export async function seedDemoAccounts() {
  if (!demoLoginsEnabled()) return null;
  const [owner, ...rest] = DEMO_ACCOUNTS;
  let wsId = (await get('SELECT workspace_id FROM users WHERE lower(email) = lower(?)', owner.email))?.workspace_id;
  const created = !wsId;
  if (created) {
    ({ workspace: { id: wsId } } = await createWorkspace({ company: 'Demo Company', name: owner.name, email: owner.email, password: DEMO_PASSWORD }));
  }
  const hash = await hashPassword(DEMO_PASSWORD);
  const added = [];
  for (const a of rest) {
    if (await get('SELECT id FROM users WHERE lower(email) = lower(?)', a.email)) continue;
    await get(
      'INSERT INTO users (workspace_id, name, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id',
      wsId, a.name, a.email, hash, a.role, now()
    );
    added.push(a.email);
  }
  if (created) console.log(`[setup] Demo workspace created with ${DEMO_ACCOUNTS.length} demo users (password ${DEMO_PASSWORD})`);
  else if (added.length) console.log(`[setup] Demo users added: ${added.join(', ')}`);
  return created ? wsId : null;
}
