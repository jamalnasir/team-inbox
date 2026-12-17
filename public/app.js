/* Team Inbox: shared WhatsApp inbox for any team (no build step, plain ES modules). */

// ---------- tiny DOM helpers ----------
const $ = (sel, root = document) => root.querySelector(sel);

/** h('div', {class: 'x', onclick}, ...children). Text is always inserted as text, never HTML. */
function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (['value', 'checked', 'disabled', 'selected', 'textContent'].includes(k)) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  // A control whose only label is a tooltip (icon buttons, bare selects and inputs) gets it as its
  // accessible name too. Buttons with real text keep that text as their name.
  if (attrs?.title && !attrs['aria-label'] && (['SELECT', 'INPUT', 'TEXTAREA'].includes(el.tagName) || (el.tagName === 'BUTTON' && !/[\p{L}\p{N}]/u.test(el.textContent)))) {
    el.setAttribute('aria-label', attrs.title);
  }
  return el;
}

/** Say something to screen-reader users without showing it. */
function announce(text) {
  const live = $('#sr-live');
  if (!live) return;
  live.textContent = '';
  setTimeout(() => (live.textContent = text), 50);
}

const debounce = (fn, ms) => {
  let t;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
};
const throttle = (fn, ms) => {
  let last = 0;
  return (...a) => {
    if (Date.now() - last > ms) {
      last = Date.now();
      fn(...a);
    }
  };
};

// ---------- state ----------
const state = {
  token: localStorage.getItem('hi_token'),
  user: null,
  users: [],
  settings: {},
  templates: [],
  canned: [],
  whatsapp: { mock: false },
  workspace: null,
  config: { signupEnabled: true },
  contacts: [],
  counts: {},
  filter: 'open',
  stage: '',
  q: '',
  current: null,
  detail: null,
  presence: { online: [], viewing: {} },
  view: 'inbox',
  settingsTab: null,
};
let socket = null;
let composerMode = 'reply';
let sidePending = false;
/** File picked, pasted or dropped into the composer, waiting to be sent: { cid, file }. */
let pendingFile = null;
/** Message being quoted in the next reply: { cid, id }. */
let replyTo = null;
const REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];

/** Unsent composer text per conversation, kept across chat switches and reloads. */
const DRAFTS_KEY = 'hi_drafts';
const drafts = (() => {
  try {
    return new Map(Object.entries(JSON.parse(localStorage.getItem(DRAFTS_KEY) || '{}')));
  } catch {
    return new Map();
  }
})();
const draftKey = (cid) => `${state.user?.id}:${cid}`;
const getDraft = (cid) => drafts.get(draftKey(cid));
function setDraft(cid, text, mode) {
  if (!cid || !state.user) return;
  const had = drafts.has(draftKey(cid));
  if (text.trim()) drafts.set(draftKey(cid), { text, mode });
  else drafts.delete(draftKey(cid));
  try {
    localStorage.setItem(DRAFTS_KEY, JSON.stringify(Object.fromEntries(drafts)));
  } catch {}
  if (had !== drafts.has(draftKey(cid))) renderList();
}
const typingTimers = new Map();

/** Permission checks mirror the server's role table (auth.js ROLES); the server enforces them. */
const can = (perm) => !!state.user?.permissions?.includes(perm);
const MANAGE_PERMS = ['reports', 'automations', 'settings', 'team', 'billing'];
const roleLabel = (key) => (state.config.roles || []).find((r) => r.key === key)?.label || key;
const hasAccess = () => state.workspace?.access?.ok !== false;
const activeUsers = () => state.users.filter((u) => u.active);

