// Live updates. Each workspace has its own Socket.IO room; nothing crosses workspaces.
import { Server } from 'socket.io';
import { get } from './db.js';
import { forwardEvent } from './integrations.js';

let io;
// socket.id -> { ws, id, name, contactId, limited }
// limited = the user's role only sees their own and unassigned conversations.
const sockets = new Map();
const room = (ws) => `ws:${ws}`;

export function initRealtime(server, authenticate) {
  io = new Server(server);

  io.use(async (socket, next) => {
    try {
      const user = await authenticate(socket.handshake.auth?.token);
      if (!user) return next(new Error('unauthorized'));
      socket.data.user = user;
      next();
    } catch (e) {
      next(e);
    }
  });

  io.on('connection', (socket) => {
    const { id, name, workspace_id: ws, permissions = [] } = socket.data.user;
    socket.join(room(ws));
    sockets.set(socket.id, { ws, id, name, contactId: null, limited: !permissions.includes('inbox.all') });
    broadcastPresence(ws);

    socket.on('viewing', (contactId) => {
      const entry = sockets.get(socket.id);
      if (!entry) return;
      entry.contactId = Number(contactId) || null;
      broadcastPresence(ws);
    });

    socket.on('typing', (contactId) => {
      const cid = Number(contactId);
      if (cid) socket.to(room(ws)).emit('typing', { contactId: cid, user: { id, name } });
    });

    socket.on('disconnect', () => {
      sockets.delete(socket.id);
      broadcastPresence(ws);
    });
  });
}

function broadcastPresence(ws) {
  const online = new Map();
  const viewing = {};
  for (const e of sockets.values()) {
    if (e.ws !== ws) continue;
    online.set(e.id, { id: e.id, name: e.name });
    if (!e.contactId) continue;
    const list = (viewing[e.contactId] ||= []);
    if (!list.some((v) => v.id === e.id)) list.push({ id: e.id, name: e.name });
  }
  io?.to(room(ws)).emit('presence', { online: [...online.values()], viewing });
}

// Events about one conversation. Limited users only get them for conversations they can see.
const CONTACT_EVENTS = new Set(['contact:update', 'message:new', 'message:update', 'note:new', 'event:new', 'followup:update', 'sla:overdue', 'snooze:ended']);

/** Push an event to everyone signed in to one workspace (respecting what each role may see). */
export function emit(ws, event, data) {
  forwardEvent(ws, event, data); // outgoing webhooks
  if (!io) return;
  const limited = CONTACT_EVENTS.has(event) ? [...sockets].filter(([, e]) => e.ws === ws && e.limited) : [];
  if (!limited.length) return io.to(room(ws)).emit(event, data);
  io.to(room(ws)).except(limited.map(([sid]) => sid)).emit(event, data);
  (async () => {
    const contactId = event === 'contact:update' ? data?.id : data?.contact_id;
    if (!contactId) return;
    const assigned =
      event === 'contact:update' ? data.assigned_to : (await get('SELECT assigned_to FROM contacts WHERE id = ?', contactId))?.assigned_to;
    for (const [sid, e] of limited) {
      const s = io.sockets.sockets.get(sid);
      if (!s) continue;
      if (assigned == null || assigned === e.id) s.emit(event, data);
      // Reassigned to someone else: take it off this user's screen.
      else if (event === 'contact:update') s.emit('contact:delete', { id: contactId });
    }
  })().catch((err) => console.error('[realtime] emit failed:', err.message));
}

/** Disconnect a user's sockets (deactivated, or workspace suspended when userId is null). */
export function disconnect({ ws, userId }) {
  if (!io) return;
  for (const [sid, e] of sockets) {
    if (e.ws === ws && (userId == null || e.id === userId)) io.sockets.sockets.get(sid)?.disconnect(true);
  }
}
