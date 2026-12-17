// PostgreSQL access. SQL is written with `?` placeholders, converted to $1, $2… here.
// Never put a literal question mark in SQL text; pass values as parameters instead.
import pg from 'pg';

pg.types.setTypeParser(20, (v) => (v === null ? null : Number(v))); // int8 (ids, timestamps, counts)
pg.types.setTypeParser(1700, (v) => (v === null ? null : Number(v))); // numeric (AVG)

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set, e.g. postgres://inbox:inbox@localhost:5432/inbox');
  process.exit(1);
}

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: Number(process.env.PG_POOL_MAX || 10),
  ssl: process.env.PG_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
});
pool.on('error', (e) => console.error('[db] idle client error', e.message));

const convert = (sql) => {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
};
const norm = (params) => params.map((v) => (v === undefined ? null : v));

function helpers(runner) {
  const query = (sql, ...p) => runner.query(convert(sql), norm(p));
  return {
    query,
    all: async (sql, ...p) => (await query(sql, ...p)).rows,
    get: async (sql, ...p) => (await query(sql, ...p)).rows[0],
    run: async (sql, ...p) => {
      const r = await query(sql, ...p);
      return { changes: r.rowCount, rows: r.rows };
    },
  };
}

export const { query, all, get, run } = helpers(pool);

export async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(helpers(client));
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

// ---------- migrations ----------