// ---------- API ----------
async function api(method, path, body) {
  const res = await fetch('/api' + path, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(state.token ? { Authorization: 'Bearer ' + state.token } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401 && !path.startsWith('/auth/')) {
    logout();
    throw new Error('Your session expired. Please sign in again.');
  }
  if (res.status === 402 && state.workspace) {
    // Trial ended or workspace suspended while the app was open: show the lock screen.
    refreshAccess();
  }
  const isJson = (res.headers.get('content-type') || '').includes('json');
  const data = isJson ? await res.json() : await res.blob();
  if (!res.ok) throw new Error((isJson && data.error) || res.statusText);
  return data;
}

// ---------- formatting ----------
const sameDay = (a, b) => a.toDateString() === b.toDateString();
const fmtTime = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const fmtDateTime = (t) => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
function fmtDay(t) {
  const d = new Date(t);
  const today = new Date();
  const yest = new Date(Date.now() - 86400000);
  if (sameDay(d, today)) return 'Today';
  if (sameDay(d, yest)) return 'Yesterday';
  return d.toLocaleDateString([], {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: d.getFullYear() !== today.getFullYear() ? 'numeric' : undefined,
  });
}
function fmtListTime(t) {
  if (!t) return '';
  const d = new Date(t);
  if (sameDay(d, new Date())) return fmtTime(t);
  if (Date.now() - t < 6 * 86400000) return d.toLocaleDateString([], { weekday: 'short' });
  return d.toLocaleDateString([], { day: 'numeric', month: 'short' });
}
function fmtDuration(ms) {
  if (ms == null) return '—';
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m} min`;
  const hrs = Math.floor(m / 60);
  return hrs < 48 ? `${hrs} h ${m % 60} min` : `${Math.round(hrs / 24)} days`;
}
const displayName = (c) => c.name || c.profile_name || `+${c.wa_id}`;
function initials(name) {
  const parts = String(name).replace(/[^\p{L}\p{N} ]/gu, '').trim().split(/\s+/);
  return ((parts[0]?.[0] || '#') + (parts[1]?.[0] || '')).toUpperCase();
}
function colorFor(seed) {
  let hsh = 0;
  for (const ch of String(seed)) hsh = (hsh * 31 + ch.charCodeAt(0)) >>> 0;
  return `hsl(${hsh % 360} 45% 45%)`;
}
const avatar = (c, size = '') => h('div', { class: `avatar ${size}`, 'aria-hidden': 'true', style: `background:${colorFor(c.wa_id)}` }, initials(displayName(c)));
const userAvatar = (u) => h('div', { class: 'avatar', style: `background:${colorFor('u' + u.id)}`, title: u.name }, initials(u.name));
const isSnoozed = (c) => c.status === 'open' && !!c.snoozed_until && c.snoozed_until > Date.now();
const fmtUntil = (t) => new Date(t).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const snoozePill = (c) => (isSnoozed(c) ? h('span', { class: 'pill pill-snoozed', title: 'Hidden from Open until then, or until the contact writes' }, `💤 until ${fmtUntil(c.snoozed_until)}`) : null);

/** Snooze choices, counted from now in the viewer's own time zone. */
function snoozeOptions() {
  const at = (days, hour) => {
    const d = new Date();
    d.setDate(d.getDate() + days);
    d.setHours(hour, 0, 0, 0);
    return d.getTime();
  };
  const toMonday = (8 - new Date().getDay()) % 7 || 7;
  return [
    ['In 1 hour', Date.now() + 3600_000],
    ['In 3 hours', Date.now() + 3 * 3600_000],
    ['Tomorrow, 9:00', at(1, 9)],
    ['Next Monday, 9:00', at(toMonday, 9)],
  ];
}

function openSnooze(anchor) {
  const custom = h('input', { class: 'input input-sm', type: 'datetime-local', 'aria-label': 'Snooze until a date and time', min: toLocalInput(Date.now()) });
  const snooze = (until) => {
    closePopover();
    patchContact({ snoozed_until: until });
  };
  openPopover(
    anchor,
    h(
      'div',
      {},
      snoozeOptions().map(([label, t]) => h('button', { class: 'popover-item', onclick: () => snooze(t) }, h('strong', {}, label), h('span', {}, fmtUntil(t)))),
      h(
        'div',
        { class: 'snooze-custom' },
        custom,
        h(
          'button',
          {
            class: 'btn btn-sm',
            onclick: () => {
              const t = new Date(custom.value).getTime();
              if (!t || t <= Date.now()) return toast('Choose a time in the future', 'error');
              snooze(t);
            },
          },
          'Snooze'
        )
      )
    ),
    { below: true }
  );
}

// ----- selecting several conversations -----
let selecting = false;
const selected = new Set();
let bulkBusy = false;
function setSelecting(on) {
  selecting = on;
  selected.clear();
  renderList();
}

/** Apply one change to every selected conversation, a few at a time. */
async function bulkApply(label, change) {
  const ids = [...selected];
  if (!ids.length) return;
  bulkBusy = true;
  renderBulkBar();
  let failed = 0;
  let firstError = '';
  const queue = ids.slice();
  // The list reloads while changes come in, so work from the conversations as they are now.
  const before = new Map(state.contacts.map((c) => [c.id, c]));
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let id = queue.shift(); id != null; id = queue.shift()) {
        const c = before.get(id);
        const body = c && change(c);
        if (!body) continue; // nothing to change for this one
        try {
          await api('PATCH', `/contacts/${id}`, body);
        } catch (e) {
          failed++;
          firstError ||= e.message;
        }
      }
    })
  );
  toast(failed ? `${label}: ${ids.length - failed} done, ${failed} failed (${firstError})` : `${label}: ${ids.length} conversation${ids.length === 1 ? '' : 's'}`, failed ? 'error' : '');
  bulkBusy = false;
  setSelecting(false);
  loadContacts();
}

function renderBulkBar() {
  const bar = $('#bulk-bar');
  if (!bar) return;
  bar.classList.toggle('hidden', !selecting);
  if (!selecting) return bar.replaceChildren();
  const n = selected.size;
  const assignable = can('inbox.assign') ? activeUsers() : activeUsers().filter((u) => u.id === state.user.id);
  const assign = h(
    'select',
    {
      class: 'input input-sm',
      disabled: !n,
      'aria-label': 'Assign selected conversations',
      onchange: (e) => {
        const v = e.target.value;
        if (!v) return;
        const to = v === 'none' ? null : Number(v);
        bulkApply(to ? `Assigned to ${activeUsers().find((u) => u.id === to)?.name}` : 'Unassigned', (c) => (c.assigned_to === to ? null : { assigned_to: to }));
      },
    },
    h('option', { value: '' }, 'Assign to…'),
    h('option', { value: 'none' }, 'Nobody (unassign)'),
    assignable.map((u) => h('option', { value: u.id }, u.id === state.user.id ? `${u.name} (me)` : u.name))
  );
  const tag = h('input', {
    class: 'input input-sm',
    placeholder: 'Add tag, Enter',
    disabled: !n,
    maxlength: '40',
    'aria-label': 'Add a tag to selected conversations',
    onkeydown: (e) => {
      const v = e.target.value.trim();
      if (e.key !== 'Enter' || !v) return;
      bulkApply(`Tagged "${v}"`, (c) => (c.tags.includes(v) ? null : { tags: [...c.tags, v] }));
    },
  });
  const allLoaded = state.contacts.length && state.contacts.every((c) => selected.has(c.id));
  bar.replaceChildren(
    h(
      'div',
      { class: 'bulk-row' },
      h('strong', {}, `${n} selected`),
      h(
        'button',
        {
          class: 'btn btn-ghost btn-sm',
          onclick: () => {
            if (allLoaded) selected.clear();
            else state.contacts.forEach((c) => selected.add(c.id));
            renderList();
          },
        },
        allLoaded ? 'Select none' : `Select all ${state.contacts.length}`
      ),
      h('button', { class: 'btn btn-ghost btn-sm', onclick: () => setSelecting(false) }, 'Done')
    ),
    h(
      'div',
      { class: 'bulk-row' },
      assign,
      tag,
      state.filter === 'closed'
        ? h('button', { class: 'btn btn-sm', disabled: !n, onclick: () => bulkApply('Reopened', (c) => (c.status === 'open' ? null : { status: 'open' })) }, 'Reopen')
        : h('button', { class: 'btn btn-sm', disabled: !n, onclick: () => bulkApply('Closed', (c) => (c.status === 'closed' ? null : { status: 'closed' })) }, 'Close')
    )
  );
  // The list redraws while a bulk change runs; keep the controls locked until it is done.
  if (bulkBusy) bar.querySelectorAll('button, select, input').forEach((el) => (el.disabled = true));
}

/** Waiting for a reply longer than the workspace's response target. */
const isOverdue = (c) => c.status === 'open' && !!c.sla_due_at && Date.now() >= c.sla_due_at;
const overduePill = (c) =>
  isOverdue(c)
    ? h('span', { class: 'pill pill-overdue', title: `Waiting for a reply since ${fmtDateTime(c.waiting_since)}, longer than your ${state.settings.sla_minutes}-minute target` }, `⏱ ${fmtDuration(Date.now() - c.waiting_since)}`)
    : null;
const paramCount = (body) => Math.max(0, ...[...String(body).matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => Number(m[1])));

/** Same placeholders the server fills in automation texts, for quick replies typed by a team member. */
function fillLocal(text, c = state.detail?.contact, agent = state.user?.name || '') {
  const full = (c?.name || c?.profile_name || '').trim();
  const vars = {
    name: full || 'there',
    first_name: full.split(/\s+/)[0] || 'there',
    company: state.settings.company_name,
    agent,
    recruiter: agent,
  };
  return String(text).replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (m, k) => (k in vars ? vars[k] : m));
}

// ---------- toasts, modal, popover ----------
function toast(msg, type = '') {
  const el = h('div', { class: `toast ${type ? 'toast-' + type : ''}`, role: type === 'error' ? 'alert' : null }, msg);
  $('#toasts').append(el);
  setTimeout(() => el.remove(), type === 'error' ? 6000 : 3500);
}

// Focus goes back to where it was when a dialog closes, however it was closed.
let modalReturn = null;
new MutationObserver(() => {
  if ($('#modal-root').children.length || !modalReturn) return;
  const el = modalReturn;
  modalReturn = null;
  if (el.isConnected) el.focus();
}).observe($('#modal-root'), { childList: true });

function modal({ title, body, actions = [], wide = false }) {
  const root = $('#modal-root');
  if (!root.children.length) modalReturn = document.activeElement;
  const close = () => root.replaceChildren();
  const foot = actions.length
    ? h(
        'div',
        { class: 'modal-foot' },
        actions.map((a) =>
          h(
            'button',
            {
              class: `btn ${a.primary ? 'btn-primary' : a.danger ? 'btn-danger' : 'btn-ghost'}`,
              onclick: async (e) => {
                if (!a.onClick) return close();
                const btn = e.currentTarget;
                btn.disabled = true;
                try {
                  if ((await a.onClick()) !== false) close();
                } catch (err) {
                  toast(err.message, 'error');
                } finally {
                  btn.disabled = false;
                }
              },
            },
            a.label
          )
        )
      )
    : null;
  const box = h(
    'div',
    {
      class: `modal ${wide ? 'modal-wide' : ''}`,
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'modal-title',
      // Tab stays inside the dialog.
      onkeydown: (e) => {
        if (e.key !== 'Tab') return;
        const items = [...box.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter((el) => !el.disabled && el.offsetParent !== null);
        if (!items.length) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      },
    },
    h('div', { class: 'modal-head' }, h('h3', { id: 'modal-title' }, title), h('button', { class: 'icon-btn', onclick: close, 'aria-label': 'Close' }, '✕')),
    h('div', { class: 'modal-body' }, body),
    foot
  );
  root.replaceChildren(h('div', { class: 'modal-backdrop', onmousedown: (e) => e.target === e.currentTarget && close() }, box));
  setTimeout(() => (box.querySelector('.modal-body input:not([type=checkbox]):not([type=radio]):not([type=file]), .modal-body textarea, .modal-body select') || box.querySelector('.modal-foot .btn-primary, .modal-foot button, .modal-head button'))?.focus());
  return close;
}

function confirmModal(title, text, label = 'Confirm', danger = true) {
  return new Promise((resolve) => {
    let done = false;
    const close = modal({
      title,
      body: h('p', { style: 'margin:0' }, text),
      actions: [
        { label: 'Cancel' },
        { label, danger, primary: !danger, onClick: () => ((done = true), resolve(true)) },
      ],
    });
    const root = $('#modal-root');
    const obs = new MutationObserver(() => {
      if (!root.children.length) {
        obs.disconnect();
        if (!done) resolve(false);
      }
    });
    obs.observe(root, { childList: true });
    void close;
  });
}

let popoverEl = null;
let popoverAnchor = null;
function closePopover() {
  if (popoverEl?.contains(document.activeElement) && popoverAnchor?.isConnected) popoverAnchor.focus();
  popoverEl?.remove();
  popoverEl = null;
  popoverAnchor = null;
}
/** Popover above the anchor (composer menus), or with { below: true } a right-aligned menu under it (top bar). */
function openPopover(anchor, content, { below = false } = {}) {
  closePopover();
  const r = anchor.getBoundingClientRect();
  popoverEl = h('div', { class: below ? 'popover popover-menu' : 'popover' }, content);
  popoverAnchor = anchor;
  if (below) {
    // Right-aligned to the anchor, but always fully on screen.
    const w = Math.min(260, window.innerWidth - 16);
    popoverEl.style.width = w + 'px';
    popoverEl.style.top = r.bottom + 6 + 'px';
    popoverEl.style.left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8)) + 'px';
  } else {
    popoverEl.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 350)) + 'px';
    popoverEl.style.bottom = window.innerHeight - r.top + 6 + 'px';
  }
  document.body.append(popoverEl);
}
/** Click handler for a button that opens and closes the same menu. */
const togglePopover = (build) => (e) => {
  const anchor = e.currentTarget;
  if (popoverEl && popoverAnchor === anchor) return closePopover();
  openPopover(anchor, build(), { below: true });
};
document.addEventListener('mousedown', (e) => {
  if (popoverEl && !popoverEl.contains(e.target) && !popoverAnchor?.contains(e.target)) closePopover();
});
document.addEventListener('keydown', (e) => {
  if (popoverEl && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
    const items = [...popoverEl.querySelectorAll('button')];
    if (items.length) {
      e.preventDefault();
      const i = items.indexOf(document.activeElement);
      items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
    }
    return;
  }
  if (e.key === 'Escape') {
    if (popoverEl) {
      const back = popoverAnchor;
      closePopover();
      if (back?.id === 'btn-quick') $('#composer-input')?.focus();
    } else $('#modal-root').replaceChildren();
    return;
  }
  if (!state.user || $('#modal-root')?.firstChild) return;
  // Ctrl/Cmd+K: jump to the conversation search.
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    if (state.view !== 'inbox') showInbox();
    const q = $('#list-search');
    q?.focus();
    q?.select();
    return;
  }
  // Alt+Up / Alt+Down: previous / next conversation in the list.
  if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && state.view === 'inbox' && state.contacts.length) {
    e.preventDefault();
    const i = state.contacts.findIndex((c) => c.id === state.current);
    const next = i < 0 ? 0 : Math.max(0, Math.min(state.contacts.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
    if (state.contacts[next].id !== state.current) openContact(state.contacts[next].id);
  }
});

const field = (label, control, hint) => h('label', { class: 'field' }, h('span', {}, label), control, hint ? h('span', { class: 'hint' }, hint) : null);

const appName = () => state.config.appName || 'Team Inbox';
const industrySample = () =>
  (state.config.industries || []).find((i) => i.key === state.settings?.industry)?.sample || {
    text: 'Hi, can you send me your pricing?',
    keyword: 'price',
  };

// ---------- auth ----------
let authMode = location.hash === '#signup' ? 'signup' : 'login';

/** One-time link screens: "#reset/<token>" from a password reset email, "#invite/<token>" from a team invite. */
const linkToken = () => location.hash.match(/^#(?:reset|invite)\/([\w-]+)/)?.[1] || null;

async function renderLinkScreen(token) {
  const wrap = (...children) => $('#app').replaceChildren(h('div', { class: 'login-wrap' }, h('div', { class: 'login-card' }, h('div', { class: 'logo' }, logoSvg()), ...children)));
  const toSignIn = h(
    'p',
    { class: 'muted small', style: 'margin:14px 0 0;text-align:center' },
    h(
      'a',
      {
        href: '#',
        onclick: (e) => {
          e.preventDefault();
          history.replaceState(null, '', location.pathname);
          authMode = 'login';
          boot();
        },
      },
      'Back to sign in'
    )
  );
  let link;
  try {
    link = await api('GET', `/auth/link/${encodeURIComponent(token)}`);
  } catch (e) {
    return wrap(h('h1', {}, 'This link no longer works'), h('p', { class: 'muted' }, e.message), toSignIn);
  }
  const invite = link.kind === 'invite';
  const err = h('div', { class: 'form-error' });
  const name = h('input', { class: 'input', autocomplete: 'name', required: true, value: link.name });
  const password = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', required: true, minlength: '8' });
  const btn = h('button', { class: 'btn btn-primary', type: 'submit' }, invite ? 'Join the team' : 'Save and sign in');
  $('#app').replaceChildren(
    h(
      'div',
      { class: 'login-wrap' },
      h(
        'form',
        {
          class: 'login-card',
          onsubmit: async (e) => {
            e.preventDefault();
            btn.disabled = true;
            err.textContent = '';
            try {
              const r = await api('POST', '/auth/link', { token, password: password.value, ...(invite ? { name: name.value } : {}) });
              history.replaceState(null, '', location.pathname);
              socket?.disconnect();
              socket = null;
              await finishSignIn(r.token);
            } catch (ex) {
              err.textContent = ex.message;
              btn.disabled = false;
            }
          },
        },
        h('div', { class: 'logo' }, logoSvg()),
        h('h1', {}, invite ? `Join ${link.workspace}` : 'Choose a new password'),
        h('p', { class: 'muted' }, invite ? `You were invited as ${link.email}. Choose a password to finish.` : `For ${link.email}. Other devices will be signed out.`),
        invite ? field('Your name', name) : null,
        field(invite ? 'Password' : 'New password', password, 'At least 8 characters.'),
        err,
        btn,
        toSignIn
      )
    )
  );
  password.focus();
}

function renderForgot() {
  const err = h('div', { class: 'form-error' });
  const email = h('input', { class: 'input', type: 'email', autocomplete: 'username', required: true });
  const btn = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Send reset link');
  const back = h(
    'p',
    { class: 'muted small', style: 'margin:14px 0 0;text-align:center' },
    h(
      'a',
      {
        href: '#',
        onclick: (e) => {
          e.preventDefault();
          authMode = 'login';
          renderLogin();
        },
      },
      'Back to sign in'
    )
  );
  const form = h(
    'form',
    {
      class: 'login-card',
      onsubmit: async (e) => {
        e.preventDefault();
        btn.disabled = true;
        err.textContent = '';
        try {
          await api('POST', '/auth/forgot', { email: email.value });
          form.replaceChildren(
            h('div', { class: 'logo' }, logoSvg()),
            h('h1', {}, 'Check your email'),
            h('p', { class: 'muted' }, `If ${email.value} has an account, a link to choose a new password is on its way. It expires in 1 hour.`),
            state.config.mail === 'console' ? h('p', { class: 'muted small' }, 'Development: no mail server is set, so the email was printed in the server log.') : null,
            back
          );
        } catch (ex) {
          err.textContent = ex.message;
          btn.disabled = false;
        }
      },
    },
    h('div', { class: 'logo' }, logoSvg()),
    h('h1', {}, 'Forgot your password?'),
    h('p', { class: 'muted' }, 'Enter your work email and we will send you a link to choose a new one.'),
    field('Work email', email),
    err,
    btn,
    back
  );
  $('#app').replaceChildren(h('div', { class: 'login-wrap' }, form));
  email.focus();
}

function renderLogin(message = '') {
  if (authMode === 'forgot') return renderForgot();
  const signup = authMode === 'signup' && state.config.signupEnabled;
  const err = h('div', { class: 'form-error', role: 'alert' }, message);
  const company = h('input', { class: 'input', autocomplete: 'organization', required: true, placeholder: 'Acme Ltd' });
  const name = h('input', { class: 'input', autocomplete: 'name', required: true });
  const industry = h(
    'select',
    { class: 'input' },
    (state.config.industries || []).map((i) => h('option', { value: i.key }, i.label))
  );
  const email = h('input', { class: 'input', type: 'email', autocomplete: 'username', required: true });
  const password = h('input', {
    class: 'input',
    type: 'password',
    autocomplete: signup ? 'new-password' : 'current-password',
    required: true,
    minlength: signup ? '8' : null,
  });
  const btn = h('button', { class: 'btn btn-primary', type: 'submit' }, signup ? 'Create workspace' : 'Sign in');
  const switchMode = (mode) => (e) => {
    e.preventDefault();
    authMode = mode;
    history.replaceState(null, '', mode === 'signup' ? '#signup' : location.pathname);
    renderLogin();
  };
  const form = h(
    'form',
    {
      class: 'login-card',
      onsubmit: async (e) => {
        e.preventDefault();
        btn.disabled = true;
        err.textContent = '';
        try {
          const r = signup
            ? await api('POST', '/auth/signup', { company: company.value, industry: industry.value, name: name.value, email: email.value, password: password.value })
            : await api('POST', '/auth/login', { email: email.value, password: password.value });
          if (signup) history.replaceState(null, '', location.pathname);
          await finishSignIn(r.token);
        } catch (ex) {
          err.textContent = ex.message;
        } finally {
          btn.disabled = false;
        }
      },
    },
    h('div', { class: 'logo' }, logoSvg()),
    h('h1', {}, signup ? 'Start your free trial' : appName()),
    h(
      'p',
      { class: 'muted' },
      signup
        ? `One WhatsApp number for your whole team. ${state.config.trialDays || 14} days free, no card needed.`
        : 'Sign in to your team’s WhatsApp inbox'
    ),
    signup ? field('Company name', company) : null,
    signup && state.config.industries?.length ? field('Industry', industry, 'Sets up pipeline stages, quick replies and automations for your field. You can change them all later.') : null,
    signup ? field('Your name', name) : null,
    field('Work email', email),
    field('Password', password, signup ? 'At least 8 characters.' : null),
    err,
    btn,
    !signup && state.config.mail && state.config.mail !== 'off'
      ? h('p', { class: 'small', style: 'margin:10px 0 0;text-align:center' }, h('a', { href: '#', onclick: switchMode('forgot') }, 'Forgot your password?'))
      : null,
    !signup && state.config.demoAccounts?.length ? demoSignIns(err) : null,
    state.config.signupEnabled
      ? h(
          'p',
          { class: 'muted small', style: 'margin:14px 0 0;text-align:center' },
          signup ? 'Already have an account? ' : 'New here? ',
          h('a', { href: '#', onclick: switchMode(signup ? 'login' : 'signup') }, signup ? 'Sign in' : 'Create a workspace')
        )
      : null
  );
  $('#app').replaceChildren(h('div', { class: 'login-wrap' }, form));
  (signup ? company : email).focus();
}

async function finishSignIn(token) {
  state.token = token;
  localStorage.setItem('hi_token', token);
  await boot();
}

const DEMO_ROLE_HINT = {
  owner: 'Everything, incl. billing',
  admin: 'Team, settings, automations',
  manager: 'All chats, dashboard, automations',
  agent: 'Works every chat',
  limited_agent: 'Own and unassigned chats only',
  viewer: 'Read-only',
};

function demoSignIns(err) {
  const buttons = state.config.demoAccounts.map((a) =>
    h(
      'button',
      {
        class: 'btn demo-signin',
        type: 'button',
        title: `Sign in as ${a.email}`,
        onclick: async (e) => {
          const b = e.currentTarget;
          b.disabled = true;
          err.textContent = '';
          try {
            const r = await api('POST', '/auth/demo', { email: a.email });
            await finishSignIn(r.token);
          } catch (ex) {
            err.textContent = ex.message;
            b.disabled = false;
          }
        },
      },
      h('span', { class: 'demo-role' }, roleLabel(a.role)),
      h('span', { class: 'muted small' }, DEMO_ROLE_HINT[a.role] || a.name)
    )
  );
  return h(
    'div',
    { class: 'demo-signins' },
    h('div', { class: 'demo-divider' }, h('span', {}, 'or try a demo account')),
    ...buttons
  );
}

function logoSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 32 32');
  svg.setAttribute('width', '18');
  svg.setAttribute('height', '18');
  for (const [y, w] of [[10, 16], [16, 12], [22, 7]]) {
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', `M6 ${y}h${w}`);
    p.setAttribute('stroke', 'white');
    p.setAttribute('stroke-width', '3');
    p.setAttribute('stroke-linecap', 'round');
    svg.append(p);
  }
  return svg;
}

function logout() {
  localStorage.removeItem('hi_token');
  state.token = null;
  state.user = null;
  state.current = null;
  state.detail = null;
  socket?.disconnect();
  socket = null;
  history.replaceState(null, '', location.pathname);
  renderLogin();
}

// ---------- boot ----------
async function boot() {
  state.config = await api('GET', '/config').catch(() => state.config);
  if (linkToken()) return renderLinkScreen(linkToken());
  if (!state.token) return renderLogin();
  let b;
  try {
    b = await api('GET', '/bootstrap');
  } catch (e) {
    return renderLogin(state.token ? '' : e.message);
  }
  Object.assign(state, b);
  connectSocket();
  const m = location.hash.match(/^#c\/(\d+)/);
  const s = location.hash.match(/^#settings(?:\/(\w+))?/);
  if (s) {
    state.view = 'settings';
    state.settingsTab = s[1] || state.settingsTab;
    if (/checkout=success/.test(location.hash)) toast('Thanks! Your subscription is being activated.');
  }
  if (!hasAccess()) {
    state.view = 'settings';
    state.settingsTab = can('billing') ? 'billing' : null;
  }
  renderShell();
  if (state.view === 'inbox') await loadContacts();
  if (m && state.view === 'inbox') openContact(Number(m[1]));
}

/** Re-read the workspace's access (trial/plan/suspension) and re-render if it changed. */
const refreshAccess = debounce(async () => {
  try {
    const b = await api('GET', '/bootstrap');
    const changed = b.workspace.access.ok !== state.workspace?.access?.ok;
    Object.assign(state, b);
    if (changed) {
      if (!hasAccess()) {
        state.view = 'settings';
        state.settingsTab = can('billing') ? 'billing' : null;
      }
      renderShell();
    }
  } catch {
    /* ignore */
  }
}, 300);

function connectSocket() {
  socket?.disconnect();
  socket = io({ auth: { token: state.token } });
  socket.on('connect_error', (e) => {
    if (e.message === 'unauthorized') logout();
  });
  socket.on('disconnect', (reason) => {
    // The server drops the connection when this user's role changes or they are deactivated.
    if (reason === 'io server disconnect') boot().catch(() => {});
  });
  socket.on('connect', () => {
    if (state.current) socket.emit('viewing', state.current);
    if (state.view === 'inbox') loadContacts();
  });
  socket.on('presence', (p) => {
    state.presence = p;
    renderOnline();
    renderList();
    if (state.detail) renderChatHead();
  });
  socket.on('contact:update', (c) => {
    refreshOnboarding();
    const i = state.contacts.findIndex((x) => x.id === c.id);
    if (i >= 0) state.contacts[i] = c;
    if (state.detail?.contact.id === c.id) {
      state.detail.contact = c;
      renderChatHead();
      renderSide();
      updateComposerState();
    }
    renderList();
    reloadListSoon();
  });
  socket.on('contact:delete', ({ id }) => {
    state.contacts = state.contacts.filter((c) => c.id !== id);
    if (state.current === id) closeChat();
    renderList();
  });
  socket.on('message:new', (m) => {
    upsertDetail('messages', m);
    if (m.direction === 'in') {
      const from = state.contacts.find((x) => x.id === m.contact_id);
      announce(`New message${from ? ` from ${displayName(from)}` : ''}: ${m.body || m.type}`);
      notify(m);
      if (state.current === m.contact_id && !document.hidden) markReadSoon(m.contact_id);
    }
  });
  socket.on('message:update', (m) => upsertDetail('messages', m));
  socket.on('note:new', (n) => upsertDetail('notes', n));
  socket.on('snooze:ended', (d) => {
    if (d.assigned_to == null || d.assigned_to === state.user.id) toast(`${d.name} is back from snooze`);
  });
  socket.on('sla:overdue', (d) => {
    // Tell the person who has the chat, anyone when it is unassigned, and those who oversee the team.
    if (d.assigned_to == null || d.assigned_to === state.user.id || can('reports')) {
      toast(`${d.name} has been waiting longer than ${d.minutes} min for a reply`, 'error');
    }
  });
  socket.on('event:new', (e) => upsertDetail('events', e));
  socket.on('followup:update', (f) => {
    if (state.detail?.contact.id !== f.contact_id) return;
    const list = state.detail.followups;
    const i = list.findIndex((x) => x.id === f.id);
    if (i >= 0) list[i] = f;
    else list.unshift(f);
    renderSide();
  });
  socket.on('typing', ({ contactId, user }) => {
    if (contactId !== state.current || user.id === state.user.id) return;
    clearTimeout(typingTimers.get(user.id));
    typingTimers.set(user.id, setTimeout(() => (typingTimers.delete(user.id), renderTyping()), 3500));
    renderTyping(user.name);
  });
  socket.on('settings:update', (s) => (state.settings = s));
  socket.on('templates:update', (t) => (state.templates = t));
  socket.on('canned:update', (c) => (state.canned = c));
  socket.on('users:update', (u) => {
    state.users = u;
    if (state.detail) renderChatHead();
  });
  socket.on('whatsapp:update', (w) => {
    Object.assign(state.whatsapp, w);
    renderTopbar();
    if (state.view === 'settings' && state.settingsTab === 'setup') renderSettingsTab();
  });
}

const reloadListSoon = debounce(() => loadContacts(), 400);
const markReadSoon = debounce((cid) => {
  if (state.current === cid && can('inbox.reply')) api('POST', `/contacts/${cid}/read`).catch(() => {});
}, 600);

function upsertDetail(key, item) {
  if (state.detail?.contact.id !== item.contact_id) return;
  const list = state.detail[key];
  const i = list.findIndex((x) => x.id === item.id);
  if (i >= 0) list[i] = item;
  else {
    // An update for a message that is not loaded (an earlier page) is not a new message.
    if (key === 'messages' && list.length && item.created_at < list[0].created_at) return;
    list.push(item);
    if (key === 'messages') state.detail.message_count = (state.detail.message_count || 0) + 1;
  }
  renderTimeline();
}

const NOTIF_DISMISSED_KEY = 'hi_notif_dismissed';
let notifPrompt = false;
/** Offered after the first incoming message instead of at sign-in; browsers want a click before asking anyway. */
function renderNotifPrompt() {
  const slot = $('#notif-prompt');
  if (!slot) return;
  const show = notifPrompt && 'Notification' in window && Notification.permission === 'default';
  slot.classList.toggle('hidden', !show);
  if (!show) return slot.replaceChildren();
  const done = () => {
    notifPrompt = false;
    renderNotifPrompt();
  };
  slot.replaceChildren(
    h('span', {}, 'Get a desktop notification when a new message arrives?'),
    h(
      'div',
      { class: 'notif-prompt-actions' },
      h('button', { class: 'btn btn-sm btn-primary', onclick: () => Notification.requestPermission().catch(() => {}).then(done) }, 'Turn on'),
      h(
        'button',
        {
          class: 'btn btn-sm btn-ghost',
          onclick: () => {
            localStorage.setItem(NOTIF_DISMISSED_KEY, '1');
            done();
          },
        },
        'Not now'
      )
    )
  );
}

function notify(m) {
  if (!('Notification' in window)) return;
  if (Notification.permission === 'default' && !notifPrompt && !localStorage.getItem(NOTIF_DISMISSED_KEY)) {
    notifPrompt = true;
    renderNotifPrompt();
  }
  if (Notification.permission !== 'granted') return;
  if (!document.hidden && state.current === m.contact_id) return;
  const c = state.contacts.find((x) => x.id === m.contact_id);
  if (c?.assigned_to && c.assigned_to !== state.user.id) return; // someone else's chat
  const n = new Notification(c ? displayName(c) : 'New WhatsApp message', { body: m.body || `[${m.type}]`, tag: 'c' + m.contact_id });
  n.onclick = () => {
    window.focus();
    showInbox();
    openContact(m.contact_id);
  };
}

function updateTitle() {
  const unread = state.contacts.reduce((s, c) => s + (c.unread ? 1 : 0), 0);
  document.title = unread ? `(${unread}) ${appName()}` : appName();
}

// ---------- shell ----------
function renderShell() {
  const top = h('header', { class: 'topbar', id: 'topbar' });
  let main;
  if (!hasAccess() && !can('billing') && !state.user.is_superadmin) main = renderLocked();
  else main = state.view === 'inbox' && hasAccess() ? renderInbox() : renderSettings();
  main.setAttribute('role', 'main');
  const skip = h(
    'a',
    {
      class: 'skip-link',
      href: '#',
      onclick: (e) => {
        e.preventDefault();
        ($('#composer-input:not(:disabled)') || $('#contact-list button') || $('#settings-body button, #settings-body input') || main).focus();
      },
    },
    'Skip to content'
  );
  $('#app').replaceChildren(skip, top, main);
  renderTopbar();
}

/** Trial / payment status for the top bar, or null when there is nothing to show. */
function planStatus() {
  const a = state.workspace?.access;
  if (!a || !a.billingEnabled) return null;
  const go = () => {
    state.settingsTab = 'billing';
    showSettings(true);
  };
  if (a.reason === 'trial') {
    return {
      text: `Trial: ${a.trialDaysLeft} day${a.trialDaysLeft === 1 ? '' : 's'} left`,
      short: `Trial ${a.trialDaysLeft}d`,
      calm: a.trialDaysLeft > 3,
      action: can('billing') ? 'Choose plan' : null,
      go,
    };
  }
  if (a.reason === 'past_due') return { text: 'Payment failed', short: 'Billing', calm: false, action: can('billing') ? 'Update card' : null, go };
  return null;
}

function renderTopbar() {
  const top = $('#topbar');
  if (!top) return;
  const nav = (view, label) =>
    h('button', { class: state.view === view ? 'active' : '', 'aria-current': state.view === view ? 'page' : null, onclick: () => (view === 'inbox' ? showInbox() : showSettings()) }, label);
  const demo = hasAccess() && state.whatsapp.mock;
  const simulate = () => (closePopover(), openSimulator());
  const connect = () => (closePopover(), (state.settingsTab = 'setup'), showSettings(true));
  const plan = planStatus();
  // When the bar doesn't fit (phones, or many badges), it goes compact: the demo and plan badges fold into
  // one "status" menu and the account links into an avatar menu. See fitTopbar().
  const menuItem = (label, sub, onclick) => h('button', { class: 'popover-item', onclick }, h('strong', {}, label), sub ? h('span', {}, sub) : null);
  const statusMenu = () => [
    demo ? h('div', { class: 'popover-note' }, 'Demo mode: no WhatsApp number connected yet. Nothing is sent to real phones.') : null,
    demo && can('inbox.reply') ? menuItem('Simulate message', 'Try an incoming WhatsApp message', simulate) : null,
    demo && can('settings') ? menuItem('Connect WhatsApp', 'Use your real company number', connect) : null,
    plan ? h('div', { class: 'popover-note' }, plan.text) : null,
    plan?.action ? menuItem(plan.action, null, () => (closePopover(), plan.go())) : null,
  ];
  const userMenu = () => [
    h('div', { class: 'popover-note' }, h('strong', {}, state.user.name), h('br'), `${roleLabel(state.user.role)} · ${state.workspace?.name || ''}`),
    menuItem('Account', null, () => (closePopover(), openAccount())),
    menuItem('Sign out', null, () => (closePopover(), logout())),
  ];
  top.replaceChildren(
    ...[
      h('div', { class: 'brand' }, h('div', { class: 'logo' }, logoSvg()), h('span', { class: 'brand-name' }, state.workspace?.name || appName())),
      hasAccess() ? h('nav', { class: 'nav' }, nav('inbox', 'Inbox'), nav('settings', MANAGE_PERMS.some(can) ? 'Settings' : 'Library')) : null,
      demo
        ? h(
            'div',
            { class: 'demo-badge wide-only', title: 'No WhatsApp number connected yet. Nothing is sent to real phones.' },
            h('span', {}, 'Demo mode'),
            can('inbox.reply') ? h('button', { class: 'btn btn-sm', onclick: () => openSimulator() }, 'Simulate message') : null,
            can('settings') ? h('button', { class: 'btn btn-sm btn-primary', onclick: connect }, 'Connect WhatsApp') : null
          )
        : null,
      plan
        ? h(
            'div',
            { class: `demo-badge wide-only ${plan.calm ? 'trial-badge' : ''}` },
            h('span', {}, plan.text),
            plan.action ? h('button', { class: 'btn btn-sm', onclick: plan.go }, plan.action) : null
          )
        : null,
      h(
        'div',
        { class: 'topbar-right' },
        h('div', { class: 'online', id: 'online', title: 'Online now' }),
        demo || plan
          ? h(
              'button',
              { class: `status-btn compact-only ${plan && !demo && plan.calm ? 'status-calm' : ''}`, 'aria-haspopup': 'menu', onclick: togglePopover(statusMenu) },
              demo ? 'Demo' : plan.short,
              ' ▾'
            )
          : null,
        h('span', { class: 'me wide-only' }, state.user.name),
        h('button', { class: 'btn btn-ghost btn-sm wide-only', onclick: openAccount }, 'Account'),
        h('button', { class: 'btn btn-ghost btn-sm wide-only', onclick: logout }, 'Sign out'),
        h(
          'button',
          { class: 'user-btn compact-only', title: 'Account', 'aria-haspopup': 'menu', onclick: togglePopover(userMenu) },
          userAvatar(state.user)
        )
      ),
    ].filter(Boolean)
  );
  renderOnline();
  fitTopbar();
}

/** Switch the top bar to its compact form whenever the full form would overflow. */
function fitTopbar() {
  const top = $('#topbar');
  if (!top) return;
  top.classList.remove('compact');
  if (top.scrollWidth > top.clientWidth + 1 || window.innerWidth <= 760) top.classList.add('compact');
}
window.addEventListener('resize', debounce(() => (closePopover(), fitTopbar()), 100));

/** Shown to team members when the workspace has no active plan or is suspended. */
function renderLocked() {
  const suspended = state.workspace?.access?.reason === 'suspended';
  return h(
    'div',
    { class: 'login-wrap' },
    h(
      'div',
      { class: 'login-card' },
      h('h1', {}, suspended ? 'Workspace suspended' : 'Your trial has ended'),
      h(
        'p',
        { class: 'muted' },
        suspended
          ? 'This workspace has been suspended. Please contact support.'
          : 'Ask a workspace admin to choose a plan. Incoming messages are still being received and will be waiting for you.'
      ),
      h('button', { class: 'btn', onclick: () => location.reload() }, 'Check again')
    )
  );
}

function renderOnline() {
  const el = $('#online');
  if (!el) return;
  const others = state.presence.online.filter((u) => u.id !== state.user.id);
  el.replaceChildren(...others.slice(0, 6).map(userAvatar));
  el.title = others.length ? `Online: ${others.map((u) => u.name).join(', ')}` : 'Nobody else online';
}

function showInbox() {
  if (state.view === 'inbox' || !hasAccess()) return;
  state.view = 'inbox';
  history.replaceState(null, '', state.current ? `#c/${state.current}` : location.pathname);
  renderShell();
  loadContacts();
  if (state.current) openContact(state.current);
}
function showSettings(force = false) {
  if (state.view === 'settings' && !force) return;
  state.view = 'settings';
  socket?.emit('viewing', null);
  history.replaceState(null, '', state.settingsTab ? `#settings/${state.settingsTab}` : '#settings');
  renderShell();
}

