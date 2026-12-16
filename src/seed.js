// Starter content for a new workspace, so the inbox is useful from minute one.
// What gets seeded depends on the industry picked at sign-up (see industries.js).
import { get, run, setSetting } from './db.js';
import { now } from './util.js';
import { INDUSTRIES, DEFAULT_INDUSTRY, industryOf } from './industries.js';

export async function seedWorkspace(ws, industry = DEFAULT_INDUSTRY) {
  const key = INDUSTRIES[industry] ? industry : DEFAULT_INDUSTRY;
  const pack = industryOf(key);

  // Saved explicitly, so later changes to the packs never move an existing workspace's pipeline.
  if (!(await get("SELECT 1 FROM settings WHERE workspace_id = ? AND key = 'stages'", ws))) {
    await setSetting(ws, 'industry', key);
    await setSetting(ws, 'stages', pack.stages);
    await setSetting(ws, 'welcome_text', pack.welcome_text);
    await setSetting(ws, 'after_hours_text', pack.after_hours_text);
  }

  if ((await get('SELECT COUNT(*) AS n FROM canned WHERE workspace_id = ?', ws)).n === 0) {
    for (const [title, body] of pack.canned) {
      await run('INSERT INTO canned (workspace_id, title, body, created_at) VALUES (?, ?, ?, ?)', ws, title, body, now());
    }
  }

  if ((await get('SELECT COUNT(*) AS n FROM rules WHERE workspace_id = ?', ws)).n === 0) {
    const r = pack.rule;
    await run(
      `INSERT INTO rules (workspace_id, name, kind, active, keywords, match_type, reply_text, set_stage, add_tag, created_at)
       VALUES (?, ?, 'keyword', TRUE, ?, 'contains', ?, ?, ?, ?)`,
      ws, r.name, r.keywords, r.reply, r.stage, r.tag, now()
    );
  }

  // A sample template so the template features can be tried in demo mode.
  // Real templates come from "Sync from Meta" once a number is connected.
  if ((await get('SELECT COUNT(*) AS n FROM templates WHERE workspace_id = ?', ws)).n === 0) {
    await run(
      `INSERT INTO templates (workspace_id, name, language, category, body, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      ws, pack.template.name, 'en_US', 'demo', pack.template.body, now()
    );
  }
}