const MIGRATIONS = [
  // 1: initial multi-tenant schema
  `
  CREATE TABLE workspaces (
    id BIGSERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
    webhook_key TEXT NOT NULL UNIQUE,
    webhook_verify_token TEXT NOT NULL,
    trial_ends_at BIGINT,
    stripe_customer_id TEXT UNIQUE,
    stripe_subscription_id TEXT,
    subscription_status TEXT,
    current_period_end BIGINT,
    created_at BIGINT NOT NULL
  );

  CREATE TABLE users (
    id BIGSERIAL PRIMARY KEY,
    workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'recruiter' CHECK (role IN ('owner', 'admin', 'recruiter')), -- renamed to 'agent' in migration 2
    active BOOLEAN NOT NULL DEFAULT TRUE,
    is_superadmin BOOLEAN NOT NULL DEFAULT FALSE,
    created_at BIGINT NOT NULL
  );
  CREATE UNIQUE INDEX users_email_uq ON users (lower(email));
  CREATE INDEX users_ws ON users (workspace_id);

  -- One WhatsApp number per workspace. mode 'byo' = customer's own Meta app, 'embedded' = connected through our Meta app.
  CREATE TABLE wa_accounts (
    id BIGSERIAL PRIMARY KEY,
    workspace_id BIGINT NOT NULL UNIQUE REFERENCES workspaces(id) ON DELETE CASCADE,
    mode TEXT NOT NULL DEFAULT 'byo' CHECK (mode IN ('byo', 'embedded')),
    phone_number_id TEXT NOT NULL UNIQUE,
    waba_id TEXT,
    display_phone TEXT,
    verified_name TEXT,
    access_token_enc TEXT NOT NULL,
    app_secret_enc TEXT,
    connected_at BIGINT NOT NULL
  );

  CREATE TABLE contacts (
    id BIGSERIAL PRIMARY KEY,
    workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    wa_id TEXT NOT NULL,
    name TEXT,
    profile_name TEXT,
    stage TEXT NOT NULL DEFAULT 'New',
    tags JSONB NOT NULL DEFAULT '[]',
    assigned_to BIGINT REFERENCES users(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
    unread INT NOT NULL DEFAULT 0,
    last_message_at BIGINT,
    last_message_preview TEXT,
    last_inbound_at BIGINT,
    last_outbound_at BIGINT,
    after_hours_sent_at BIGINT,
    created_at BIGINT NOT NULL,
    UNIQUE (workspace_id, wa_id)
  );
  CREATE INDEX contacts_ws_last ON contacts (workspace_id, last_message_at DESC);
  CREATE INDEX contacts_ws_assigned ON contacts (workspace_id, assigned_to, status);

  CREATE TABLE messages (
    id BIGSERIAL PRIMARY KEY,
    workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    contact_id BIGINT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
    type TEXT NOT NULL DEFAULT 'text',
    body TEXT,
    media_id TEXT,
    media_mime TEXT,
    filename TEXT,
    wa_message_id TEXT,
    status TEXT NOT NULL,
    error TEXT,
    sender_type TEXT NOT NULL CHECK (sender_type IN ('applicant', 'user', 'automation')),
    user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
    template_name TEXT,
    created_at BIGINT NOT NULL,
    UNIQUE (workspace_id, wa_message_id)
  );
  CREATE INDEX messages_contact ON messages (contact_id, created_at);
  CREATE INDEX messages_ws_created ON messages (workspace_id, created_at);
  CREATE INDEX messages_ws_media ON messages (workspace_id, media_id);

  CREATE TABLE notes (
    id BIGSERIAL PRIMARY KEY,
    workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    contact_id BIGINT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
    body TEXT NOT NULL,
    created_at BIGINT NOT NULL
  );
  CREATE INDEX notes_contact ON notes (contact_id);

  CREATE TABLE events (
    id BIGSERIAL PRIMARY KEY,
    workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    contact_id BIGINT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
    type TEXT NOT NULL,
    detail TEXT,
    created_at BIGINT NOT NULL
  );
  CREATE INDEX events_contact ON events (contact_id);

  CREATE TABLE templates (
    id BIGSERIAL PRIMARY KEY,
    workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    language TEXT NOT NULL DEFAULT 'en_US',
    category TEXT,
    body TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    UNIQUE (workspace_id, name, language)
  );

  CREATE TABLE rules (
    id BIGSERIAL PRIMARY KEY,
    workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('keyword', 'no_reply')),
    active BOOLEAN NOT NULL DEFAULT TRUE,
    keywords TEXT,
    match_type TEXT NOT NULL DEFAULT 'contains',
    reply_text TEXT,
    template_id BIGINT REFERENCES templates(id) ON DELETE SET NULL,
    template_params JSONB NOT NULL DEFAULT '[]',
    set_stage TEXT,
    add_tag TEXT,
    delay_hours DOUBLE PRECISION,
    created_at BIGINT NOT NULL
  );
  CREATE INDEX rules_ws ON rules (workspace_id, kind);

  CREATE TABLE followups (
    id BIGSERIAL PRIMARY KEY,
    workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    contact_id BIGINT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
    rule_id BIGINT REFERENCES rules(id) ON DELETE SET NULL,
    send_at BIGINT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('text', 'template')),
    body TEXT,
    template_id BIGINT REFERENCES templates(id) ON DELETE SET NULL,
    template_params JSONB NOT NULL DEFAULT '[]',
    cancel_on_reply BOOLEAN NOT NULL DEFAULT TRUE,
    status TEXT NOT NULL DEFAULT 'pending',
    error TEXT,
    message_id BIGINT REFERENCES messages(id) ON DELETE SET NULL,
    created_at BIGINT NOT NULL
  );
  CREATE INDEX followups_due ON followups (status, send_at);
  CREATE INDEX followups_contact ON followups (contact_id);

  CREATE TABLE canned (
    id BIGSERIAL PRIMARY KEY,
    workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at BIGINT NOT NULL
  );

  CREATE TABLE settings (
    workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    value JSONB NOT NULL,
    PRIMARY KEY (workspace_id, key)
  );

  CREATE TABLE platform_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  -- Stripe retries webhooks; remember what we processed.
  CREATE TABLE stripe_events (
    id TEXT PRIMARY KEY,
    created_at BIGINT NOT NULL
  );
  `,

  // 2: generalize from recruitment to any industry.
  // Existing workspaces keep the recruitment pipeline and texts they were using (saved explicitly,
  // so the new generic defaults don't change them). Roles and sender types get neutral names.
  `
  INSERT INTO settings (workspace_id, key, value)
    SELECT id, 'industry', '"recruitment"'::jsonb FROM workspaces
  ON CONFLICT DO NOTHING;
  INSERT INTO settings (workspace_id, key, value)
    SELECT id, 'stages', '["New", "Screening", "Interview", "Offer", "Hired", "Rejected"]'::jsonb FROM workspaces
  ON CONFLICT DO NOTHING;
  INSERT INTO settings (workspace_id, key, value)
    SELECT id, 'welcome_text', to_jsonb('Hi {{first_name}}, thanks for contacting the {{company}} recruitment team! A recruiter will reply shortly. Meanwhile, please tell us which role you are applying for and send your CV.'::text) FROM workspaces
  ON CONFLICT DO NOTHING;
  INSERT INTO settings (workspace_id, key, value)
    SELECT id, 'after_hours_text', to_jsonb('Thanks for your message, {{first_name}}! Our recruitment team is offline right now (working hours: {{hours}}). We''ll get back to you on the next working day.'::text) FROM workspaces
  ON CONFLICT DO NOTHING;

  ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
  UPDATE users SET role = 'agent' WHERE role = 'recruiter';
  ALTER TABLE users ALTER COLUMN role SET DEFAULT 'agent';
  ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('owner', 'admin', 'agent'));

  ALTER TABLE messages DROP CONSTRAINT IF EXISTS messages_sender_type_check;
  UPDATE messages SET sender_type = 'contact' WHERE sender_type = 'applicant';
  ALTER TABLE messages ADD CONSTRAINT messages_sender_type_check CHECK (sender_type IN ('contact', 'user', 'automation'));


  -- The built-in demo workspace is recreated on start as a general business (see seedDemoAccounts).
  DELETE FROM workspaces WHERE id IN (SELECT workspace_id FROM users WHERE lower(email) = 'owner@demo.test' AND NOT is_superadmin);
  `,

  // 3: more roles (permissions live in auth.js ROLES)
  `
  ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
  ALTER TABLE users ADD CONSTRAINT users_role_check
    CHECK (role IN ('owner', 'admin', 'manager', 'agent', 'limited_agent', 'viewer'));
  `,

  // 4: files the team sends. We keep our own copy, because Meta only keeps uploaded media for 30 days
  // and demo workspaces have no Meta account at all. messages.media_id is then "local:<id>".
  `
  CREATE TABLE media_files (
    id BIGSERIAL PRIMARY KEY,
    workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    contact_id BIGINT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    mime TEXT NOT NULL,
    filename TEXT,
    size INT NOT NULL,
    data BYTEA NOT NULL,
    created_at BIGINT NOT NULL
  );
  CREATE INDEX media_files_ws ON media_files (workspace_id);
  `,

  // 5: quoted replies and emoji reactions. WhatsApp allows one reaction per side on a message.
  `
  ALTER TABLE messages ADD COLUMN reply_to_id BIGINT REFERENCES messages(id) ON DELETE SET NULL;
  ALTER TABLE messages ADD COLUMN reaction_in TEXT;
  ALTER TABLE messages ADD COLUMN reaction_out TEXT;
  `,

  // 6: password reset and invite links. Only a hash of each link's token is stored.
  // users.invited_at is set while an invite is waiting to be accepted.
  // Sign-in tokens issued before users.sessions_valid_from stop working (set on password reset).
  `
  CREATE TABLE auth_tokens (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('reset', 'invite')),
    token_hash TEXT NOT NULL UNIQUE,
    expires_at BIGINT NOT NULL,
    created_at BIGINT NOT NULL
  );
  CREATE INDEX auth_tokens_user ON auth_tokens (user_id);
  ALTER TABLE users ADD COLUMN invited_at BIGINT;
  ALTER TABLE users ADD COLUMN sessions_valid_from BIGINT NOT NULL DEFAULT 0;
  `,

  // 7: custom contact fields. Values per contact, keyed by the field keys in the "contact_fields" setting.
  `
  ALTER TABLE contacts ADD COLUMN fields JSONB NOT NULL DEFAULT '{}';
  `,

  // 8: broadcasts. The recipient list is fixed when a broadcast is created; a worker sends it.
  `
  CREATE TABLE broadcasts (
    id BIGSERIAL PRIMARY KEY,
    workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    template_id BIGINT REFERENCES templates(id) ON DELETE SET NULL,
    template_name TEXT NOT NULL,
    params JSONB NOT NULL DEFAULT '[]',
    filter JSONB NOT NULL DEFAULT '{}',
    status TEXT NOT NULL CHECK (status IN ('sending', 'done', 'cancelled')),
    created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
    created_at BIGINT NOT NULL,
    finished_at BIGINT
  );
  CREATE INDEX broadcasts_ws ON broadcasts (workspace_id, created_at DESC);
  CREATE TABLE broadcast_recipients (
    id BIGSERIAL PRIMARY KEY,
    broadcast_id BIGINT NOT NULL REFERENCES broadcasts(id) ON DELETE CASCADE,
    workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    contact_id BIGINT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'cancelled')),
    message_id BIGINT REFERENCES messages(id) ON DELETE SET NULL,
    error TEXT,
    claimed_at BIGINT,
    sent_at BIGINT
  );
  CREATE INDEX broadcast_recipients_b ON broadcast_recipients (broadcast_id, status);
  CREATE INDEX broadcast_recipients_pending ON broadcast_recipients (id) WHERE status = 'pending';
  `,

  // 9: message rules can have conditions besides keywords, and can assign the conversation.
  // conditions: { when: 'first', hours: 'inside' | 'outside', stage, tag }, each one optional.
  `
  ALTER TABLE rules ADD COLUMN conditions JSONB NOT NULL DEFAULT '{}';
  ALTER TABLE rules ADD COLUMN assign_to BIGINT REFERENCES users(id) ON DELETE SET NULL;
  `,

  // 10: response-time target. waiting_since: the contact's oldest unanswered message.
  // sla_due_at: when that wait passes the workspace's target. sla_alerted_at: when it was flagged.
  `
  ALTER TABLE contacts ADD COLUMN waiting_since BIGINT;
  ALTER TABLE contacts ADD COLUMN sla_due_at BIGINT;
  ALTER TABLE contacts ADD COLUMN sla_alerted_at BIGINT;
  UPDATE contacts SET waiting_since = last_inbound_at
    WHERE status = 'open' AND last_inbound_at IS NOT NULL AND last_inbound_at > COALESCE(last_outbound_at, 0);
  CREATE INDEX contacts_sla_due ON contacts (sla_due_at) WHERE sla_due_at IS NOT NULL AND sla_alerted_at IS NULL;
  `,

  // 11: integrations. API keys act as the user who created them (only a hash is stored);
  // webhooks receive workspace events, signed with a secret that is stored encrypted.
  `
  CREATE TABLE api_keys (
    id BIGSERIAL PRIMARY KEY,
    workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,
    hint TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    last_used_at BIGINT
  );
  CREATE INDEX api_keys_ws ON api_keys (workspace_id);
  CREATE TABLE webhooks (
    id BIGSERIAL PRIMARY KEY,
    workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    url TEXT NOT NULL,
    events JSONB NOT NULL DEFAULT '[]',
    secret TEXT NOT NULL,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    failures INT NOT NULL DEFAULT 0,
    last_status INT,
    last_error TEXT,
    last_delivery_at BIGINT,
    created_at BIGINT NOT NULL
  );
  CREATE INDEX webhooks_ws ON webhooks (workspace_id);
  `,

  // 12: snooze. A snoozed conversation leaves the Open, Mine and Unassigned views until this time,
  // or until the contact writes again.
  `
  ALTER TABLE contacts ADD COLUMN snoozed_until BIGINT;
  CREATE INDEX contacts_snoozed ON contacts (snoozed_until) WHERE snoozed_until IS NOT NULL;
  `,
];