// ---------- inbox ----------
function renderInbox() {
  const stageSel = h(
    'select',
    {
      class: 'input input-sm',
      'aria-label': 'Filter by stage',
      value: state.stage,
      onchange: (e) => {
        state.stage = e.target.value;
        loadContacts();
      },
    },
    h('option', { value: '' }, 'All stages'),
    (state.settings.stages || []).map((s) => h('option', { value: s }, s))
  );
  const listPane = h(
    'aside',
    { class: 'list-pane', 'aria-label': 'Conversations' },
    h(
      'div',
      { class: 'list-head' },
      h(
        'div',
        { class: 'list-title-row' },
        h('h2', {}, 'Conversations'),
        can('inbox.reply')
          ? h(
              'div',
              { class: 'list-title-actions' },
              h('button', { class: 'btn btn-ghost btn-sm', id: 'btn-select', title: 'Select several conversations to assign, tag or close together', onclick: () => setSelecting(!selecting) }, 'Select'),
              h('button', { class: 'btn btn-primary btn-sm', onclick: openNewChat }, '+ New chat')
            )
          : null
      ),
      h('input', {
        class: 'input',
        type: 'search',
        id: 'list-search',
        'aria-label': 'Search conversations',
        placeholder: 'Search name, number, message or note…',
        title: 'Search conversations (Ctrl+K)',
        value: state.q,
        oninput: debounce((e) => {
          state.q = e.target.value;
          loadContacts();
        }, 250),
      }),
      h('div', { class: 'filter-tabs', id: 'filter-tabs' }),
      stageSel,
      h('div', { class: 'notif-prompt hidden', id: 'notif-prompt' }),
      h('div', { class: 'bulk-bar hidden', id: 'bulk-bar' })
    ),
    h(
      'div',
      {
        class: 'contact-list',
        id: 'contact-list',
        onscroll: (e) => {
          const el = e.currentTarget;
          if (el.scrollHeight - el.scrollTop - el.clientHeight < 300) loadMoreContacts();
        },
      },
      h('div', { class: 'loading' }, 'Loading…')
    )
  );
  const chat = h('section', { class: 'chat-pane', id: 'chat-pane', 'aria-label': 'Conversation' }, chatEmpty());
  const side = h('aside', { class: 'side-pane', id: 'side-pane', 'aria-label': 'Contact details' });
  return h('div', { class: `inbox ${state.current ? 'show-chat' : ''}`, id: 'inbox' }, listPane, chat, side);
}

// ----- getting started -----
const ONBOARDING_STEPS = {
  try: ['Try it with a test message', 'See how a WhatsApp message arrives, gets assigned and answered. Nothing is sent to a real phone.', 'Simulate a message', () => openSimulator()],
  hours: ['Set your working hours', 'Used for the after-hours reply and the response-time target. Check the welcome message while you are there.', 'Open automation', () => goSettings('automation')],
  team: ['Invite your team', 'Add the people who will answer, each with a role.', 'Open team', () => goSettings('team')],
  whatsapp: ['Connect your WhatsApp number', 'Link your own WhatsApp Business number, so real messages arrive here.', 'Connect', () => goSettings('setup')],
};
function goSettings(tab) {
  state.settingsTab = tab;
  showSettings(true);
}

/** The get-started card for workspace admins, shown until every step is done or it is hidden. */
async function loadOnboarding() {
  const slot = $('#onboarding');
  if (!slot || !can('settings')) return;
  let d;
  try {
    d = await api('GET', '/onboarding');
  } catch {
    return;
  }
  if (!slot.isConnected) return;
  const steps = d.steps.filter((s) => ONBOARDING_STEPS[s.key] && (s.key !== 'team' || can('team')));
  const done = steps.filter((s) => s.done).length;
  if (d.dismissed || done === steps.length) return slot.replaceChildren();
  const next = steps.find((s) => !s.done);
  slot.replaceChildren(
    h(
      'div',
      { class: 'onboarding' },
      h(
        'div',
        { class: 'onb-head' },
        h('div', {}, h('h3', {}, 'Get set up'), h('div', { class: 'muted small' }, `${done} of ${steps.length} done`)),
        h(
          'button',
          {
            class: 'btn btn-ghost btn-sm',
            title: 'Hide this checklist for everyone. Everything stays available under Settings.',
            onclick: async () => {
              await api('POST', '/onboarding/dismiss').catch((e) => toast(e.message, 'error'));
              slot.replaceChildren();
            },
          },
          'Hide'
        )
      ),
      h('div', { class: 'onb-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(steps.length), 'aria-valuenow': String(done) }, h('div', { style: `width:${(done / steps.length) * 100}%` })),
      steps.map((s) => {
        const [title, text, label, go] = ONBOARDING_STEPS[s.key];
        return h(
          'div',
          { class: `onb-step ${s.done ? 'done' : ''}` },
          h('span', { class: 'onb-check', 'aria-hidden': 'true' }, s.done ? '✓' : ''),
          h('div', { class: 'onb-text' }, h('strong', {}, title, s.done ? h('span', { class: 'muted' }, ' · done') : null), s.done ? null : h('span', { class: 'muted small' }, text)),
          s.done ? null : h('button', { class: `btn btn-sm ${s === next ? 'btn-primary' : ''}`, onclick: go }, label)
        );
      })
    )
  );
}
const refreshOnboarding = debounce(() => loadOnboarding(), 600);

const chatEmpty = () => {
  setTimeout(loadOnboarding);
  return chatEmptyBody();
};
const chatEmptyBody = () =>
  h(
    'div',
    { class: 'chat-empty' },
    h(
      'div',
      { class: 'chat-empty-inner' },
      h('div', { id: 'onboarding' }),
      h('h3', {}, 'Pick a conversation'),
      h('div', {}, 'Everyone who messages your WhatsApp number shows up here for the whole team.'),
      state.whatsapp.mock && can('inbox.reply') ? h('div', { style: 'margin-top:14px' }, h('button', { class: 'btn btn-primary', onclick: () => openSimulator() }, 'Simulate an incoming message')) : null
    )
  );

let listSeq = 0;
const LIST_PAGE = 50;
let listKey = '';
let listCursor = null;
let listLoadingMore = false;
const listQuery = () => {
  const qs = new URLSearchParams({ filter: state.filter });
  if (state.stage) qs.set('stage', state.stage);
  if (state.q.trim()) qs.set('q', state.q.trim());
  return qs;
};

/** Load the conversation list. A refresh of the same view keeps as many rows as were already loaded. */
async function loadContacts() {
  if (state.view !== 'inbox') return;
  const seq = ++listSeq;
  const qs = listQuery();
  const key = qs.toString();
  const sameView = key === listKey;
  qs.set('limit', sameView ? Math.min(500, Math.max(LIST_PAGE, state.contacts.length)) : LIST_PAGE);
  try {
    const d = await api('GET', '/contacts?' + qs);
    if (seq !== listSeq) return;
    listKey = key;
    listCursor = d.next_cursor;
    state.contacts = d.contacts;
    state.counts = d.counts;
    if (!sameView) $('#contact-list')?.scrollTo(0, 0);
    renderList();
  } catch (e) {
    toast(e.message, 'error');
  }
}

/** Next page of the conversation list, added below what is shown. */
async function loadMoreContacts() {
  if (!listCursor || listLoadingMore || state.view !== 'inbox') return;
  listLoadingMore = true;
  const seq = listSeq;
  const qs = listQuery();
  qs.set('limit', LIST_PAGE);
  qs.set('before', listCursor);
  renderList();
  try {
    const d = await api('GET', '/contacts?' + qs);
    if (seq === listSeq) {
      const have = new Set(state.contacts.map((c) => c.id));
      state.contacts.push(...d.contacts.filter((c) => !have.has(c.id)));
      listCursor = d.next_cursor;
    }
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    listLoadingMore = false;
    renderList();
  }
}

function renderList() {
  const tabs = $('#filter-tabs');
  if (tabs) {
    const defs = [
      ['open', 'Open'],
      ['mine', 'Mine'],
      ['unassigned', 'Unassigned'],
      ['closed', 'Closed'],
      ['all', 'All'],
    ];
    // Only shown when a response target is set, or while this view is selected.
    if (state.settings.sla_minutes > 0 || state.filter === 'overdue') defs.splice(3, 0, ['overdue', 'Overdue']);
    // Only shown while something is snoozed, or while this view is selected.
    if (Number(state.counts.snoozed) > 0 || state.filter === 'snoozed') defs.splice(defs.length - 2, 0, ['snoozed', 'Snoozed']);
    tabs.replaceChildren(
      ...defs.map(([key, label]) =>
        h(
          'button',
          {
            class: state.filter === key ? 'active' : '',
            'aria-pressed': String(state.filter === key),
            onclick: () => {
              state.filter = key;
              loadContacts();
            },
          },
          label,
          state.counts[key] != null ? h('span', { class: 'count' }, state.counts[key]) : null
        )
      )
    );
  }
  const list = $('#contact-list');
  if (!list) return;
  updateTitle();
  renderNotifPrompt();
  // Conversations that left the list (closed, reassigned, filtered out) are no longer selected.
  for (const id of selected) if (!state.contacts.some((c) => c.id === id)) selected.delete(id);
  renderBulkBar();
  $('#btn-select')?.classList.toggle('active', selecting);
  $('#btn-select')?.setAttribute('aria-pressed', String(selecting));
  if (!state.contacts.length) {
    list.replaceChildren(h('div', { class: 'empty' }, state.q ? 'No conversations match your search.' : 'No conversations here yet.'));
    return;
  }
  list.replaceChildren(
    ...state.contacts.map((c) => {
      const viewers = (state.presence.viewing[c.id] || []).filter((v) => v.id !== state.user.id);
      const draft = c.id !== state.current ? getDraft(c.id) : null;
      return h(
        'button',
        {
          class: `contact-item ${c.id === state.current ? 'active' : ''} ${c.unread ? 'unread' : ''} ${selecting && selected.has(c.id) ? 'picked' : ''}`,
          'aria-current': !selecting && c.id === state.current ? 'true' : null,
          'aria-pressed': selecting ? String(selected.has(c.id)) : null,
          onclick: () => {
            if (!selecting) return openContact(c.id);
            if (!selected.delete(c.id)) selected.add(c.id);
            renderList();
          },
        },
        selecting ? h('span', { class: `pick-box ${selected.has(c.id) ? 'on' : ''}`, 'aria-hidden': 'true' }, selected.has(c.id) ? '✓' : '') : null,
        avatar(c),
        h(
          'div',
          { class: 'ci-main' },
          h('div', { class: 'ci-row' }, h('span', { class: 'ci-name' }, displayName(c)), h('span', { class: 'ci-time' }, fmtListTime(c.last_message_at || c.created_at))),
          h(
            'div',
            { class: 'ci-row' },
            draft
              ? h('span', { class: 'ci-preview' }, h('span', { class: 'ci-draft' }, draft.mode === 'note' ? 'Draft note: ' : 'Draft: '), draft.text)
              : h('span', { class: 'ci-preview' }, c.last_message_preview || 'No messages yet'),
            c.unread ? h('span', { class: 'badge', 'aria-label': `${c.unread} unread` }, c.unread) : null
          ),
          h(
            'div',
            { class: 'ci-meta' },
            h('span', { class: 'pill pill-stage' }, c.stage),
            h('span', { class: 'ci-assignee' }, c.assignee_name ? c.assignee_name : 'Unassigned'),
            c.status === 'closed' ? h('span', { class: 'pill' }, 'Closed') : null,
            overduePill(c),
            snoozePill(c),
            viewers.length ? h('span', { role: 'img', 'aria-label': `${viewers.map((v) => v.name).join(', ')} viewing`, title: `${viewers.map((v) => v.name).join(', ')} viewing` }, '👀') : null
          )
        )
      );
    }),
    // replaceChildren would print a null as text, so only add the button when there is a next page.
    ...(listCursor
      ? [h('button', { class: 'load-more', disabled: listLoadingMore, onclick: loadMoreContacts }, listLoadingMore ? 'Loading…' : 'Load more conversations')]
      : [])
  );
}

async function openContact(cid) {
  state.current = cid;
  composerMode = getDraft(cid)?.mode === 'note' ? 'note' : 'reply';
  socket?.emit('viewing', cid);
  history.replaceState(null, '', `#c/${cid}`);
  $('#inbox')?.classList.add('show-chat');
  renderList();
  const chat = $('#chat-pane');
  if (!chat) return;
  chat.replaceChildren(h('div', { class: 'loading' }, 'Loading conversation…'));
  try {
    const d = await api('GET', `/contacts/${cid}`);
    if (state.current !== cid) return;
    state.detail = d;
    renderChat();
    renderSide();
    if (d.contact.unread && can('inbox.reply')) api('POST', `/contacts/${cid}/read`).catch(() => {});
  } catch (e) {
    toast(e.message, 'error');
    closeChat();
  }
}

function closeChat() {
  state.current = null;
  state.detail = null;
  socket?.emit('viewing', null);
  history.replaceState(null, '', location.pathname);
  $('#inbox')?.classList.remove('show-chat', 'show-side');
  $('#chat-pane')?.replaceChildren(chatEmpty());
  $('#side-pane')?.replaceChildren();
  renderList();
}

function renderChat() {
  const chat = $('#chat-pane');
  chat.replaceChildren(
    h('div', { class: 'chat-head', id: 'chat-head' }),
    h('div', {
      class: 'timeline',
      id: 'timeline',
      // A scrolling region has to be reachable by keyboard to be scrolled.
      role: 'log',
      'aria-live': 'off',
      'aria-label': `Messages with ${displayName(state.detail.contact)}`,
      tabindex: '0',
      onscroll: (e) => {
        if (e.currentTarget.scrollTop < 200) loadOlderMessages();
      },
    }),
    h('div', { class: 'typing', id: 'typing' }),
    buildComposer()
  );
  if (can('inbox.reply')) {
    // Drop a file anywhere on the conversation to attach it.
    const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
    chat.ondragover = (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      chat.classList.add('drop-target');
    };
    chat.ondragleave = (e) => {
      if (!chat.contains(e.relatedTarget)) chat.classList.remove('drop-target');
    };
    chat.ondrop = (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      chat.classList.remove('drop-target');
      attachFile(e.dataTransfer.files[0]);
    };
  }
  renderChatHead();
  renderTimeline(true);
  const draft = getDraft(state.current);
  if (draft && $('#composer-input')) $('#composer-input').value = draft.text;
  updateComposerState();
}

function renderChatHead() {
  const head = $('#chat-head');
  if (!head || !state.detail) return;
  const c = state.detail.contact;
  const viewers = (state.presence.viewing[c.id] || []).filter((v) => v.id !== state.user.id);
  const reply = can('inbox.reply');
  // Without inbox.assign you can only take a chat yourself or release your own.
  const assignable = can('inbox.assign') ? activeUsers() : activeUsers().filter((u) => u.id === state.user.id);
  const assign = h(
    'select',
    {
      class: 'input input-sm',
      title: 'Assigned to',
      value: c.assigned_to ?? '',
      disabled: !reply,
      onchange: (e) => patchContact({ assigned_to: e.target.value ? Number(e.target.value) : null }),
    },
    h('option', { value: '' }, 'Unassigned'),
    assignable.map((u) => h('option', { value: u.id }, u.id === state.user.id ? `${u.name} (me)` : u.name)),
    c.assigned_to && !assignable.some((u) => u.id === c.assigned_to) ? h('option', { value: c.assigned_to }, c.assignee_name || 'Inactive user') : null
  );
  head.replaceChildren(
    ...[
    h('button', { class: 'icon-btn back-btn', onclick: closeChat, 'aria-label': 'Back' }, '←'),
    avatar(c),
    h('div', { class: 'chat-title' }, h('div', { class: 'chat-name' }, displayName(c)), h('div', { class: 'muted small' }, `+${c.wa_id} · ${c.stage}`)),
    overduePill(c),
    snoozePill(c),
    viewers.length ? h('span', { class: 'viewing-chip' }, `${viewers.map((v) => v.name).join(', ')} also viewing`) : null,
    h(
      'div',
      { class: 'chat-actions' },
      !c.assigned_to && reply ? h('button', { class: 'btn btn-sm', onclick: () => patchContact({ assigned_to: state.user.id }) }, 'Take it') : null,
      assign,
      reply ? h('button', { class: 'btn btn-sm', onclick: () => patchContact({ status: c.status === 'open' ? 'closed' : 'open' }) }, c.status === 'open' ? '✓ Close' : '↺ Reopen') : null,
      reply && c.status === 'open'
        ? isSnoozed(c)
          ? h('button', { class: 'btn btn-sm', title: 'Bring this conversation back into Open now', onclick: () => patchContact({ snoozed_until: null }) }, 'Wake')
          : h('button', { class: 'icon-btn', title: 'Snooze: hide until later', 'aria-label': 'Snooze this conversation', onclick: (e) => openSnooze(e.currentTarget) }, '💤')
        : null,
      state.whatsapp.mock && reply
        ? h('button', { class: 'icon-btn', title: 'Simulate a reply from this contact', 'aria-label': 'Simulate a reply from this contact', onclick: () => openSimulator(c) }, '💬')
        : null,
      h('button', { class: 'icon-btn side-toggle', title: 'Contact details', 'aria-label': 'Contact details', onclick: () => $('#inbox').classList.toggle('show-side') }, 'ⓘ'),
      can('export') ? h('button', { class: 'icon-btn', title: 'Export conversation', 'aria-label': 'Export conversation', onclick: exportChat }, '⤓') : null,
      can('contacts.delete') ? h('button', { class: 'icon-btn', title: 'Delete conversation', 'aria-label': 'Delete conversation', onclick: deleteContact }, '🗑') : null
    ),
    ].filter(Boolean)
  );
}

function renderTyping(name) {
  const el = $('#typing');
  if (el) el.textContent = name && typingTimers.size ? `${name} is typing…` : '';
}

// ----- timeline -----
const blobCache = new Map();
async function loadBlob(mediaId) {
  if (!blobCache.has(mediaId)) {
    blobCache.set(
      mediaId,
      api('GET', `/media/${encodeURIComponent(mediaId)}`).then((b) => URL.createObjectURL(b))
    );
  }
  try {
    return await blobCache.get(mediaId);
  } catch (e) {
    blobCache.delete(mediaId);
    throw e;
  }
}

function mediaEl(m) {
  if (!m.media_id) return null;
  if (m.type === 'image' || m.type === 'sticker') {
    const img = h('img', { class: 'media-img', alt: m.body || (m.direction === 'out' ? 'Image sent by the team' : 'Image from contact') });
    // An image gets its height once loaded; keep a chat that was at the bottom at the bottom.
    img.onload = () => {
      const tl = $('#timeline');
      if (tl && tl.scrollHeight - tl.scrollTop - tl.clientHeight < img.offsetHeight + 150) tl.scrollTop = tl.scrollHeight;
    };
    loadBlob(m.media_id)
      .then((u) => {
        img.src = u;
        img.onclick = () => window.open(u, '_blank');
      })
      .catch(() => img.replaceWith(h('div', { class: 'media-missing' }, '🖼 Image unavailable')));
    return img;
  }
  const label = m.type === 'audio' ? (m.direction === 'out' ? '🎤 Audio — play' : '🎤 Voice message — play') : m.type === 'video' ? '🎬 Video — play' : `📎 ${m.filename || 'Document'} — download`;
  const btn = h(
    'button',
    {
      class: 'media-file',
      onclick: async () => {
        btn.disabled = true;
        try {
          const u = await loadBlob(m.media_id);
          if (m.type === 'audio' || m.type === 'video') {
            btn.replaceWith(h(m.type, { src: u, controls: true, autoplay: true }));
          } else {
            const a = h('a', { href: u, download: m.filename || `${m.type}-${m.id}` });
            document.body.append(a);
            a.click();
            a.remove();
            btn.disabled = false;
          }
        } catch (e) {
          toast(e.message, 'error');
          btn.disabled = false;
        }
      },
    },
    label
  );
  return btn;
}

function statusIcon(status) {
  const map = { queued: ['🕓', 'Sending'], sent: ['✓', 'Sent'], delivered: ['✓✓', 'Delivered'], read: ['✓✓', 'Read'], failed: ['⚠', 'Failed'] };
  const [icon, title] = map[status] || ['', status];
  return h('span', { class: status === 'read' ? 'tick-read' : '', title, role: 'img', 'aria-label': title }, icon);
}

/** Who wrote a message and a one-line summary of it, for quotes. */
const msgAuthor = (m) =>
  m.direction === 'in' ? displayName(state.detail.contact) : m.sender_type === 'automation' && !m.user_name ? 'Automation' : m.user_name || 'Team';
const msgSummary = (m) => (m.body || '').replace(/\s+/g, ' ').trim() || (m.type === 'document' && m.filename ? `📎 ${m.filename}` : `[${m.type}]`);

function quoteEl(id) {
  const q = state.detail.messages.find((x) => x.id === id);
  if (!q) return h('div', { class: 'msg-quote' }, h('span', { class: 'muted' }, 'Earlier message'));
  return h(
    'button',
    {
      class: 'msg-quote',
      title: 'Show the original message',
      onclick: () => {
        const el = $(`#msg-${q.id}`);
        if (!el) return;
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        el.classList.add('msg-flash');
        setTimeout(() => el.classList.remove('msg-flash'), 1500);
      },
    },
    h('strong', {}, msgAuthor(q)),
    h('span', {}, msgSummary(q))
  );
}

async function react(m, emoji) {
  closePopover();
  try {
    upsertDetail('messages', await api('POST', `/messages/${m.id}/reaction`, { emoji }));
  } catch (e) {
    toast(e.message, 'error');
  }
}

function startReply(m) {
  replyTo = { cid: m.contact_id, id: m.id };
  composerMode = 'reply';
  updateComposerState();
  $('#composer-input')?.focus();
}

function msgActions(m) {
  // Only messages WhatsApp knows about can be quoted or reacted to, and only while the window is open.
  if (!can('inbox.reply') || !m.wa_message_id || m.status === 'failed' || !state.detail.contact.window_open) return null;
  return h(
    'div',
    { class: 'msg-actions' },
    h('button', { class: 'icon-btn', title: 'Reply to this message', 'aria-label': 'Reply to this message', onclick: () => startReply(m) }, '↩'),
    h(
      'button',
      {
        class: 'icon-btn',
        title: 'React',
        'aria-label': 'React with an emoji',
        onclick: (e) =>
          openPopover(
            e.currentTarget,
            h(
              'div',
              { class: 'react-row' },
              REACTIONS.map((r) =>
                h('button', { class: `react-pick ${m.reaction_out === r ? 'active' : ''}`, 'aria-label': `React with ${r}`, onclick: () => react(m, m.reaction_out === r ? '' : r) }, r)
              )
            )
          ),
      },
      '☺'
    )
  );
}

function reactionsEl(m) {
  if (!m.reaction_in && !m.reaction_out) return null;
  const mine = can('inbox.reply');
  return h(
    'div',
    { class: 'msg-reactions' },
    m.reaction_in ? h('span', { class: 'reaction', title: `${displayName(state.detail.contact)} reacted` }, m.reaction_in) : null,
    m.reaction_out
      ? h(
          'button',
          { class: 'reaction reaction-out', disabled: !mine, title: mine ? 'Your team reacted. Click to remove.' : 'Your team reacted', onclick: () => react(m, '') },
          m.reaction_out
        )
      : null
  );
}

function msgEl(m) {
  const out = m.direction === 'out';
  const auto = m.sender_type === 'automation';
  const who = !out ? null : auto ? (m.user_name ? `⏰ Scheduled by ${m.user_name}` : '🤖 Automation') : m.user_name || 'Team';
  return h(
    'div',
    { class: `msg ${out ? 'msg-out' : 'msg-in'} ${auto ? 'msg-auto' : ''} ${m.status === 'failed' ? 'msg-failed' : ''}`, id: `msg-${m.id}` },
    out ? msgActions(m) : null,
    h(
      'div',
      { class: 'bubble' },
      who ? h('div', { class: 'msg-who' }, who) : null,
      m.template_name ? h('div', { class: 'msg-tpl' }, `📄 Template · ${m.template_name}`) : null,
      m.reply_to_id ? quoteEl(m.reply_to_id) : null,
      mediaEl(m),
      m.body ? h('div', { class: 'msg-body' }, m.body) : !m.media_id ? h('div', { class: 'msg-body muted' }, `[${m.type}]`) : null,
      h('div', { class: 'msg-meta' }, fmtTime(m.created_at), out ? statusIcon(m.status) : null),
      m.status === 'failed' ? h('div', { class: 'msg-error' }, `Not delivered: ${m.error || 'unknown error'}`) : null,
      reactionsEl(m)
    ),
    out ? null : msgActions(m)
  );
}

let olderLoading = false;
/** Earlier page of the open conversation, added above what is shown without moving the view. */
async function loadOlderMessages() {
  const d = state.detail;
  if (!d?.more || olderLoading || !d.messages.length) return;
  olderLoading = true;
  const oldest = d.messages[0];
  try {
    const r = await api('GET', `/contacts/${d.contact.id}/messages?before=${oldest.created_at}_${oldest.id}`);
    if (state.detail !== d) return;
    const have = new Set(d.messages.map((m) => m.id));
    d.messages.unshift(...r.messages.filter((m) => !have.has(m.id)));
    d.more = r.more;
    const tl = $('#timeline');
    const fromBottom = tl ? tl.scrollHeight - tl.scrollTop : 0;
    olderLoading = false;
    renderTimeline();
    if (tl) tl.scrollTop = tl.scrollHeight - fromBottom;
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    olderLoading = false;
  }
}

function renderTimeline(forceBottom = false) {
  const tl = $('#timeline');
  if (!tl || !state.detail) return;
  const nearBottom = tl.scrollHeight - tl.scrollTop - tl.clientHeight < 150;
  const d = state.detail;
  // While earlier messages are not loaded, notes and activity from before them stay hidden too.
  const from = d.more && d.messages.length ? d.messages[0].created_at : 0;
  const items = [
    ...d.messages.map((x) => ({ t: x.created_at, k: 0, x, el: msgEl })),
    ...d.notes.map((x) => ({
      t: x.created_at,
      k: 1,
      x,
      el: (n) =>
        h('div', { class: 'note' }, h('div', { class: 'note-head' }, `🔒 Internal note · ${n.user_name || 'Unknown'} · ${fmtTime(n.created_at)}`), h('div', { class: 'note-body' }, n.body)),
    })),
    ...d.events.map((x) => ({
      t: x.created_at,
      k: 2,
      x,
      el: (e) => h('div', { class: 'event' }, `${e.detail}${e.user_name ? ` · ${e.user_name}` : ''} · ${fmtTime(e.created_at)}`),
    })),
  ]
    .filter((it) => it.t >= from)
    .sort((a, b) => a.t - b.t || a.k - b.k || a.x.id - b.x.id);

  const nodes = [];
  if (d.more) nodes.push(h('button', { class: 'load-more', onclick: loadOlderMessages }, 'Load earlier messages'));
  let lastDay = '';
  for (const it of items) {
    const day = new Date(it.t).toDateString();
    if (day !== lastDay) {
      nodes.push(h('div', { class: 'day-sep' }, fmtDay(it.t)));
      lastDay = day;
    }
    nodes.push(it.el(it.x));
  }
  if (!nodes.length) nodes.push(h('div', { class: 'empty' }, 'No messages yet.'));
  tl.replaceChildren(...nodes);
  if (forceBottom || nearBottom) tl.scrollTop = tl.scrollHeight;
}

// ----- composer -----
// ----- attachments -----
const MB = 1024 * 1024;
/** Mirrors the server's rules (src/messaging.js), so most mistakes are caught before uploading. */
const ATTACH_RULES = [
  { label: 'image', test: (t) => t === 'image/jpeg' || t === 'image/png', max: 5 * MB },
  { label: 'video', test: (t) => t === 'video/mp4' || t === 'video/3gpp', max: 16 * MB },
  { label: 'audio file', test: (t) => ['audio/aac', 'audio/mp4', 'audio/mpeg', 'audio/amr', 'audio/ogg'].includes(t), max: 16 * MB, noCaption: true },
  {
    label: 'document',
    test: (t) => t === 'application/pdf' || t === 'text/plain' || /^application\/(msword|vnd\.ms-(excel|powerpoint)|vnd\.openxmlformats-officedocument\.)/.test(t),
    max: 16 * MB,
  },
];
const ATTACH_ACCEPT = 'image/jpeg,image/png,video/mp4,video/3gpp,audio/aac,audio/mp4,audio/mpeg,audio/amr,audio/ogg,.pdf,.txt,.doc,.docx,.xls,.xlsx,.ppt,.pptx';
const attachRule = (file) => ATTACH_RULES.find((r) => r.test(file.type));
const fmtSize = (n) => (n >= MB ? `${(n / MB).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function attachFile(file) {
  if (!file || !state.current || !can('inbox.reply')) return;
  if (!state.detail?.contact.window_open) return toast('The reply window is closed. Files can only be sent after the contact writes again.', 'error');
  const rule = attachRule(file);
  if (!rule) return toast('WhatsApp does not accept this file type. Use a JPEG or PNG image, MP4 video, audio file, PDF or Office document.', 'error');
  if (file.size > rule.max) return toast(`This ${rule.label} is ${fmtSize(file.size)}. WhatsApp allows up to ${rule.max / MB} MB.`, 'error');
  if (!file.size) return toast('The file is empty.', 'error');
  pendingFile = { cid: state.current, file };
  composerMode = 'reply';
  updateComposerState();
  $('#composer-input')?.focus();
}

function clearAttachment() {
  if (pendingFile?.url) URL.revokeObjectURL(pendingFile.url);
  pendingFile = null;
}

function renderAttachment() {
  const slot = $('#attach-chip');
  if (!slot) return;
  if (pendingFile && pendingFile.cid !== state.current) clearAttachment();
  slot.classList.toggle('hidden', !pendingFile);
  if (!pendingFile) return slot.replaceChildren();
  const { file } = pendingFile;
  const isImage = file.type.startsWith('image/');
  if (isImage && !pendingFile.url) pendingFile.url = URL.createObjectURL(file);
  slot.replaceChildren(
    isImage ? h('img', { class: 'attach-thumb', src: pendingFile.url, alt: '' }) : h('span', { class: 'attach-icon' }, file.type.startsWith('video/') ? '🎬' : file.type.startsWith('audio/') ? '🎤' : '📎'),
    h('div', { class: 'attach-info' }, h('strong', {}, file.name || 'Pasted image'), h('span', { class: 'muted small' }, fmtSize(file.size))),
    h(
      'button',
      {
        class: 'icon-btn',
        title: 'Remove file',
        'aria-label': 'Remove file',
        onclick: () => {
          clearAttachment();
          updateComposerState();
        },
      },
      '✕'
    )
  );
}

async function uploadAttachment(cid, file, caption, quotedId) {
  const res = await fetch(`/api/contacts/${cid}/media`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      Authorization: 'Bearer ' + state.token,
      'X-File-Type': encodeURIComponent(file.type),
      'X-File-Name': encodeURIComponent(file.name || ''),
      'X-Caption': encodeURIComponent(caption),
      ...(quotedId ? { 'X-Reply-To': String(quotedId) } : {}),
    },
    body: file,
  });
  if (res.status === 401) {
    logout();
    throw new Error('Your session expired. Please sign in again.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

function buildComposer() {
  if (!can('inbox.reply')) {
    return h('div', { class: 'composer composer-readonly', id: 'composer' }, h('span', { class: 'muted small' }, `👁 Read-only: your role (${roleLabel(state.user.role)}) can view conversations but not reply.`));
  }
  const tab = (mode, label) =>
    h(
      'button',
      {
        'data-mode': mode,
        onclick: () => {
          composerMode = mode;
          setDraft(state.current, $('#composer-input').value, mode);
          updateComposerState();
          $('#composer-input').focus();
        },
      },
      label
    );
  const ta = h('textarea', {
    class: 'composer-input',
    id: 'composer-input',
    rows: '3',
    onkeydown: (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        submitComposer();
      } else if (e.key === '/' && !e.target.value && composerMode === 'reply' && !e.ctrlKey && !e.metaKey && !e.altKey && state.canned.length) {
        // "/" in an empty reply opens the quick replies, ready for the arrow keys.
        e.preventDefault();
        openQuickReplies($('#btn-quick'));
        popoverEl?.querySelector('button')?.focus();
      }
    },
  });
  const typing = throttle(() => {
    if (composerMode === 'reply') socket?.emit('typing', state.current);
  }, 2000);
  ta.addEventListener('input', () => {
    setDraft(state.current, ta.value, composerMode);
    typing();
  });
  ta.addEventListener('paste', (e) => {
    const file = [...(e.clipboardData?.files || [])][0];
    if (!file) return;
    e.preventDefault();
    attachFile(file);
  });
  const picker = h('input', {
    type: 'file',
    class: 'hidden',
    accept: ATTACH_ACCEPT,
    onchange: (e) => {
      attachFile(e.target.files[0]);
      e.target.value = '';
    },
  });
  return h(
    'div',
    { class: 'composer', id: 'composer' },
    h('div', { class: 'composer-tabs' }, tab('reply', 'Reply on WhatsApp'), tab('note', 'Internal note')),
    h('div', { class: 'window-banner hidden', id: 'window-banner' }),
    h('div', { class: 'reply-bar hidden', id: 'reply-bar' }),
    h('div', { class: 'attach-chip hidden', id: 'attach-chip' }),
    ta,
    picker,
    h(
      'div',
      { class: 'composer-actions' },
      h(
        'div',
        { class: 'composer-tools' },
        h('button', { class: 'btn btn-ghost btn-sm', id: 'btn-quick', title: 'Quick replies (type / in an empty reply)', onclick: (e) => openQuickReplies(e.currentTarget) }, '⚡ Quick replies'),
        h('button', { class: 'btn btn-ghost btn-sm', id: 'btn-attach', title: 'Send an image, video, audio file or document. You can also paste or drop a file.', onclick: () => picker.click() }, '📎 Attach'),
        h('button', { class: 'btn btn-ghost btn-sm', onclick: () => openTemplateSend() }, '📄 Template'),
        h('button', { class: 'btn btn-ghost btn-sm', onclick: () => openFollowupModal() }, '⏰ Follow-up')
      ),
      h('button', { class: 'btn btn-primary', id: 'btn-send', onclick: submitComposer }, 'Send')
    )
  );
}

function updateComposerState() {
  const comp = $('#composer');
  const c = state.detail?.contact;
  if (!comp || !c || !$('#composer-input')) return;
  const closed = composerMode === 'reply' && !c.window_open;
  comp.classList.toggle('note-mode', composerMode === 'note');
  comp.querySelectorAll('.composer-tabs button').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === composerMode);
    b.setAttribute('aria-pressed', String(b.dataset.mode === composerMode));
  });
  $('#composer-input').setAttribute('aria-label', composerMode === 'note' ? 'Internal note' : `Reply to ${displayName(c)} on WhatsApp`);
  const banner = $('#window-banner');
  banner.classList.toggle('hidden', !closed);
  banner.replaceChildren(
    h('span', {}, c.last_inbound_at ? 'The 24-hour reply window is closed. WhatsApp only allows an approved template until the contact replies.' : 'This contact has not messaged yet. Start with an approved template.'),
    h('button', { class: 'btn btn-sm', onclick: () => openTemplateSend() }, 'Send template')
  );
  // The quoted message, shown above the reply box until it is sent or dismissed.
  const quoted = replyTo?.cid === c.id && c.window_open ? state.detail.messages.find((x) => x.id === replyTo.id) : null;
  if (!quoted) replyTo = null;
  const bar = $('#reply-bar');
  bar.classList.toggle('hidden', !quoted || composerMode !== 'reply');
  bar.replaceChildren(
    ...(quoted
      ? [
          h('div', { class: 'reply-bar-text' }, h('strong', {}, `Replying to ${msgAuthor(quoted)}`), h('span', {}, msgSummary(quoted))),
          h(
            'button',
            {
              class: 'icon-btn',
              title: 'Cancel reply',
              'aria-label': 'Cancel reply',
              onclick: () => {
                replyTo = null;
                updateComposerState();
              },
            },
            '✕'
          ),
        ]
      : [])
  );
  // A file only goes out as a WhatsApp reply; switching to a note keeps it waiting.
  if (pendingFile && (pendingFile.cid !== c.id || !c.window_open)) clearAttachment();
  renderAttachment();
  const attaching = !!pendingFile && composerMode === 'reply';
  $('#attach-chip').classList.toggle('hidden', !attaching);
  $('#btn-attach').disabled = closed || composerMode === 'note';
  const ta = $('#composer-input');
  ta.disabled = closed;
  ta.placeholder =
    composerMode === 'note'
      ? 'Write a note only your team can see… (Enter to save)'
      : attaching
        ? attachRule(pendingFile.file)?.noCaption
          ? 'Audio is sent without a caption. Press Enter to send.'
          : 'Add a caption (optional). Press Enter to send.'
      : closed
        ? 'Free-form replies are blocked until the contact writes again'
        : 'Type a reply… (Enter to send, Shift+Enter for a new line, / for quick replies)';
  $('#btn-send').textContent = composerMode === 'note' ? 'Add note' : 'Send';
  $('#btn-send').disabled = closed;
}

async function submitComposer() {
  const ta = $('#composer-input');
  const text = ta.value.trim();
  const cid = state.current;
  const attached = composerMode === 'reply' && pendingFile?.cid === cid ? pendingFile.file : null;
  if ((!text && !attached) || !cid) return;
  if (composerMode === 'reply' && !state.detail.contact.window_open) return;
  const btn = $('#btn-send');
  if (btn.disabled) return;
  btn.disabled = true;
  const quotedId = composerMode === 'reply' && replyTo?.cid === cid ? replyTo.id : null;
  try {
    if (attached) {
      btn.textContent = 'Sending…';
      const m = await uploadAttachment(cid, attached, attachRule(attached)?.noCaption ? '' : text, quotedId);
      clearAttachment();
      replyTo = null;
      if (state.current === cid) upsertDetail('messages', m);
      if (m.status === 'failed') toast(`Not delivered: ${m.error}`, 'error');
    } else if (composerMode === 'note') {
      upsertDetail('notes', await api('POST', `/contacts/${cid}/notes`, { body: text }));
    } else {
      const m = await api('POST', `/contacts/${cid}/messages`, { kind: 'text', text, ...(quotedId ? { reply_to: quotedId } : {}) });
      if (quotedId && replyTo?.id === quotedId) replyTo = null;
      upsertDetail('messages', m);
      if (m.status === 'failed') toast(`Not delivered: ${m.error}`, 'error');
    }
    // Text typed next to an audio file was not sent (no captions on audio), so it stays in the box.
    if (!(attached && attachRule(attached)?.noCaption)) {
      ta.value = '';
      setDraft(cid, '', composerMode);
    }
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    btn.disabled = false;
    updateComposerState();
    ta.focus();
  }
}

function insertText(text) {
  const ta = $('#composer-input');
  if (!ta || ta.disabled) return toast('The reply window is closed. Use a template instead.', 'error');
  const start = ta.selectionStart ?? ta.value.length;
  ta.value = ta.value.slice(0, start) + text + ta.value.slice(ta.selectionEnd ?? start);
  ta.focus();
  ta.selectionStart = ta.selectionEnd = start + text.length;
  setDraft(state.current, ta.value, composerMode);
}

function openQuickReplies(anchor) {
  if (!state.canned.length) return toast('No quick replies yet. Add them under Settings → Quick replies.');
  openPopover(
    anchor,
    state.canned.map((q) =>
      h(
        'button',
        {
          class: 'popover-item',
          onclick: () => {
            insertText(fillLocal(q.body));
            closePopover();
          },
        },
        h('strong', {}, q.title),
        h('span', {}, q.body)
      )
    )
  );
}

// ----- templates, new chat, follow-ups -----
/** Template chooser with one input per {{n}} variable and a live preview. */
function templateForm(contact, { placeholders = false, initial } = {}) {
  if (!state.templates.length) {
    return {
      el: h('div', { class: 'callout' }, can('templates') ? 'No templates yet. Add your Meta-approved templates under Settings → Templates.' : 'No templates yet. Ask an admin or manager to add the approved WhatsApp templates.'),
      value: () => null,
      valid: () => false,
    };
  }
  const sel = h(
    'select',
    { class: 'input', value: initial?.template_id ?? state.templates[0].id },
    state.templates.map((t) => h('option', { value: t.id }, `${t.name} (${t.language})`))
  );
  const paramsBox = h('div');
  const previewBox = h('div', { class: 'tpl-preview' });
  let inputs = [];
  const current = () => state.templates.find((t) => String(t.id) === sel.value) || state.templates[0];
  const update = () => {
    previewBox.textContent = current().body.replace(/\{\{\s*(\d+)\s*\}\}/g, (m, n) => inputs[n - 1]?.value || m);
  };
  const build = (values = []) => {
    const t = current();
    const first = (contact?.name || contact?.profile_name || '').split(/\s+/)[0];
    inputs = Array.from({ length: paramCount(t.body) }, (_, i) =>
      h('input', {
        class: 'input',
        value: values[i] ?? (i === 0 ? (placeholders ? '{{first_name}}' : first || '') : ''),
        placeholder: `Value for {{${i + 1}}}`,
        oninput: update,
      })
    );
    paramsBox.replaceChildren(...inputs.map((inp, i) => field(`Variable {{${i + 1}}}`, inp)));
    update();
  };
  sel.addEventListener('change', () => build());
  build(initial?.params);
  return {
    el: h(
      'div',
      {},
      field('Template', sel),
      paramsBox,
      placeholders ? h('div', { class: 'hint muted small', style: 'margin:-4px 0 10px' }, 'You can use {{first_name}}, {{name}}, {{agent}} or {{company}} in variables.') : null,
      field('Preview', previewBox)
    ),
    value: () => ({ template_id: Number(sel.value), params: inputs.map((i) => i.value.trim()) }),
    valid: () => inputs.every((i) => i.value.trim()),
  };
}

function openTemplateSend() {
  const c = state.detail?.contact;
  if (!c) return;
  const form = templateForm(c);
  modal({
    title: `Send template to ${displayName(c)}`,
    body: h('div', {}, h('div', { class: 'callout callout-info' }, 'Templates can be sent any time, also outside the 24-hour window. Meta may charge per template message.'), form.el),
    actions: [
      { label: 'Cancel' },
      {
        label: 'Send template',
        primary: true,
        onClick: async () => {
          if (!form.valid()) throw new Error('Fill in all template variables');
          const m = await api('POST', `/contacts/${c.id}/messages`, { kind: 'template', ...form.value() });
          upsertDetail('messages', m);
          if (m.status === 'failed') toast(`Not delivered: ${m.error}`, 'error');
        },
      },
    ],
  });
}

function openNewChat() {
  const phone = h('input', { class: 'input', placeholder: 'e.g. 447700900123', inputmode: 'tel' });
  const name = h('input', { class: 'input', placeholder: 'Contact name (optional)' });
  const form = templateForm(null);
  modal({
    title: 'Message a new contact',
    body: h(
      'div',
      {},
      field('WhatsApp number', phone, 'Full number with country code, digits only.'),
      field('Name', name),
      h('div', { class: 'callout callout-info' }, 'WhatsApp requires an approved template for the first message from your business.'),
      form.el
    ),
    actions: [
      { label: 'Cancel' },
      {
        label: 'Start conversation',
        primary: true,
        onClick: async () => {
          if (!form.valid()) throw new Error('Choose a template and fill in its variables');
          const r = await api('POST', '/contacts', { phone: phone.value, name: name.value, ...form.value() });
          if (r.message.status === 'failed') toast(`Not delivered: ${r.message.error}`, 'error');
          state.filter = 'open';
          await loadContacts();
          openContact(r.contact.id);
        },
      },
    ],
  });
}

function toLocalInput(t) {
  const d = new Date(t);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function openFollowupModal() {
  const c = state.detail?.contact;
  if (!c) return;
  let kind = c.window_open ? 'text' : 'template';
  const tomorrow = new Date(Date.now() + 86400000);
  tomorrow.setMinutes(0, 0, 0);
  const when = h('input', { class: 'input', type: 'datetime-local', value: toLocalInput(tomorrow), min: toLocalInput(Date.now()) });
  const text = h('textarea', { class: 'input', rows: '4', placeholder: 'Hi {{first_name}}, just checking in on your application…' });
  const tpl = templateForm(c, { placeholders: true });
  const cancel = h('input', { type: 'checkbox', checked: true });
  const windowHint = h('div', { class: 'callout' });
  const textBox = h('div', {}, windowHint, field('Message', text, 'Placeholders: {{first_name}}, {{name}}, {{agent}}, {{company}}'));
  const tplBox = h('div', {}, tpl.el);
  const seg = h('div', { class: 'seg' });
  const refresh = () => {
    seg.replaceChildren(
      ...[
        ['text', 'Text message'],
        ['template', 'Template'],
      ].map(([k, l]) =>
        h(
          'button',
          {
            type: 'button',
            class: kind === k ? 'active' : '',
            onclick: () => {
              kind = k;
              refresh();
            },
          },
          l
        )
      )
    );
    textBox.classList.toggle('hidden', kind !== 'text');
    tplBox.classList.toggle('hidden', kind !== 'template');
    const at = new Date(when.value).getTime();
    const closesAt = (c.last_inbound_at || 0) + 86400000;
    const ok = c.last_inbound_at && at < closesAt;
    windowHint.className = ok ? 'callout callout-info' : 'callout';
    windowHint.textContent = ok
      ? `Plain text works until ${fmtDateTime(closesAt)} (24 hours after the contact's last message).`
      : 'At this time the 24-hour window will be closed, so a plain text follow-up would fail. Use a template, or pick an earlier time.';
  };
  when.addEventListener('change', refresh);
  refresh();
  modal({
    title: `Schedule follow-up for ${displayName(c)}`,
    wide: true,
    body: h('div', {}, field('Send at', when), seg, textBox, tplBox, h('label', { class: 'check' }, cancel, 'Cancel automatically if the contact replies first')),
    actions: [
      { label: 'Cancel' },
      {
        label: 'Schedule',
        primary: true,
        onClick: async () => {
          const sendAt = new Date(when.value).getTime();
          if (!sendAt) throw new Error('Pick a date and time');
          const body = { send_at: sendAt, kind, cancel_on_reply: cancel.checked };
          if (kind === 'text') body.body = text.value;
          else {
            if (!tpl.valid()) throw new Error('Fill in all template variables');
            Object.assign(body, tpl.value());
          }
          await api('POST', `/contacts/${c.id}/followups`, body);
          toast('Follow-up scheduled');
        },
      },
    ],
  });
}

// ----- side panel -----
function renderSide() {
  const side = $('#side-pane');
  if (!side) return;
  const focused = document.activeElement;
  if (focused && side.contains(focused) && focused.matches('input, textarea')) {
    sidePending = true;
    return;
  }
  sidePending = false;
  const d = state.detail;
  if (!d) return side.replaceChildren();
  const c = d.contact;

  const reply = can('inbox.reply');
  const stage = h(
    'select',
    { class: 'input input-sm', value: c.stage, disabled: !reply, onchange: (e) => patchContact({ stage: e.target.value }) },
    [...new Set([...(state.settings.stages || []), c.stage])].map((s) => h('option', { value: s }, s))
  );
  const tagInput = h('input', {
    class: 'input input-sm',
    'aria-label': 'Add a tag',
    placeholder: 'Add tag and press Enter',
    onkeydown: (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const v = e.target.value.trim();
      e.target.value = '';
      if (v && !c.tags.includes(v)) patchContact({ tags: [...c.tags, v] });
    },
    onblur: () => sidePending && setTimeout(renderSide),
  });
  const tags = h(
    'div',
    { class: 'tags' },
    c.tags.map((t) => h('span', { class: 'tag' }, t, reply ? h('button', { title: `Remove tag ${t}`, onclick: () => patchContact({ tags: c.tags.filter((x) => x !== t) }) }, '×') : null))
  );

  let windowText;
  if (c.window_open) {
    const left = c.last_inbound_at + 86400000 - Date.now();
    windowText = h('span', { class: 'ok-text' }, `Open · ${Math.floor(left / 3600000)}h ${Math.floor((left % 3600000) / 60000)}m left`);
  } else {
    windowText = h('span', { class: 'warn-text' }, 'Closed · template only');
  }

  const fu = d.followups;
  side.replaceChildren(
    h(
      'div',
      { class: 'side-card' },
      h(
        'div',
        { class: 'side-profile' },
        avatar(c, 'lg'),
        h(
          'div',
          { style: 'min-width:0' },
          h('div', { class: 'side-name' }, displayName(c), reply ? h('button', { class: 'icon-btn', title: 'Edit name', 'aria-label': 'Edit name', onclick: editName }, '✎') : null),
          h('div', { class: 'muted' }, `+${c.wa_id}`),
          c.profile_name && c.profile_name !== c.name ? h('div', { class: 'muted small' }, `WhatsApp name: ${c.profile_name}`) : null
        )
      ),
      field('Stage', stage),
      h('div', { class: 'field' }, h('span', {}, 'Tags'), tags, reply ? tagInput : null),
      (state.settings.contact_fields || []).map((f) =>
        field(
          f.label,
          h('input', {
            class: 'input input-sm',
            value: c.fields?.[f.key] || '',
            disabled: !reply,
            maxlength: '500',
            placeholder: reply ? 'Add…' : '—',
            onkeydown: (e) => e.key === 'Enter' && e.target.blur(),
            onblur: (e) => {
              const v = e.target.value.trim();
              if (v !== (c.fields?.[f.key] || '')) patchContact({ fields: { [f.key]: v } });
              else if (sidePending) setTimeout(renderSide);
            },
          })
        )
      ),
      h('div', { class: 'info-row' }, h('span', {}, 'Reply window'), windowText),
      h('div', { class: 'info-row' }, h('span', {}, 'Assigned to'), h('span', {}, c.assignee_name || 'Nobody')),
      h('div', { class: 'info-row' }, h('span', {}, 'First contact'), h('span', {}, fmtDateTime(c.created_at))),
      h('div', { class: 'info-row' }, h('span', {}, 'Last message from contact'), h('span', {}, c.last_inbound_at ? fmtDateTime(c.last_inbound_at) : '—')),
      h('div', { class: 'info-row' }, h('span', {}, 'Messages'), h('span', {}, String(d.message_count ?? d.messages.length)))
    ),
    h(
      'div',
      { class: 'side-card' },
      h('div', { class: 'side-card-head' }, h('h4', {}, 'Follow-ups'), reply ? h('button', { class: 'btn btn-ghost btn-sm', onclick: openFollowupModal }, '+ Schedule') : null),
      fu.length
        ? fu.map((f) =>
            h(
              'div',
              { class: 'followup' },
              h(
                'div',
                { class: 'followup-top' },
                h('span', { class: `pill pill-${f.status === 'sending' ? 'pending' : f.status}` }, f.status),
                h('span', { class: 'muted small' }, fmtDateTime(f.send_at)),
                f.status === 'pending' && reply ? h('button', { class: 'btn btn-ghost btn-sm', onclick: () => cancelFollowup(f.id) }, 'Cancel') : null
              ),
              h('div', { class: 'followup-body' }, f.kind === 'template' ? `📄 ${f.template_name || 'template'}` : fillLocal(f.body || '', c, c.assignee_name || 'our team')),
              h('div', { class: 'muted small' }, f.rule_name ? `Rule: ${f.rule_name}` : f.created_by_name ? `By ${f.created_by_name}` : ''),
              f.error && f.status !== 'pending' ? h('div', { class: f.status === 'failed' ? 'followup-error' : 'muted small' }, f.error) : null
            )
          )
        : h('div', { class: 'muted small' }, 'Nothing scheduled.')
    )
  );
}

async function patchContact(fields) {
  const cid = state.current;
  try {
    const c = await api('PATCH', `/contacts/${cid}`, fields);
    if (state.detail?.contact.id === cid) {
      state.detail.contact = c;
      renderChatHead();
      renderSide();
    }
  } catch (e) {
    toast(e.message, 'error');
    if (state.detail) renderChatHead();
  }
}

function editName() {
  const c = state.detail.contact;
  const input = h('input', { class: 'input', value: c.name || '', placeholder: c.profile_name || 'Contact name' });
  modal({
    title: 'Edit contact name',
    body: field('Name', input, 'Leave empty to use their WhatsApp profile name.'),
    actions: [{ label: 'Cancel' }, { label: 'Save', primary: true, onClick: () => patchContact({ name: input.value }) }],
  });
}

async function cancelFollowup(id) {
  try {
    await api('DELETE', `/followups/${id}`);
  } catch (e) {
    toast(e.message, 'error');
  }
}

async function exportChat() {
  const c = state.detail.contact;
  try {
    const blob = await api('GET', `/contacts/${c.id}/export`);
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: `conversation-${c.wa_id}.txt` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  } catch (e) {
    toast(e.message, 'error');
  }
}

async function deleteContact() {
  const c = state.detail.contact;
  const ok = await confirmModal('Delete conversation?', `This permanently deletes the full history with ${displayName(c)}, including notes. This cannot be undone.`, 'Delete');
  if (!ok) return;
  try {
    await api('DELETE', `/contacts/${c.id}`);
    closeChat();
    loadContacts();
  } catch (e) {
    toast(e.message, 'error');
  }
}

// ----- demo mode simulator -----
const simMemory = { phone: '447700900' + String(Math.floor(100 + Math.random() * 900)), name: 'Alex Morgan' };
function openSimulator(contact) {
  const phone = h('input', { class: 'input', value: contact ? contact.wa_id : simMemory.phone, disabled: !!contact });
  const name = h('input', { class: 'input', value: contact ? contact.profile_name || contact.name || '' : simMemory.name, disabled: !!contact });
  const sample = industrySample();
  const text = h('textarea', { class: 'input', rows: '3', placeholder: sample.text });
  modal({
    title: contact ? `Simulate a reply from ${displayName(contact)}` : 'Simulate an incoming message',
    body: h(
      'div',
      {},
      h('div', { class: 'callout callout-info' }, 'Demo mode: this runs the same code path as a real WhatsApp webhook (auto-assign, auto-replies, follow-up cancelling). Nothing is sent to a phone.'),
      field('Contact WhatsApp number', phone),
      field('WhatsApp profile name', name),
      field('Message', text, `Tip: include the word "${sample.keyword}" to trigger the sample keyword rule.`)
    ),
    actions: [
      { label: 'Cancel' },
      {
        label: 'Send as contact',
        primary: true,
        onClick: async () => {
          if (!contact) Object.assign(simMemory, { phone: phone.value, name: name.value });
          const r = await api('POST', '/dev/simulate', { phone: phone.value, name: name.value, text: text.value });
          if (!contact && r.contactId && state.view === 'inbox') {
            await loadContacts();
            openContact(r.contactId);
          }
        },
      },
    ],
  });
}

/** 'system', 'light' or 'dark'. The choice is kept on this device. */
const currentTheme = () => document.documentElement.getAttribute('data-theme') || 'system';
function setTheme(theme) {
  if (theme === 'system') {
    localStorage.removeItem('hi_theme');
    document.documentElement.removeAttribute('data-theme');
  } else {
    localStorage.setItem('hi_theme', theme);
    document.documentElement.setAttribute('data-theme', theme);
  }
}

function openAccount() {
  const themeSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Appearance' });
  const drawTheme = () =>
    themeSeg.replaceChildren(
      ...[
        ['system', 'Same as device'],
        ['light', 'Light'],
        ['dark', 'Dark'],
      ].map(([key, label]) =>
        h(
          'button',
          {
            type: 'button',
            class: currentTheme() === key ? 'active' : '',
            'aria-pressed': String(currentTheme() === key),
            onclick: () => {
              setTheme(key);
              drawTheme();
            },
          },
          label
        )
      )
    );
  drawTheme();
  const cur = h('input', { class: 'input', type: 'password', autocomplete: 'current-password' });
  const next = h('input', { class: 'input', type: 'password', autocomplete: 'new-password' });
  modal({
    title: 'Your account',
    body: h(
      'div',
      {},
      h('p', { style: 'margin-top:0' }, `${state.user.name} · ${state.user.email} · ${state.user.role}`),
      h('div', { class: 'field' }, h('span', {}, 'Appearance'), themeSeg, h('span', { class: 'hint' }, 'Saved on this device.')),
      h('h4', { class: 'form-section' }, 'Change password'),
      field('Current password', cur),
      field('New password', next, 'At least 8 characters.')
    ),
    actions: [
      { label: 'Close' },
      {
        label: 'Change password',
        primary: true,
        onClick: async () => {
          await api('POST', '/me/password', { current: cur.value, next: next.value });
          toast('Password changed');
        },
      },
    ],
  });
}

// ---------- settings ----------
function settingsTabs() {
  // Without an active plan only billing (and the operator panel) stay reachable.
  const all = [
    ['dashboard', 'Dashboard', 'reports'],
    ['setup', 'WhatsApp connection', 'settings'],
    ['team', 'Team', 'team'],
    ['automation', 'Automation', 'settings'],
    ['broadcasts', 'Broadcasts', 'broadcasts'],
    ['contacts', 'Contacts', 'contacts.manage'],
    ['integrations', 'Integrations', 'integrations'],
    ['rules', 'Rules & follow-ups', 'automations'],
    ['templates', 'Templates', null],
    ['canned', 'Quick replies', null],
    ['billing', 'Billing', 'billing'],
  ];
  const tabs = all
    .filter(([k, , perm]) => (hasAccess() ? !perm || can(perm) : k === 'billing' && can('billing')))
    .map(([k, l]) => [k, l]);
  if (state.user?.is_superadmin) tabs.push(['platform', 'Platform (operator)']);
  return tabs;
}

function renderSettings() {
  const tabs = settingsTabs();
  if (!tabs.some(([k]) => k === state.settingsTab)) state.settingsTab = tabs[0][0];
  const body = h('div', { class: 'settings-body', id: 'settings-body' });
  const nav = h(
    'nav',
    { class: 'settings-nav', 'aria-label': 'Settings' },
    tabs.map(([k, l]) =>
      h(
        'button',
        {
          class: state.settingsTab === k ? 'active' : '',
          'aria-current': state.settingsTab === k ? 'page' : null,
          onclick: (e) => {
            state.settingsTab = k;
            history.replaceState(null, '', `#settings/${k}`);
            nav.querySelectorAll('button').forEach((b) => {
              b.classList.remove('active');
              b.removeAttribute('aria-current');
            });
            e.currentTarget.classList.add('active');
            e.currentTarget.setAttribute('aria-current', 'page');
            renderSettingsTab();
          },
        },
        l
      )
    )
  );
  setTimeout(renderSettingsTab);
  return h('div', { class: 'settings' }, nav, body);
}

async function renderSettingsTab() {
  const body = $('#settings-body');
  if (!body) return;
  body.replaceChildren(h('div', { class: 'loading' }, 'Loading…'));
  const fn = {
    dashboard: tabDashboard,
    team: tabTeam,
    automation: tabAutomation,
    contacts: tabContacts,
    integrations: tabIntegrations,
    broadcasts: tabBroadcasts,
    rules: tabRules,
    templates: tabTemplates,
    canned: tabCanned,
    setup: tabSetup,
    billing: tabBilling,
    platform: tabPlatform,
  }[state.settingsTab];
  try {
    const content = await fn();
    if ($('#settings-body') === body) body.replaceChildren(...[content].flat(Infinity).filter((n) => n != null && n !== false));
  } catch (e) {
    body.replaceChildren(h('div', { class: 'callout' }, e.message));
  }
}

let dashDays = 7;

/**
 * Line chart of a few daily series, drawn as SVG. Series colors come from the --series-N
 * variables on .viz-root. Hovering shows a crosshair and a tooltip with every series' value.
 */
function lineChart(days, series) {
  const W = 720, H = 240, L = 36, R = 12, T = 12, B = 26;
  const max = Math.max(1, ...series.flatMap((x) => x.values));
  // A round top value and four steps for the grid.
  const step = [1, 2, 5, 10].map((m) => m * 10 ** Math.floor(Math.log10(max / 4 || 1))).find((v) => v * 4 >= max) || Math.ceil(max / 4);
  const top = Math.max(step * 4, 4);
  const x = (i) => L + (days.length === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (days.length - 1));
  const y = (v) => T + (H - T - B) * (1 - v / top);
  const short = (d) => new Date(d + 'T12:00:00').toLocaleDateString([], { month: 'short', day: 'numeric' });
  const every = Math.ceil(days.length / 7);
  const grid = [0, 1, 2, 3, 4]
    .map((k) => {
      const v = (top / 4) * k;
      return '<line class="viz-grid" x1="' + L + '" x2="' + (W - R) + '" y1="' + y(v) + '" y2="' + y(v) + '"/><text class="viz-tick" x="' + (L - 6) + '" y="' + (y(v) + 4) + '" text-anchor="end">' + v + '</text>';
    })
    .join('');
  const ticks = days
    .map((d, i) => ((days.length - 1 - i) % every === 0 ? '<text class="viz-tick" x="' + x(i) + '" y="' + (H - 6) + '" text-anchor="' + (i === days.length - 1 && days.length > 1 ? 'end' : 'middle') + '">' + short(d) + '</text>' : ''))
    .join('');
  const lines = series
    .map((sr, n) => '<polyline class="viz-line" style="stroke:var(--series-' + (n + 1) + ')" points="' + sr.values.map((v, i) => x(i) + ',' + y(v)).join(' ') + '"/>')
    .join('');
  const dots = series.map((sr, n) => '<circle class="viz-dot" r="4" style="fill:var(--series-' + (n + 1) + ')" visibility="hidden"/>').join('');
  const wrap = h('div', { class: 'viz-root viz-chart' });
  wrap.innerHTML =
    '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Messages per day">' + grid + ticks +
    '<line class="viz-cross" y1="' + T + '" y2="' + (H - B) + '" visibility="hidden"/>' + lines + dots + '</svg>';
  const svg = wrap.querySelector('svg');
  const cross = svg.querySelector('.viz-cross');
  const dotEls = [...svg.querySelectorAll('.viz-dot')];
  const tip = h('div', { class: 'viz-tip hidden' });
  wrap.append(tip);
  const hide = () => {
    tip.classList.add('hidden');
    cross.setAttribute('visibility', 'hidden');
    dotEls.forEach((d) => d.setAttribute('visibility', 'hidden'));
  };
  const show = (clientX) => {
    const box = svg.getBoundingClientRect();
    const px = ((clientX - box.left) / box.width) * W;
    const i = Math.max(0, Math.min(days.length - 1, Math.round(((px - L) / (W - L - R)) * (days.length - 1))));
    cross.setAttribute('x1', x(i));
    cross.setAttribute('x2', x(i));
    cross.setAttribute('visibility', 'visible');
    dotEls.forEach((d, n) => {
      d.setAttribute('cx', x(i));
      d.setAttribute('cy', y(series[n].values[i]));
      d.setAttribute('visibility', 'visible');
    });
    tip.replaceChildren(
      h('strong', {}, new Date(days[i] + 'T12:00:00').toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })),
      ...series.map((sr, n) => h('div', { class: 'viz-tip-row' }, h('span', { class: 'viz-key', style: 'background:var(--series-' + (n + 1) + ')' }), h('span', {}, sr.name), h('b', {}, String(sr.values[i]))))
    );
    tip.classList.remove('hidden');
    const left = (x(i) / W) * box.width;
    tip.style.left = Math.max(0, Math.min(box.width - tip.offsetWidth, left > box.width / 2 ? left - tip.offsetWidth - 12 : left + 12)) + 'px';
  };
  svg.addEventListener('mousemove', (e) => show(e.clientX));
  svg.addEventListener('mouseleave', hide);
  svg.addEventListener('touchstart', (e) => show(e.touches[0].clientX), { passive: true });
  return h(
    'div',
    {},
    h('div', { class: 'viz-root viz-legend' }, series.map((sr, n) => h('span', {}, h('span', { class: 'viz-key', style: 'background:var(--series-' + (n + 1) + ')' }), sr.name))),
    wrap
  );
}