export async function migrate() {
  // An advisory lock stops two app instances from migrating at the same time.
  await tx(async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(727274)');
    await db.query('CREATE TABLE IF NOT EXISTS schema_migrations (version INT PRIMARY KEY, applied_at BIGINT NOT NULL)');
    const done = new Set((await db.all('SELECT version FROM schema_migrations')).map((r) => r.version));
    for (let i = 0; i < MIGRATIONS.length; i++) {
      const version = i + 1;
      if (done.has(version)) continue;
      await db.query(MIGRATIONS[i]);
      await db.run('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', version, Date.now());
      console.log(`[db] applied migration ${version}`);
    }
  });
}

// ---------- platform settings (not per workspace) ----------

export async function getPlatformSetting(key) {
  return (await get('SELECT value FROM platform_settings WHERE key = ?', key))?.value ?? null;
}
export async function setPlatformSetting(key, value) {
  await run(
    'INSERT INTO platform_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
    key,
    value
  );
}

// ---------- workspace settings ----------

export const DEFAULT_SETTINGS = {
  company_name: 'Our Company',
  industry: 'general',
  stages: ['New', 'In progress', 'Waiting on customer', 'Won', 'Lost'],
  // Extra details kept per contact, shown in the side panel and used as CSV columns.
  contact_fields: [
    { key: 'email', label: 'Email' },
    { key: 'company', label: 'Company' },
  ],
  auto_assign: 'round_robin', // off | round_robin | least_busy
  // Response-time target: minutes a contact may wait for a reply (0 = off).
  sla_minutes: 0,
  sla_business_hours: true, // only count minutes inside business hours
  sla_escalation: 'none', // none (flag only) | queue (back to unassigned) | user (assign to sla_escalate_to)
  sla_escalate_to: null,
  welcome_enabled: true,
  welcome_text: 'Hi {{first_name}}, thanks for contacting {{company}}! Someone from our team will reply shortly. How can we help?',
  after_hours_enabled: true,
  after_hours_text:
    "Thanks for your message, {{first_name}}! Our team is offline right now (working hours: {{hours}}). We'll get back to you on the next working day.",
  business_hours: { timezone: 'UTC', days: [1, 2, 3, 4, 5], start: '09:00', end: '18:00' },
};

const PRIVATE_KEYS = new Set(['rr_last_user_id']);

export async function getSetting(ws, key, fallback) {
  const row = await get('SELECT value FROM settings WHERE workspace_id = ? AND key = ?', ws, key);
  if (row) return row.value;
  return key in DEFAULT_SETTINGS ? structuredClone(DEFAULT_SETTINGS[key]) : fallback;
}

export async function setSetting(ws, key, value) {
  await run(
    `INSERT INTO settings (workspace_id, key, value) VALUES (?, ?, ?::jsonb)
     ON CONFLICT (workspace_id, key) DO UPDATE SET value = EXCLUDED.value`,
    ws,
    key,
    JSON.stringify(value)
  );
}

export async function getPublicSettings(ws) {
  const out = structuredClone(DEFAULT_SETTINGS);
  for (const row of await all('SELECT key, value FROM settings WHERE workspace_id = ?', ws)) {
    if (!PRIVATE_KEYS.has(row.key) && row.key in DEFAULT_SETTINGS) out[row.key] = row.value;
  }
  return out;
}