async function tabDashboard() {
  const s = await api('GET', '/stats?days=' + dashDays);
  const r = s.range;
  const rangeLabel = dashDays === 1 ? 'today' : 'last ' + dashDays + ' days';
  const stat = (label, value, note) => h('div', { class: 'stat' }, h('div', { class: 'l' }, label), h('div', { class: 'v' }, value), note ? h('div', { class: 'stat-note' }, note) : null);
  // Change against the period just before, as plain text: more or fewer is not good or bad by itself.
  const change = (now, before) => {
    if (now == null || before == null || !before) return 'No earlier data to compare';
    const pct = Math.round(((now - before) / before) * 100);
    return (pct > 0 ? '▲ ' + pct + '%' : pct < 0 ? '▼ ' + Math.abs(pct) + '%' : 'No change') + ' vs the ' + (dashDays === 1 ? 'day' : dashDays + ' days') + ' before';
  };
  const cur = r.current;
  const prev = r.previous;
  const pick = h(
    'div',
    { class: 'seg', role: 'group', 'aria-label': 'Period' },
    [
      [7, '7 days'],
      [30, '30 days'],
      [90, '90 days'],
    ].map(([d, label]) =>
      h(
        'button',
        {
          class: dashDays === d ? 'active' : '',
          'aria-pressed': String(dashDays === d),
          onclick: () => {
            dashDays = d;
            renderSettingsTab();
          },
        },
        label
      )
    )
  );
  const series = [
    { name: 'Received', values: r.series.map((d) => d.received) },
    { name: 'Sent by team', values: r.series.map((d) => d.sent) },
    { name: 'Automated', values: r.series.map((d) => d.automated) },
  ];
  const days = r.series.map((d) => d.day);
  const exportCsv = () => {
    const rows = [['Day', 'Received', 'Sent by team', 'Automated'], ...r.series.map((d) => [d.day, d.received, d.sent, d.automated])];
    downloadBlob(new Blob([rows.map((x) => x.join(',')).join('\r\n') + '\r\n'], { type: 'text/csv' }), 'messages-' + days[0] + '-to-' + days[days.length - 1] + '.csv');
  };
  const stageMax = Math.max(1, ...s.stages.map((x) => x.n));
  return [
    h('h2', {}, 'Dashboard'),
    h('p', { class: 'muted' }, 'How the team is keeping up with conversations.'),
    h('h3', { class: 'dash-h' }, 'Right now'),
    h(
      'div',
      { class: 'stats' },
      stat('Open conversations', s.totals.open),
      stat('Waiting for reply', s.totals.awaiting_reply),
      state.settings.sla_minutes > 0 ? stat('Over response target', s.totals.overdue) : null,
      stat('Unassigned', s.totals.unassigned),
      stat('Pending follow-ups', s.pendingFollowups)
    ),
    h('div', { class: 'dash-range' }, h('h3', { class: 'dash-h' }, 'Over time'), pick),
    h(
      'div',
      { class: 'stats' },
      stat('Messages received', cur.received, change(cur.received, prev.received)),
      stat('Sent by team', cur.sent, change(cur.sent, prev.sent)),
      stat('New contacts', cur.new_contacts, change(cur.new_contacts, prev.new_contacts)),
      stat('Typical response time', cur.responses ? fmtDuration(cur.response_median_ms) : '—', cur.responses ? change(cur.response_median_ms, prev.response_median_ms) : 'No replies in this period'),
      stat('Conversations closed', cur.closed, change(cur.closed, prev.closed)),
      stat('Not delivered', cur.failed, change(cur.failed, prev.failed))
    ),
    h(
      'div',
      { class: 'card' },
      h('div', { class: 'card-head' }, h('h3', {}, 'Messages per day, ' + rangeLabel), h('button', { class: 'btn btn-ghost btn-sm', onclick: exportCsv }, 'Download CSV')),
      lineChart(days, series),
      h(
        'details',
        { class: 'viz-table' },
        h('summary', {}, 'Show as a table'),
        h(
          'table',
          { class: 'table' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Day'), series.map((x) => h('th', {}, x.name)))),
          h('tbody', {}, r.series.map((d) => h('tr', {}, h('td', {}, d.day), h('td', {}, d.received), h('td', {}, d.sent), h('td', {}, d.automated))))
        )
      ),
      h('p', { class: 'muted small', style: 'margin-bottom:0' }, 'Days are counted in ' + r.timezone + ', the time zone of your working hours.')
    ),
    h(
      'div',
      { class: 'card' },
      h('h3', {}, 'Team, ' + rangeLabel),
      h(
        'table',
        { class: 'table' },
        h(
          'thead',
          {},
          h('tr', {}, h('th', {}, 'Team member'), h('th', {}, 'Open now'), h('th', {}, 'Waiting now'), h('th', {}, 'Messages sent'), h('th', {}, 'Replies to waiting contacts'), h('th', {}, 'Typical response time'), h('th', {}, 'Closed'))
        ),
        h(
          'tbody',
          {},
          s.team.map((u) =>
            h(
              'tr',
              {},
              h('td', {}, u.name, u.active ? '' : ' (inactive)'),
              h('td', {}, u.open_chats),
              h('td', {}, u.awaiting_reply),
              h('td', {}, u.period?.sent ?? 0),
              h('td', {}, u.period?.responses ?? 0),
              h('td', {}, u.period?.responses ? fmtDuration(u.period.response_median_ms) : '—'),
              h('td', {}, u.period?.closed ?? 0)
            )
          )
        )
      ),
      h('p', { class: 'muted small', style: 'margin-bottom:0' }, 'Response time runs from a contact\'s first unanswered message to the reply from a team member, in clock time. "Typical" is the median: half of the replies were faster.')
    ),
    h(
      'div',
      { class: 'card viz-root' },
      h('h3', {}, 'Contacts by stage'),
      (state.settings.stages || []).map((st) => {
        const n = s.stages.find((x) => x.stage === st)?.n || 0;
        return h('div', { class: 'stage-row' }, h('span', { class: 'stage-name' }, st), h('div', { class: 'stage-track' }, h('div', { class: 'stage-bar', style: 'width:' + (n / stageMax) * 100 + '%' })), h('span', { class: 'stage-n' }, String(n)));
      })
    ),
  ];
}

async function tabTeam() {
  const users = await api('GET', '/users');
  state.users = users;
  const name = h('input', { class: 'input', placeholder: 'Full name' });
  const email = h('input', { class: 'input', type: 'email', placeholder: 'name@company.com' });
  const pw = h('input', { class: 'input', type: 'text', placeholder: 'Leave empty to send an invite', autocomplete: 'off' });
  // After an invite: say it was emailed, or hand the admin the link when it was not.
  const showInvite = (u, inv) => {
    if (inv.email_sent) return toast(`Invite sent to ${u.email}`);
    modal({
      title: `Invite link for ${u.name}`,
      body: h(
        'div',
        {},
        h(
          'p',
          { class: 'muted' },
          inv.error
            ? `${inv.error} Send ${u.name} this link yourself instead.`
            : `Email is not set up on this server, so the invite was not sent. Send ${u.name} this link yourself.`
        ),
        copyRow('Link', inv.url),
        h('p', { class: 'muted small' }, 'It works once and expires in 7 days. Anyone with the link can join as this person, so share it privately.')
      ),
      actions: [{ label: 'Done', primary: true }],
    });
  };
  const assignableRoles = (state.config.roles || []).filter((r) => r.key !== 'owner');
  const roleOptions = (selected) => assignableRoles.map((r) => h('option', { value: r.key, selected: r.key === selected }, r.label));
  const roleHint = h('span', { class: 'hint' });
  const role = h('select', { class: 'input', onchange: () => (roleHint.textContent = assignableRoles.find((r) => r.key === role.value)?.description || '') }, roleOptions('agent'));
  roleHint.textContent = assignableRoles.find((r) => r.key === 'agent')?.description || '';
  const update = async (id, fields) => {
    try {
      state.users = await api('PATCH', `/users/${id}`, fields);
      toast('Saved');
    } catch (e) {
      toast(e.message, 'error');
    }
    renderSettingsTab();
  };
  return [
    h('h2', {}, 'Team'),
    h('p', { class: 'muted' }, 'Everyone here shares the same WhatsApp number. Each person\'s role decides what they can see and do.'),
    h(
      'div',
      { class: 'card' },
      h('h3', {}, 'Roles'),
      h(
        'table',
        { class: 'table roles-table' },
        h('tbody', {}, (state.config.roles || []).map((r) => h('tr', {}, h('td', {}, h('strong', {}, r.label)), h('td', { class: 'muted' }, r.description))))
      )
    ),
    h(
      'div',
      { class: 'card' },
      h(
        'table',
        { class: 'table' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Name'), h('th', {}, 'Email'), h('th', {}, 'Role'), h('th', {}, 'Status'), h('th', {}, ''))),
        h(
          'tbody',
          {},
          users.map((u) =>
            h(
              'tr',
              {},
              h('td', {}, u.name),
              h('td', {}, u.email),
              h(
                'td',
                {},
                u.role === 'owner'
                  ? h('span', { class: 'pill pill-stage' }, 'Owner')
                  : h(
                      'select',
                      { class: 'input input-sm', value: u.role, disabled: u.id === state.user.id, onchange: (e) => update(u.id, { role: e.target.value }) },
                      roleOptions(u.role)
                    )
              ),
              h('td', {}, !u.active ? h('span', { class: 'muted' }, 'Deactivated') : u.invited ? h('span', { class: 'pill pill-pending' }, 'Invited') : 'Active'),
              h(
                'td',
                { style: 'text-align:right' },
                h(
                  'button',
                  {
                    class: 'btn btn-ghost btn-sm',
                    onclick: () => {
                      const p = h('input', { class: 'input', type: 'text', autocomplete: 'off' });
                      modal({
                        title: `Set a new password for ${u.name}`,
                        body: field('New password', p, 'At least 8 characters. Share it with them privately.'),
                        actions: [{ label: 'Cancel' }, { label: 'Save', primary: true, onClick: () => update(u.id, { password: p.value }) }],
                      });
                    },
                  },
                  u.invited ? 'Set password' : 'Reset password'
                ),
                u.invited && u.active
                  ? h(
                      'button',
                      {
                        class: 'btn btn-ghost btn-sm',
                        onclick: async (e) => {
                          e.currentTarget.disabled = true;
                          try {
                            showInvite(u, (await api('POST', `/users/${u.id}/invite`)).invite);
                          } catch (ex) {
                            toast(ex.message, 'error');
                          }
                          e.target.disabled = false;
                        },
                      },
                      'Resend invite'
                    )
                  : null,
                u.id !== state.user.id && u.role !== 'owner'
                  ? h(
                      'button',
                      { class: 'btn btn-ghost btn-sm', onclick: () => update(u.id, { active: !u.active }) },
                      u.active ? 'Deactivate' : 'Reactivate'
                    )
                  : null
              )
            )
          )
        )
      )
    ),
    h(
      'div',
      { class: 'card' },
      h('h3', {}, 'Add a team member'),
      h('div', { class: 'row' }, field('Name', name), field('Email', email)),
      h(
        'div',
        { class: 'row' },
        field('Password (optional)', pw, 'Leave empty and they get an invite link to choose their own. Or set a temporary password (8+ characters) and share it yourself.'),
        h('label', { class: 'field' }, h('span', {}, 'Role'), role, roleHint)
      ),
      h(
        'button',
        {
          class: 'btn btn-primary',
          onclick: async () => {
            try {
              const added = { name: name.value.trim(), email: email.value.trim() };
              const r = await api('POST', '/users', { ...added, password: pw.value, role: role.value });
              state.users = r.users;
              await renderSettingsTab();
              if (r.invite) showInvite(added, r.invite);
              else toast(`${added.name} added. Share the email and temporary password with them.`);
            } catch (e) {
              toast(e.message, 'error');
            }
          },
        },
        'Add member'
      )
    ),
  ];
}

let broadcastPoll = null;
async function tabBroadcasts() {
  clearTimeout(broadcastPoll);
  const { broadcasts, opt_out_tag: optOut } = await api('GET', '/broadcasts');
  // While something is still going out, refresh the numbers every few seconds.
  // Delivery and read receipts keep arriving for a little while after the last message went out.
  if (broadcasts.some((b) => b.status === 'sending' || Date.now() - b.finished_at < 30_000)) {
    broadcastPoll = setTimeout(() => {
      if (state.view === 'settings' && state.settingsTab === 'broadcasts' && !$('#modal-root')?.firstChild) refreshBroadcasts();
    }, 3000);
  }
  const pct = (n, of) => (of ? `${Math.round((n / of) * 100)}%` : '–');
  const audienceText = (f) => [f.stage && `stage "${f.stage}"`, f.tag && `tag "${f.tag}"`].filter(Boolean).join(' and ') || 'all contacts';
  const stat = (label, n, of) => h('div', { class: 'bc-stat' }, h('strong', {}, String(n)), h('span', {}, label), of != null ? h('span', { class: 'muted' }, pct(n, of)) : null);
  const card = (b) => {
    const done = b.total - b.queued;
    const errors = h('div', {});
    return h(
      'div',
      { class: 'card bc-card' },
      h(
        'div',
        { class: 'bc-head' },
        h('div', {}, h('h3', {}, b.name), h('div', { class: 'muted small' }, `Template ${b.template_name} · to ${audienceText(b.filter)} · ${fmtDateTime(b.created_at)}${b.created_by_name ? ` · ${b.created_by_name}` : ''}`)),
        h('span', { class: `pill pill-${b.status === 'sending' ? 'pending' : b.status === 'done' ? 'sent' : 'cancelled'}` }, b.status === 'sending' ? `Sending ${done} of ${b.total}` : b.status === 'done' ? 'Finished' : 'Stopped'),
        b.status === 'sending'
          ? h(
              'button',
              {
                class: 'btn btn-sm',
                onclick: async () => {
                  if (!(await confirmModal('Stop this broadcast?', `${b.queued} contact${b.queued === 1 ? '' : 's'} have not been sent to yet and will be left out. Messages already sent stay sent.`, 'Stop sending'))) return;
                  try {
                    await api('POST', `/broadcasts/${b.id}/cancel`);
                  } catch (e) {
                    toast(e.message, 'error');
                  }
                  refreshBroadcasts();
                },
              },
              'Stop'
            )
          : null
      ),
      b.status === 'sending' ? h('div', { class: 'bc-bar' }, h('div', { style: `width:${pct(done, b.total)}` })) : null,
      h(
        'div',
        { class: 'bc-stats' },
        stat('Recipients', b.total),
        stat('Sent', b.sent, b.total),
        stat('Delivered', b.delivered, b.sent),
        stat('Read', b.read, b.sent),
        stat('Replied', b.replied, b.sent),
        stat('Failed', b.failed, b.total),
        b.cancelled ? stat('Left out', b.cancelled) : null
      ),
      b.failed
        ? h(
            'button',
            {
              class: 'btn btn-ghost btn-sm',
              onclick: async (e) => {
                e.currentTarget.remove();
                const list = await api('GET', `/broadcasts/${b.id}/errors`).catch(() => []);
                errors.replaceChildren(h('ul', { class: 'import-notes' }, list.map((x) => h('li', {}, `${x.n} × ${x.reason}`))));
              },
            },
            'Why did some fail?'
          )
        : null,
      errors
    );
  };
  return [
    h('div', { class: 'bc-title' }, h('h2', {}, 'Broadcasts'), h('button', { class: 'btn btn-primary', onclick: () => openBroadcastModal(optOut) }, '+ New broadcast')),
    h('p', { class: 'muted' }, 'Send one approved template to many contacts at once, for example an announcement to everyone in a stage or with a tag.'),
    broadcasts.length ? broadcasts.map(card) : h('div', { class: 'card muted' }, 'No broadcasts yet.'),
  ];
}
const refreshBroadcasts = () => state.view === 'settings' && state.settingsTab === 'broadcasts' && renderSettingsTab();

function openBroadcastModal(optOut) {
  const name = h('input', { class: 'input', maxlength: '80', placeholder: 'e.g. March price update' });
  const stage = h('select', { class: 'input' }, h('option', { value: '' }, 'Any stage'), (state.settings.stages || []).map((s) => h('option', { value: s }, s)));
  const tag = h('input', { class: 'input', maxlength: '40', placeholder: 'Any tag' });
  const form = templateForm(null, { placeholders: true });
  const reach = h('div', { class: 'callout callout-info' }, 'Counting contacts…');
  let count = null;
  let seq = 0;
  let armed = null;
  const confirmNote = h('p', { class: 'warn-text small', style: 'margin:0' });
  const recount = debounce(async () => {
    const mine = ++seq;
    // A changed audience needs confirming again.
    armed = null;
    confirmNote.textContent = '';
    const btn = $('#modal-root .modal-foot .btn-primary');
    if (btn) btn.textContent = 'Send broadcast';
    try {
      const r = await api('POST', '/broadcasts/preview', { stage: stage.value, tag: tag.value.trim() });
      if (mine !== seq) return;
      count = r.count;
      reach.textContent = `This will go to ${r.count} contact${r.count === 1 ? '' : 's'}.${r.opted_out ? ` ${r.opted_out} more ${r.opted_out === 1 ? 'is' : 'are'} tagged "${optOut}" and will be left out.` : ''}`;
    } catch (e) {
      reach.textContent = e.message;
    }
  }, 250);
  stage.onchange = recount;
  tag.oninput = recount;
  recount();
  modal({
    title: 'New broadcast',
    wide: true,
    body: h(
      'div',
      {},
      field('Name', name, 'Only your team sees this.'),
      form.el,
      h('div', { class: 'row' }, field('Stage', stage), field('Tag', tag)),
      reach,
      h(
        'p',
        { class: 'muted small' },
        `Only message people who agreed to hear from you: WhatsApp can restrict numbers that get blocked or reported. Contacts tagged "${optOut}" are always left out. Meta may charge per template message.`
      ),
      confirmNote
    ),
    actions: [
      { label: 'Cancel' },
      {
        label: 'Send broadcast',
        primary: true,
        onClick: async () => {
          if (!name.value.trim()) throw new Error('Give the broadcast a name');
          if (!form.valid()) throw new Error('Fill in all template variables');
          if (!count) throw new Error('No contacts match this audience');
          // Two clicks: the first one arms the button and names the number being sent.
          if (armed !== count) {
            armed = count;
            const btn = $('#modal-root .modal-foot .btn-primary');
            if (btn) btn.textContent = `Yes, send to ${count} contact${count === 1 ? '' : 's'}`;
            confirmNote.textContent = 'Sending starts right away. You can stop it while it is running, but messages already sent cannot be taken back.';
            return false;
          }
          await api('POST', '/broadcasts', { name: name.value, ...form.value(), stage: stage.value, tag: tag.value.trim() });
          toast('Broadcast started');
          refreshBroadcasts();
        },
      },
    ],
  });
}

async function tabIntegrations() {
  const d = await api('GET', '/integrations');
  const reload = () => renderSettingsTab();
  // A key or secret is shown once, right after it is made.
  const showOnce = (title, label, value, note) =>
    modal({
      title,
      body: h('div', {}, h('div', { class: 'callout' }, 'Copy it now. For safety it is not shown again.'), copyRow(label, value), h('p', { class: 'muted small' }, note)),
      actions: [{ label: 'I have copied it', primary: true }],
    });

  const newKey = () => {
    const name = h('input', { class: 'input', maxlength: '60', placeholder: 'e.g. CRM sync' });
    modal({
      title: 'New API key',
      body: h('div', {}, field('Name', name, 'What will use this key? Only your team sees the name.'), h('p', { class: 'muted small' }, `The key acts as you (${state.user.name}, ${roleLabel(state.user.role)}): it can do what you can do in the inbox, and stops working if your account is deactivated. It cannot manage the team, billing, the WhatsApp connection or integrations.`)),
      actions: [
        { label: 'Cancel' },
        {
          label: 'Create key',
          primary: true,
          onClick: async () => {
            const r = await api('POST', '/api-keys', { name: name.value });
            await reload();
            setTimeout(() => showOnce('Your new API key', 'Key', r.key, `Send it as "Authorization: Bearer <key>" to ${d.api_url}.`));
          },
        },
      ],
    });
  };

  const hookModal = (hook) => {
    const url = h('input', { class: 'input', type: 'url', value: hook?.url || '', placeholder: 'https://example.com/hooks/team-inbox' });
    const boxes = Object.entries(d.events).map(([key, text]) => ({ key, el: h('input', { type: 'checkbox', checked: hook ? hook.events.includes(key) : key === 'message.received' }), text }));
    modal({
      title: hook ? 'Edit webhook' : 'New webhook',
      wide: true,
      body: h(
        'div',
        {},
        field('Address', url, 'We send a POST request with a JSON body here each time one of the chosen events happens.'),
        h('div', { class: 'field' }, h('span', {}, 'Events'), boxes.map((b) => h('label', { class: 'check' }, b.el, h('span', {}, h('code', {}, b.key), ` ${b.text}`)))),
        hook && !hook.active ? h('div', { class: 'callout' }, 'This webhook is switched off. Saving switches it back on.') : null
      ),
      actions: [
        { label: 'Cancel' },
        {
          label: 'Save',
          primary: true,
          onClick: async () => {
            const body = { url: url.value.trim(), events: boxes.filter((b) => b.el.checked).map((b) => b.key) };
            const r = await api(hook ? 'PUT' : 'POST', hook ? `/webhooks/${hook.id}` : '/webhooks', body);
            await reload();
            if (!hook) setTimeout(() => showOnce('Webhook signing secret', 'Secret', r.secret, 'Every request carries an X-TeamInbox-Signature header: "sha256=" followed by the HMAC-SHA256 of the request body, made with this secret. Check it to be sure a request really comes from here.'));
          },
        },
      ],
    });
  };

  const keyRow = (k) =>
    h(
      'div',
      { class: 'list-item' },
      h(
        'div',
        { class: 'li-main' },
        h('div', { class: 'li-title' }, k.name, k.user_active ? null : h('span', { class: 'pill pill-cancelled' }, 'Not working: owner deactivated')),
        h('div', { class: 'li-sub' }, `${k.hint} · acts as ${k.user_name} (${roleLabel(k.user_role)}) · created ${fmtDateTime(k.created_at)} · ${k.last_used_at ? `last used ${fmtDateTime(k.last_used_at)}` : 'never used'}`)
      ),
      h(
        'div',
        { class: 'li-actions' },
        h(
          'button',
          {
            class: 'btn btn-ghost btn-sm',
            onclick: async () => {
              if (!(await confirmModal('Revoke this key?', `"${k.name}" stops working at once. Anything still using it will get errors.`, 'Revoke'))) return;
              await api('DELETE', `/api-keys/${k.id}`).catch((e) => toast(e.message, 'error'));
              reload();
            },
          },
          'Revoke'
        )
      )
    );

  const hookRow = (w) =>
    h(
      'div',
      { class: 'list-item' },
      h(
        'div',
        { class: 'li-main' },
        h('div', { class: 'li-title' }, h('span', { class: 'hook-url' }, w.url), h('span', { class: `pill ${w.active ? 'pill-sent' : 'pill-cancelled'}` }, w.active ? 'On' : 'Off')),
        h(
          'div',
          { class: 'li-sub' },
          [
            w.events.join(', '),
            w.last_delivery_at
              ? `Last delivery ${fmtDateTime(w.last_delivery_at)}: ${w.last_error ? `failed (${w.last_error})` : `OK (${w.last_status})`}${w.failures ? `, ${w.failures} failure${w.failures === 1 ? '' : 's'} in a row` : ''}`
              : 'Nothing delivered yet',
          ].join('\n')
        )
      ),
      h(
        'div',
        { class: 'li-actions' },
        h(
          'button',
          {
            class: 'btn btn-ghost btn-sm',
            onclick: async (e) => {
              const btn = e.currentTarget;
              btn.disabled = true;
              try {
                const r = await api('POST', `/webhooks/${w.id}/test`);
                toast(r.ok ? `Test delivered: the address answered ${r.status}` : `Test failed: ${r.error}`, r.ok ? '' : 'error');
              } catch (ex) {
                toast(ex.message, 'error');
              }
              reload();
            },
          },
          'Send test'
        ),
        h('button', { class: 'btn btn-ghost btn-sm', onclick: () => hookModal(w) }, 'Edit'),
        h(
          'button',
          {
            class: 'btn btn-ghost btn-sm',
            onclick: async () => {
              if (!(await confirmModal('Delete this webhook?', `Events will no longer be sent to ${w.url}.`, 'Delete'))) return;
              await api('DELETE', `/webhooks/${w.id}`).catch((e) => toast(e.message, 'error'));
              reload();
            },
          },
          'Delete'
        )
      )
    );

  return [
    h('h2', {}, 'Integrations'),
    h('p', { class: 'muted' }, 'Connect the inbox to your CRM, an automation tool such as n8n or Zapier, or your own software.'),
    h(
      'div',
      { class: 'card' },
      h('div', { class: 'card-head' }, h('h3', {}, 'API keys'), h('button', { class: 'btn btn-primary btn-sm', onclick: newKey }, '+ New key')),
      h('p', { class: 'muted small', style: 'margin-top:0' }, 'Let other software read conversations, send messages and update contacts through the same API this app uses.'),
      copyRow('API address', d.api_url),
      d.api_keys.length ? d.api_keys.map(keyRow) : h('div', { class: 'muted', style: 'margin-top:10px' }, 'No API keys yet.')
    ),
    h(
      'div',
      { class: 'card' },
      h('div', { class: 'card-head' }, h('h3', {}, 'Webhooks'), h('button', { class: 'btn btn-primary btn-sm', onclick: () => hookModal() }, '+ New webhook')),
      h('p', { class: 'muted small', style: 'margin-top:0' }, 'Have an address of yours called when something happens here, such as a new message. A webhook that fails 20 times in a row is switched off.'),
      d.webhooks.length ? d.webhooks.map(hookRow) : h('div', { class: 'muted' }, 'No webhooks yet.')
    ),
  ];
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

async function tabContacts() {
  let defs = structuredClone(state.settings.contact_fields || []);
  const list = h('div', { class: 'field-defs' });
  const drawDefs = () =>
    list.replaceChildren(
      ...defs.map((f, i) =>
        h(
          'div',
          { class: 'field-def' },
          h('input', { class: 'input', value: f.label, maxlength: '40', placeholder: 'Field name, e.g. Order number', 'aria-label': 'Field name', oninput: (e) => (f.label = e.target.value) }),
          h(
            'button',
            {
              class: 'btn btn-ghost btn-sm',
              onclick: () => {
                defs.splice(i, 1);
                drawDefs();
              },
            },
            'Remove'
          )
        )
      ),
      ...(defs.length ? [] : [h('div', { class: 'muted small' }, 'No extra fields yet.')])
    );
  drawDefs();

  const result = h('div', {});
  const showResult = (r) => {
    const line = (text) => h('li', {}, text);
    result.replaceChildren(
      h(
        'div',
        { class: 'callout callout-info', style: 'margin:12px 0 0' },
        h('strong', {}, `${r.created} added, ${r.updated} updated${r.skipped_count ? `, ${r.skipped_count} skipped` : ''}`),
        h(
          'ul',
          { class: 'import-notes' },
          r.skipped.map((s) => line(`Line ${s.line}: ${s.reason}`)),
          r.skipped_count > r.skipped.length ? line(`…and ${r.skipped_count - r.skipped.length} more skipped lines`) : null,
          r.unknown_stages.length ? line(`Stages not in your pipeline were left out: ${r.unknown_stages.join(', ')}`) : null,
          r.ignored_columns.length ? line(`Columns that match no field were ignored: ${r.ignored_columns.join(', ')}`) : null
        )
      )
    );
  };
  const picker = h('input', {
    type: 'file',
    class: 'hidden',
    accept: '.csv,text/csv',
    onchange: async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      if (file.size > 1_800_000) return toast('This file is too large. Split it into files of up to about 5,000 contacts.', 'error');
      importBtn.disabled = true;
      importBtn.textContent = 'Importing…';
      try {
        showResult(await api('POST', '/contacts/import', { csv: await file.text() }));
      } catch (ex) {
        toast(ex.message, 'error');
      }
      importBtn.disabled = false;
      importBtn.textContent = 'Choose a CSV file';
    },
  });
  const importBtn = h('button', { class: 'btn btn-primary', onclick: () => picker.click() }, 'Choose a CSV file');
  const sample = () => {
    const labels = (state.settings.contact_fields || []).map((f) => f.label);
    const cell = (v) => (/[",]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const rows = [
      ['Phone', 'Name', 'Stage', 'Tags', ...labels],
      ['447700900123', 'Jane Example', state.settings.stages?.[0] || '', 'vip; newsletter', ...labels.map(() => '')],
    ];
    downloadBlob(new Blob([rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n'], { type: 'text/csv' }), 'contacts-sample.csv');
  };

  return [
    h('h2', {}, 'Contacts'),
    h('p', { class: 'muted' }, 'Extra details to keep for each contact, and moving your contact list in and out as a spreadsheet.'),
    h(
      'div',
      { class: 'card' },
      h('h3', {}, 'Contact fields'),
      h('p', { class: 'muted small' }, 'Shown in the panel next to every conversation and searchable from the inbox. Up to 20. Renaming a field keeps its values; removing one hides them.'),
      list,
      h(
        'div',
        { class: 'row-actions' },
        h(
          'button',
          {
            class: 'btn',
            onclick: () => {
              if (defs.length >= 20) return toast('A workspace can have up to 20 contact fields.', 'error');
              defs.push({ label: '' });
              drawDefs();
              list.querySelector('.field-def:last-child input')?.focus();
            },
          },
          '+ Add field'
        ),
        h(
          'button',
          {
            class: 'btn btn-primary',
            onclick: async () => {
              try {
                state.settings = await api('PUT', '/contact-fields', { fields: defs.filter((f) => f.label.trim()) });
                defs = structuredClone(state.settings.contact_fields);
                drawDefs();
                toast('Saved');
              } catch (e) {
                toast(e.message, 'error');
              }
            },
          },
          'Save fields'
        )
      )
    ),
    h(
      'div',
      { class: 'card' },
      h('h3', {}, 'Import contacts'),
      h(
        'p',
        { class: 'muted small' },
        'Upload a CSV file with a "Phone" column (the WhatsApp number with country code). Optional columns: Name, Stage, Tags, and one per contact field. Numbers you already have are updated, new ones are added without an open conversation. Nothing is sent to anyone.'
      ),
      h('div', { class: 'row-actions' }, importBtn, h('button', { class: 'btn btn-ghost', onclick: sample }, 'Download a sample file')),
      picker,
      result
    ),
    h(
      'div',
      { class: 'card' },
      h('h3', {}, 'Export contacts'),
      h('p', { class: 'muted small' }, 'Every contact with its stage, tags, assignee and fields, as a CSV file for Excel or Google Sheets.'),
      h(
        'button',
        {
          class: 'btn',
          onclick: async (e) => {
            const btn = e.currentTarget;
            btn.disabled = true;
            try {
              downloadBlob(await api('GET', '/contacts.csv'), `contacts-${new Date().toISOString().slice(0, 10)}.csv`);
            } catch (ex) {
              toast(ex.message, 'error');
            }
            btn.disabled = false;
          },
        },
        'Download contacts.csv'
      )
    ),
  ];
}

async function tabAutomation() {
  const s = await api('GET', '/settings');
  const company = h('input', { class: 'input', value: s.company_name });
  const assign = h(
    'select',
    { class: 'input', value: s.auto_assign },
    h('option', { value: 'off' }, 'Off: new chats stay unassigned'),
    h('option', { value: 'round_robin' }, 'Round robin between agents'),
    h('option', { value: 'least_busy' }, 'Agent with the fewest open chats')
  );
  const welcomeOn = h('input', { type: 'checkbox', checked: s.welcome_enabled });
  const welcome = h('textarea', { class: 'input', rows: '4', value: s.welcome_text });
  const ahOn = h('input', { type: 'checkbox', checked: s.after_hours_enabled });
  const ahText = h('textarea', { class: 'input', rows: '4', value: s.after_hours_text });
  const bh = s.business_hours;
  const tz = h('input', { class: 'input', value: bh.timezone, list: 'tz-list' });
  const tzList = h('datalist', { id: 'tz-list' }, (Intl.supportedValuesOf?.('timeZone') || []).map((z) => h('option', { value: z })));
  const start = h('input', { class: 'input', type: 'time', value: bh.start });
  const end = h('input', { class: 'input', type: 'time', value: bh.end });
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const dayBoxes = [1, 2, 3, 4, 5, 6, 0].map((d) => ({ d, el: h('input', { type: 'checkbox', checked: bh.days.includes(d) }) }));
  const stages = h('textarea', { class: 'input', rows: '2', value: s.stages.join(', ') });
  const slaMinutes = h('input', { class: 'input', type: 'number', min: '0', max: '10080', step: '1', value: s.sla_minutes });
  const slaBh = h('input', { type: 'checkbox', checked: s.sla_business_hours });
  const slaTo = h(
    'select',
    { class: 'input', value: s.sla_escalation === 'user' ? String(s.sla_escalate_to || '') : s.sla_escalation },
    h('option', { value: 'none' }, 'Only flag the conversation'),
    h('option', { value: 'queue' }, 'Flag it and return it to the unassigned queue'),
    activeUsers().map((u) => h('option', { value: u.id }, `Flag it and assign it to ${u.name}`))
  );
  const save = async () => {
    try {
      state.settings = await api('PUT', '/settings', {
        company_name: company.value,
        auto_assign: assign.value,
        welcome_enabled: welcomeOn.checked,
        welcome_text: welcome.value,
        after_hours_enabled: ahOn.checked,
        after_hours_text: ahText.value,
        business_hours: { timezone: tz.value.trim(), start: start.value, end: end.value, days: dayBoxes.filter((x) => x.el.checked).map((x) => x.d) },
        stages: stages.value.split(',').map((x) => x.trim()).filter(Boolean),
        sla_minutes: Number(slaMinutes.value) || 0,
        sla_business_hours: slaBh.checked,
        sla_escalate_to: /^\d+$/.test(slaTo.value) ? Number(slaTo.value) : null,
        sla_escalation: /^\d+$/.test(slaTo.value) ? 'user' : slaTo.value,
      });

      toast('Automation settings saved');
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  const ph = 'Placeholders: {{first_name}}, {{name}}, {{company}}, {{agent}}';
  return [
    h('h2', {}, 'Automation'),
    h('p', { class: 'muted' }, 'Instant answers and routing for every new incoming message. At most one automatic reply is sent per incoming message: keyword rule first, then the after-hours reply, then the welcome message for first-time contacts.'),
    h('div', { class: 'card' }, h('h3', {}, 'General'), field('Company name', company, 'Used in {{company}}.'), field('Auto-assign new conversations', assign, 'A team member who replies to an unassigned chat takes it automatically.'), field('Pipeline stages', stages, 'Comma-separated, in order. The first stage is used for new contacts.')),
    h('div', { class: 'card' }, h('h3', {}, 'Welcome message'), h('label', { class: 'check' }, welcomeOn, 'Send to contacts who message for the first time'), field('Message', welcome, ph)),
    h(
      'div',
      { class: 'card' },
      h('h3', {}, 'Working hours & after-hours reply'),
      h('label', { class: 'check' }, ahOn, 'Auto-reply outside working hours (at most once every 12 hours per contact)'),
      h('div', { class: 'field' }, h('span', {}, 'Working days'), h('div', { class: 'days' }, dayBoxes.map(({ d, el }) => h('label', {}, el, dayNames[d])))),
      h('div', { class: 'row' }, field('Opens', start), field('Closes', end), field('Timezone', tz)),
      tzList,
      field('After-hours message', ahText, ph + ', {{hours}}')
    ),
    h(
      'div',
      { class: 'card' },
      h('h3', {}, 'Response time target'),
      h('p', { class: 'muted small', style: 'margin-top:0' }, 'How long a contact may wait for a reply from a team member. Automatic replies do not count as an answer. Conversations over the target are marked ⏱ in the inbox and listed under "Overdue".'),
      h(
        'div',
        { class: 'row' },
        field('Reply within (minutes)', slaMinutes, '0 turns the target off.'),
        field('When the target is missed', slaTo)
      ),
      h('label', { class: 'check' }, slaBh, 'Only count time inside working hours')
    ),
    h('button', { class: 'btn btn-primary', onclick: save }, 'Save automation settings'),
  ];
}

async function tabRules() {
  const rules = await api('GET', '/rules');
  const keyword = rules.filter((r) => r.kind === 'keyword');
  const noReply = rules.filter((r) => r.kind === 'no_reply');
  const del = async (r) => {
    if (!(await confirmModal('Delete rule?', `Delete "${r.name}"? Pending follow-ups from this rule are cancelled.`, 'Delete'))) return;
    await api('DELETE', `/rules/${r.id}`).catch((e) => toast(e.message, 'error'));
    renderSettingsTab();
  };
  const toggle = async (r) => {
    await api('PUT', `/rules/${r.id}`, { ...r, active: !r.active }).catch((e) => toast(e.message, 'error'));
    renderSettingsTab();
  };
  const item = (r, sub) =>
    h(
      'div',
      { class: 'list-item' },
      h('div', { class: 'li-main' }, h('div', { class: 'li-title' }, r.name, h('span', { class: `pill ${r.active ? 'pill-sent' : 'pill-cancelled'}` }, r.active ? 'Active' : 'Paused')), h('div', { class: 'li-sub' }, sub)),
      h(
        'div',
        { class: 'li-actions' },
        h('button', { class: 'btn btn-ghost btn-sm', onclick: () => toggle(r) }, r.active ? 'Pause' : 'Activate'),
        h('button', { class: 'btn btn-ghost btn-sm', onclick: () => ruleModal(r.kind, r) }, 'Edit'),
        h('button', { class: 'btn btn-ghost btn-sm', onclick: () => del(r) }, 'Delete')
      )
    );
  return [
    h('h2', {}, 'Rules & follow-ups'),
    h('p', { class: 'muted' }, 'Answer common questions automatically and follow up with contacts who go quiet.'),
    h(
      'div',
      { class: 'card' },
      h('div', { class: 'card-head' }, h('h3', {}, 'Message rules'), h('button', { class: 'btn btn-primary btn-sm', onclick: () => ruleModal('keyword') }, '+ Add rule')),
      keyword.length
        ? keyword.map((r) =>
            item(
              r,
              [
                r.keywords ? `When a message ${r.match_type === 'exact' ? 'is exactly' : 'contains'}: ${r.keywords}` : 'When any message arrives',
                [
                  r.conditions?.when === 'first' && "it is the contact's first message",
                  r.conditions?.hours === 'inside' && 'during business hours',
                  r.conditions?.hours === 'outside' && 'outside business hours',
                  r.conditions?.stage && `the contact is in stage ${r.conditions.stage}`,
                  r.conditions?.tag && `the contact has tag ${r.conditions.tag}`,
                ]
                  .filter(Boolean)
                  .map((x) => `   and ${x}`)
                  .join('\n'),
                r.reply_text && `→ reply: “${r.reply_text}”`,
                r.set_stage && `→ move to stage ${r.set_stage}`,
                r.add_tag && `→ add tag ${r.add_tag}`,
                r.assign_to && `→ assign to ${r.assignee_name || 'a removed user'}`,
              ]
                .filter(Boolean)
                .join('\n')
            )
          )
        : h('div', { class: 'muted' }, 'No rules yet. Examples: when a message contains "price, pricing", reply with your price list; or assign every first message outside business hours to the person on call.')
    ),
    h(
      'div',
      { class: 'card' },
      h('div', { class: 'card-head' }, h('h3', {}, 'Automatic follow-ups when the contact does not reply'), h('button', { class: 'btn btn-primary btn-sm', onclick: () => ruleModal('no_reply') }, '+ Add follow-up')),
      h('p', { class: 'muted small', style: 'margin-top:0' }, 'Scheduled every time a team member messages a contact, cancelled as soon as the contact answers. After 24 hours of silence only templates can be delivered.'),
      noReply.length
        ? noReply.map((r) =>
            item(r, `After ${r.delay_hours} h without a reply → ${r.template_id ? `template ${r.template_name || '(deleted)'} ${r.template_params.length ? `(${r.template_params.join(', ')})` : ''}` : `text: “${r.reply_text}”`}`)
          )
        : h('div', { class: 'muted' }, 'No automatic follow-ups yet.')
    ),
  ];
}

function ruleModal(kind, rule) {
  const r = rule || { kind, active: true, match_type: 'contains', delay_hours: 48, template_params: [] };
  const name = h('input', { class: 'input', value: r.name || '' });
  const active = h('input', { type: 'checkbox', checked: r.active });
  const reply = h('textarea', { class: 'input', rows: '3', value: r.reply_text || '' });
  let body;
  let collect;
  if (kind === 'keyword') {
    const keywords = h('input', { class: 'input', value: r.keywords || '', placeholder: 'salary, pay, wage' });
    const match = h('select', { class: 'input', value: r.match_type }, h('option', { value: 'contains' }, 'Message contains any keyword'), h('option', { value: 'exact' }, 'Message is exactly a keyword'));
    const stage = h('select', { class: 'input', value: r.set_stage || '' }, h('option', { value: '' }, "Don't change"), (state.settings.stages || []).map((s) => h('option', { value: s }, s)));
    const tag = h('input', { class: 'input', value: r.add_tag || '', placeholder: 'e.g. asked-salary' });
    const cond = r.conditions || {};
    const when = h('select', { class: 'input', value: cond.when || '' }, h('option', { value: '' }, 'Every message'), h('option', { value: 'first' }, "Only a contact's first message"));
    const hours = h(
      'select',
      { class: 'input', value: cond.hours || '' },
      h('option', { value: '' }, 'Any time'),
      h('option', { value: 'inside' }, 'During business hours'),
      h('option', { value: 'outside' }, 'Outside business hours')
    );
    const condStage = h('select', { class: 'input', value: cond.stage || '' }, h('option', { value: '' }, 'Any stage'), (state.settings.stages || []).map((s) => h('option', { value: s }, s)));
    const condTag = h('input', { class: 'input', value: cond.tag || '', placeholder: 'Any' });
    const assign = h(
      'select',
      { class: 'input', value: r.assign_to || '' },
      h('option', { value: '' }, "Don't change"),
      activeUsers().map((u) => h('option', { value: u.id }, u.name)),
      r.assign_to && !activeUsers().some((u) => u.id === r.assign_to) ? h('option', { value: r.assign_to }, r.assignee_name || 'Inactive user') : null
    );
    body = h(
      'div',
      {},
      field('Rule name', name),
      h('h4', { class: 'form-section' }, 'When'),
      field('Keywords (optional)', keywords, 'Comma-separated, not case-sensitive. Whole words only. Leave empty to run on any message that meets the conditions below.'),
      field('Match', match),
      h('div', { class: 'row' }, field('Which messages', when), field('Time', hours)),
      h('div', { class: 'row' }, field('Contact is in stage', condStage), field('Contact has tag', condTag)),
      h('h4', { class: 'form-section' }, 'Then'),
      field('Auto-reply (optional)', reply, 'Placeholders: {{first_name}}, {{name}}, {{company}}, {{agent}}'),
      h('div', { class: 'row' }, field('Move to stage', stage), field('Add tag', tag)),
      field('Assign to', assign, 'Takes the place of auto-assignment, and moves the chat even if someone else has it.'),
      h('p', { class: 'muted small' }, 'Rules are checked from oldest to newest and only the first one that fits runs.'),
      h('label', { class: 'check' }, active, 'Active')
    );
    collect = () => ({
      kind,
      name: name.value,
      active: active.checked,
      keywords: keywords.value,
      match_type: match.value,
      reply_text: reply.value,
      set_stage: stage.value || null,
      add_tag: tag.value,
      assign_to: assign.value ? Number(assign.value) : null,
      conditions: { when: when.value, hours: hours.value, stage: condStage.value, tag: condTag.value.trim() },
    });
  } else {
    const delay = h('input', { class: 'input', type: 'number', min: '1', max: '720', step: '1', value: r.delay_hours });
    let useTpl = !!r.template_id || !rule;
    const tpl = templateForm(null, { placeholders: true, initial: r.template_id ? { template_id: r.template_id, params: r.template_params } : undefined });
    const tplBox = h('div', {}, tpl.el);
    const textBox = h('div', {}, field('Message', reply, 'Only delivered if the 24-hour window is still open at send time.'));
    const seg = h('div', { class: 'seg' });
    const refresh = () => {
      seg.replaceChildren(
        h('button', { type: 'button', class: useTpl ? 'active' : '', onclick: () => ((useTpl = true), refresh()) }, 'Template (recommended)'),
        h('button', { type: 'button', class: !useTpl ? 'active' : '', onclick: () => ((useTpl = false), refresh()) }, 'Text message')
      );
      tplBox.classList.toggle('hidden', !useTpl);
      textBox.classList.toggle('hidden', useTpl);
    };
    refresh();
    body = h('div', {}, field('Name', name), field('Hours without a reply', delay), seg, tplBox, textBox, h('label', { class: 'check' }, active, 'Active'));
    collect = () => {
      const t = useTpl ? tpl.value() : null;
      if (useTpl && !t) throw new Error('Add a template first');
      return { kind, name: name.value, active: active.checked, delay_hours: Number(delay.value), reply_text: useTpl ? null : reply.value, template_id: t?.template_id || null, template_params: t?.params || [] };
    };
  }
  modal({
    title: rule ? 'Edit rule' : kind === 'keyword' ? 'New message rule' : 'New automatic follow-up',
    wide: true,
    body,
    actions: [
      { label: 'Cancel' },
      {
        label: 'Save',
        primary: true,
        onClick: async () => {
          const data = collect();
          await api(rule ? 'PUT' : 'POST', rule ? `/rules/${rule.id}` : '/rules', data);
          renderSettingsTab();
        },
      },
    ],
  });
}

async function tabTemplates() {
  const list = await api('GET', '/templates');
  state.templates = list;
  const sync = async (btn) => {
    btn.disabled = true;
    try {
      const r = await api('POST', '/templates/sync');
      toast(`Imported ${r.imported} approved template(s)${r.skipped ? `, skipped ${r.skipped} not approved` : ''}`);
      renderSettingsTab();
    } catch (e) {
      toast(e.message, 'error');
      btn.disabled = false;
    }
  };
  const del = async (t) => {
    if (!(await confirmModal('Remove template?', `Remove "${t.name}" from the inbox? This does not delete it in Meta.`, 'Remove'))) return;
    await api('DELETE', `/templates/${t.id}`).catch((e) => toast(e.message, 'error'));
    renderSettingsTab();
  };
  return [
    h('h2', {}, 'Message templates'),
    h('p', { class: 'muted' }, 'WhatsApp only lets your business start a conversation, or write after 24 hours of silence, with a template Meta has approved. Create them in WhatsApp Manager, then add or sync them here with the exact same name and language.'),
    h(
      'div',
      { class: 'card' },
      h(
        'div',
        { class: 'card-head' },
        h('h3', {}, `${list.length} template${list.length === 1 ? '' : 's'}`),
        can('templates')
          ? h(
              'div',
              { class: 'row' },
              state.whatsapp.account?.waba_id ? h('button', { class: 'btn btn-sm', onclick: (e) => sync(e.currentTarget) }, '↻ Sync from Meta') : null,
              h('button', { class: 'btn btn-primary btn-sm', onclick: () => templateModal() }, '+ Add template')
            )
          : null
      ),
      list.length
        ? list.map((t) =>
            h(
              'div',
              { class: 'list-item' },
              h('div', { class: 'li-main' }, h('div', { class: 'li-title' }, h('code', {}, t.name), h('span', { class: 'pill' }, t.language), t.category ? h('span', { class: 'pill' }, t.category) : null), h('div', { class: 'li-sub' }, t.body)),
              can('templates')
                ? h('div', { class: 'li-actions' }, h('button', { class: 'btn btn-ghost btn-sm', onclick: () => templateModal(t) }, 'Edit'), h('button', { class: 'btn btn-ghost btn-sm', onclick: () => del(t) }, 'Remove'))
                : null
            )
          )
        : h('div', { class: 'muted' }, 'No templates yet.')
    ),
  ];
}

function templateModal(t) {
  const name = h('input', { class: 'input', value: t?.name || '', placeholder: 'application_followup' });
  const lang = h('input', { class: 'input', value: t?.language || 'en_US' });
  const cat = h('select', { class: 'input', value: t?.category || 'utility' }, ['utility', 'marketing', 'authentication'].map((c) => h('option', { value: c }, c)));
  const body = h('textarea', { class: 'input', rows: '5', value: t?.body || '', placeholder: 'Hi {{1}}, this is {{2}} from the team…' });
  modal({
    title: t ? 'Edit template' : 'Add template',
    wide: true,
    body: h('div', {}, field('Name (exactly as in Meta)', name), h('div', { class: 'row' }, field('Language code', lang), field('Category', cat)), field('Body text', body, 'Copy the approved body, including {{1}}, {{2}}… variables.')),
    actions: [
      { label: 'Cancel' },
      {
        label: 'Save',
        primary: true,
        onClick: async () => {
          state.templates = await api(t ? 'PUT' : 'POST', t ? `/templates/${t.id}` : '/templates', { name: name.value, language: lang.value, category: cat.value, body: body.value });
          renderSettingsTab();
        },
      },
    ],
  });
}

async function tabCanned() {
  const del = async (q) => {
    if (!(await confirmModal('Delete quick reply?', `Delete "${q.title}"?`, 'Delete'))) return;
    state.canned = await api('DELETE', `/canned/${q.id}`).catch((e) => (toast(e.message, 'error'), state.canned));
    renderSettingsTab();
  };
  return [
    h('h2', {}, 'Quick replies'),
    h('p', { class: 'muted' }, 'Saved answers the whole team can insert with one click. {{first_name}}, {{name}}, {{company}} and {{agent}} are filled in automatically.'),
    h(
      'div',
      { class: 'card' },
      h('div', { class: 'card-head' }, h('h3', {}, `${state.canned.length} quick replies`), can('canned') ? h('button', { class: 'btn btn-primary btn-sm', onclick: () => cannedModal() }, '+ Add') : null),
      state.canned.length
        ? state.canned.map((q) =>
            h(
              'div',
              { class: 'list-item' },
              h('div', { class: 'li-main' }, h('div', { class: 'li-title' }, q.title), h('div', { class: 'li-sub' }, q.body)),
              can('canned') ? h('div', { class: 'li-actions' }, h('button', { class: 'btn btn-ghost btn-sm', onclick: () => cannedModal(q) }, 'Edit'), h('button', { class: 'btn btn-ghost btn-sm', onclick: () => del(q) }, 'Delete')) : null
            )
          )
        : h('div', { class: 'muted' }, 'No quick replies yet.')
    ),
  ];
}

function cannedModal(q) {
  const title = h('input', { class: 'input', value: q?.title || '' });
  const body = h('textarea', { class: 'input', rows: '5', value: q?.body || '' });
  modal({
    title: q ? 'Edit quick reply' : 'New quick reply',
    body: h('div', {}, field('Title', title), field('Text', body)),
    actions: [
      { label: 'Cancel' },
      {
        label: 'Save',
        primary: true,
        onClick: async () => {
          state.canned = await api(q ? 'PUT' : 'POST', q ? `/canned/${q.id}` : '/canned', { title: title.value, body: body.value });
          renderSettingsTab();
        },
      },
    ],
  });
}

function copyRow(label, value) {
  return h(
    'div',
    { class: 'info-row', style: 'align-items:center' },
    h('span', {}, label),
    h(
      'span',
      { style: 'display:flex;gap:6px;align-items:center;min-width:0' },
      h('code', {}, value),
      h(
        'button',
        {
          class: 'btn btn-ghost btn-sm',
          onclick: () => navigator.clipboard.writeText(value).then(() => toast('Copied'), () => toast('Copy failed', 'error')),
        },
        'Copy'
      )
    )
  );
}

async function tabSetup() {
  const w = await api('GET', '/whatsapp');
  Object.assign(state.whatsapp, w);
  const a = w.account;
  const phoneId = h('input', { class: 'input', value: a?.phone_number_id || '', placeholder: 'e.g. 106540352242922', inputmode: 'numeric' });
  const wabaId = h('input', { class: 'input', value: a?.waba_id || '', placeholder: 'e.g. 102290129340398', inputmode: 'numeric' });
  const token = h('input', { class: 'input', type: 'password', autocomplete: 'off', placeholder: a ? 'Saved — leave empty to keep' : 'EAAG…' });
  const secret = h('input', { class: 'input', type: 'password', autocomplete: 'off', placeholder: a ? 'Saved — leave empty to keep' : '32 characters' });
  const save = async (btn) => {
    btn.disabled = true;
    try {
      const r = await api('PUT', '/whatsapp', { phone_number_id: phoneId.value, waba_id: wabaId.value, access_token: token.value, app_secret: secret.value });
      Object.assign(state.whatsapp, r);
      toast(`Connected ${r.account.display_phone || ''}`.trim());
      renderTopbar();
      renderSettingsTab();
    } catch (e) {
      toast(e.message, 'error');
      btn.disabled = false;
    }
  };
  const disconnectNumber = async () => {
    if (!(await confirmModal('Disconnect WhatsApp?', 'The inbox goes back to demo mode and stops sending and receiving until you connect again. Conversation history is kept.', 'Disconnect'))) return;
    try {
      Object.assign(state.whatsapp, await api('DELETE', '/whatsapp'));
      renderTopbar();
      renderSettingsTab();
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  return [
    h('h2', {}, 'WhatsApp connection'),
    h('p', { class: 'muted' }, 'Connect your company’s WhatsApp number through the official WhatsApp Business Cloud API. Your access token and app secret are stored encrypted.'),
    h(
      'div',
      { class: 'card' },
      h('h3', {}, 'Status'),
      a
        ? [
            h('div', { class: 'info-row' }, h('span', {}, 'Number'), h('span', { class: 'ok-text' }, `${a.display_phone || a.phone_number_id} · connected`)),
            a.verified_name ? h('div', { class: 'info-row' }, h('span', {}, 'Business name'), h('span', {}, a.verified_name)) : null,
            h('div', { class: 'info-row' }, h('span', {}, 'Connected since'), h('span', {}, fmtDateTime(a.connected_at))),
          ]
        : h('div', { class: 'info-row' }, h('span', {}, 'Number'), h('span', { class: 'warn-text' }, 'Not connected: demo mode'))
    ),
    h(
      'div',
      { class: 'card' },
      h('h3', {}, '1. Create your Meta app'),
      h(
        'ol',
        { class: 'steps' },
        h('li', {}, 'At developers.facebook.com create a Business app and add the WhatsApp product.'),
        h('li', {}, 'Add and verify your company number. It must not be active in the WhatsApp phone app.'),
        h('li', {}, 'In Business Settings create a System User with a permanent token that has whatsapp_business_messaging and whatsapp_business_management.')
      )
    ),
    h(
      'div',
      { class: 'card' },
      h('h3', {}, '2. Enter your credentials'),
      h('div', { class: 'row' }, field('Phone number ID', phoneId, 'WhatsApp → API Setup. Not the phone number itself.'), field('WhatsApp Business Account ID', wabaId, 'Needed to sync your templates.')),
      field('Permanent access token', token),
      field('App secret', secret, 'App settings → Basic. Used to verify that messages really come from Meta.'),
      h(
        'div',
        { class: 'row' },
        h('button', { class: 'btn btn-primary', onclick: (e) => save(e.currentTarget) }, a ? 'Update connection' : 'Test & connect'),
        a ? h('button', { class: 'btn btn-ghost', onclick: disconnectNumber }, 'Disconnect') : null
      )
    ),
    h(
      'div',
      { class: 'card' },
      h('h3', {}, '3. Point Meta’s webhook here'),
      h('p', { class: 'muted small', style: 'margin-top:0' }, 'In your Meta app under WhatsApp → Configuration → Edit, paste these two values, click Verify and save, then subscribe to the "messages" webhook field.'),
      copyRow('Callback URL', w.webhookUrl),
      copyRow('Verify token', w.verifyToken)
    ),
    h(
      'div',
      { class: 'card' },
      h('h3', {}, '4. Bring in your templates'),
      h('p', { class: 'muted small', style: 'margin:0' }, 'Create message templates in WhatsApp Manager. Once approved, go to Templates → Sync from Meta.')
    ),
  ];
}

async function tabBilling() {
  const b = await api('GET', '/billing');
  const statusText = {
    trial: `Free trial · ${b.trialDaysLeft} day${b.trialDaysLeft === 1 ? '' : 's'} left (until ${b.trialEndsAt ? fmtDateTime(b.trialEndsAt) : '—'})`,
    subscribed: `Subscribed${b.currentPeriodEnd ? ` · renews ${fmtDateTime(b.currentPeriodEnd)}` : ''}`,
    past_due: 'Payment failed. Update your card to avoid interruption.',
    subscription_required: 'Trial ended. Choose a plan to keep using the inbox.',
    suspended: 'Workspace suspended. Contact support.',
    billing_off: 'Billing is not enabled on this server.',
  }[b.reason];
  const go = async (path, btn) => {
    btn.disabled = true;
    try {
      const { url } = await api('POST', path);
      location.href = url;
    } catch (e) {
      toast(e.message, 'error');
      btn.disabled = false;
    }
  };
  const subscribed = b.reason === 'subscribed' || b.reason === 'past_due';
  return [
    h('h2', {}, 'Billing'),
    h('p', { class: 'muted' }, 'You pay per active team member. Payments are handled securely by Stripe.'),
    h(
      'div',
      { class: 'card' },
      h('h3', {}, 'Your plan'),
      h('div', { class: 'info-row' }, h('span', {}, 'Status'), h('span', { class: b.ok ? 'ok-text' : 'warn-text' }, statusText || b.reason)),
      h('div', { class: 'info-row' }, h('span', {}, 'Active seats'), h('span', {}, String(b.seats))),
      b.priceLabel ? h('div', { class: 'info-row' }, h('span', {}, 'Price'), h('span', {}, b.priceLabel)) : null,
      b.billingEnabled
        ? h(
            'div',
            { class: 'row', style: 'margin-top:12px' },
            !subscribed ? h('button', { class: 'btn btn-primary', onclick: (e) => go('/billing/checkout', e.currentTarget) }, 'Choose plan') : null,
            b.hasCustomer ? h('button', { class: 'btn', onclick: (e) => go('/billing/portal', e.currentTarget) }, 'Manage billing & invoices') : null
          )
        : null
    ),
    b.ok ? null : h('div', { class: 'callout' }, 'Incoming messages are still stored while the plan is inactive, so nothing is lost. Sending and automations resume as soon as the plan is active.'),
  ];
}

async function tabPlatform() {
  const list = await api('GET', '/platform/workspaces');
  const act = async (id, body) => {
    try {
      await api('PATCH', `/platform/workspaces/${id}`, body);
      toast('Updated');
      renderSettingsTab();
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  return [
    h('h2', {}, 'Platform'),
    h('p', { class: 'muted' }, 'All customer workspaces. Only platform operators see this page.'),
    h(
      'div',
      { class: 'card', style: 'max-width:none' },
      h(
        'table',
        { class: 'table' },
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            ['Workspace', 'Owner', 'Number', 'Users', 'Contacts', 'Msgs 30d', 'Plan', 'Created', ''].map((t) => h('th', {}, t))
          )
        ),
        h(
          'tbody',
          {},
          list.map((w) => {
            const trialLeft = w.trial_ends_at ? Math.ceil((w.trial_ends_at - Date.now()) / 86400000) : null;
            const plan = w.status === 'suspended' ? 'Suspended' : w.subscription_status || (trialLeft > 0 ? `Trial (${trialLeft}d)` : 'Trial ended');
            return h(
              'tr',
              {},
              h('td', {}, w.name),
              h('td', {}, w.owner_email || '—'),
              h('td', {}, w.phone || h('span', { class: 'muted' }, 'demo')),
              h('td', {}, w.users),
              h('td', {}, w.contacts),
              h('td', {}, w.messages_30d),
              h('td', {}, plan),
              h('td', {}, new Date(w.created_at).toLocaleDateString()),
              h(
                'td',
                { style: 'text-align:right;white-space:nowrap' },
                h('button', { class: 'btn btn-ghost btn-sm', onclick: () => act(w.id, { extend_trial_days: 14 }) }, '+14d trial'),
                w.id !== state.user.workspace_id
                  ? h(
                      'button',
                      { class: 'btn btn-ghost btn-sm', onclick: () => act(w.id, { status: w.status === 'suspended' ? 'active' : 'suspended' }) },
                      w.status === 'suspended' ? 'Reactivate' : 'Suspend'
                    )
                  : null
              )
            );
          })
        )
      )
    ),
  ];
}

// ---------- go ----------
window.addEventListener('focus', () => {
  if (state.current && state.detail?.contact.unread) markReadSoon(state.current);
});
setInterval(() => {
  // keep the ⏱ waiting times in the list and chat header fresh
  if (state.user && state.view === 'inbox' && state.settings.sla_minutes > 0) {
    renderList();
    if (!$('#chat-head')?.contains(document.activeElement)) renderChatHead(); // not while its assign menu is open
  }
  // keep "x hours left" in the reply-window info fresh
  if (state.detail) {
    const c = state.detail.contact;
    const open = !!c.last_inbound_at && Date.now() - c.last_inbound_at < 86400000;
    if (open !== c.window_open) {
      c.window_open = open;
      updateComposerState();
    }
    renderSide();
  }
}, 60000);

boot();
