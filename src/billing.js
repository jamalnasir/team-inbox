// Stripe subscriptions: one subscription per workspace, quantity = active seats.
// Without STRIPE_SECRET_KEY + STRIPE_PRICE_ID billing is off and every workspace has full access.
import Stripe from 'stripe';
import { get, all, run } from './db.js';
import { now, httpError } from './util.js';

let client;
const stripe = () => (client ||= new Stripe(process.env.STRIPE_SECRET_KEY));

export const billingEnabled = () => !!(process.env.STRIPE_SECRET_KEY && process.env.STRIPE_PRICE_ID);

const PAID = new Set(['active', 'trialing']);
const GRACE = new Set(['past_due']); // card failed: keep working while Stripe retries

/** Can this workspace use the product right now? */
export function accessState(w) {
  const trialDaysLeft = w.trial_ends_at ? Math.max(0, Math.ceil((w.trial_ends_at - now()) / 86400_000)) : 0;
  const base = { trialDaysLeft, subscriptionStatus: w.subscription_status || null, billingEnabled: billingEnabled() };
  if (w.status === 'suspended') return { ...base, ok: false, reason: 'suspended' };
  if (!billingEnabled()) return { ...base, ok: true, reason: 'billing_off' };
  if (PAID.has(w.subscription_status)) return { ...base, ok: true, reason: 'subscribed' };
  if (GRACE.has(w.subscription_status)) return { ...base, ok: true, reason: 'past_due' };
  if (w.trial_ends_at && w.trial_ends_at > now()) return { ...base, ok: true, reason: 'trial' };
  return { ...base, ok: false, reason: 'subscription_required' };
}

export async function workspaceAccess(ws) {
  const w = await get('SELECT * FROM workspaces WHERE id = ?', ws);
  if (!w) return { ok: false, reason: 'missing' };
  return accessState(w);
}

/** Express middleware: block the app (not billing) when the workspace has no access. */
export async function requireAccess(req, res, next) {
  try {
    const access = await workspaceAccess(req.ws);
    if (access.ok) return next();
    res.status(402).json({
      error:
        access.reason === 'suspended'
          ? 'This workspace is suspended. Contact support.'
          : 'Your trial has ended. An admin needs to choose a plan under Settings → Billing.',
      reason: access.reason,
    });
  } catch (e) {
    next(e);
  }
}

const seatCount = async (ws) => (await get('SELECT COUNT(*) AS n FROM users WHERE workspace_id = ? AND active', ws)).n;

async function ensureCustomer(w, user) {
  if (w.stripe_customer_id) return w.stripe_customer_id;
  const customer = await stripe().customers.create({
    name: w.name,
    email: user.email,
    metadata: { workspace_id: String(w.id) },
  });
  await run('UPDATE workspaces SET stripe_customer_id = ? WHERE id = ?', customer.id, w.id);
  return customer.id;
}

export async function createCheckout(ws, user, appUrl) {
  if (!billingEnabled()) throw httpError(400, 'Billing is not configured on this server');
  const w = await get('SELECT * FROM workspaces WHERE id = ?', ws);
  if (PAID.has(w.subscription_status) || GRACE.has(w.subscription_status)) {
    throw httpError(409, 'This workspace already has a subscription. Use "Manage billing" to change it.');
  }
  const customer = await ensureCustomer(w, user);
  const session = await stripe().checkout.sessions.create({
    mode: 'subscription',
    customer,
    client_reference_id: String(ws),
    line_items: [{ price: process.env.STRIPE_PRICE_ID, quantity: Math.max(1, await seatCount(ws)) }],
    subscription_data: { metadata: { workspace_id: String(ws) } },
    allow_promotion_codes: true,
    success_url: `${appUrl}/#settings/billing?checkout=success`,
    cancel_url: `${appUrl}/#settings/billing`,
  });
  return session.url;
}

export async function createPortal(ws, appUrl) {
  if (!billingEnabled()) throw httpError(400, 'Billing is not configured on this server');
  const w = await get('SELECT stripe_customer_id FROM workspaces WHERE id = ?', ws);
  if (!w.stripe_customer_id) throw httpError(400, 'No billing account yet. Choose a plan first.');
  const session = await stripe().billingPortal.sessions.create({ customer: w.stripe_customer_id, return_url: `${appUrl}/#settings/billing` });
  return session.url;
}

/** Keep the Stripe seat count equal to the number of active users. */
export async function syncSeats(ws) {
  if (!billingEnabled()) return;
  const w = await get('SELECT stripe_subscription_id, subscription_status FROM workspaces WHERE id = ?', ws);
  if (!w?.stripe_subscription_id || !(PAID.has(w.subscription_status) || GRACE.has(w.subscription_status))) return;
  try {
    const sub = await stripe().subscriptions.retrieve(w.stripe_subscription_id);
    const item = sub.items.data[0];
    const seats = Math.max(1, await seatCount(ws));
    if (item && item.quantity !== seats) {
      await stripe().subscriptions.update(sub.id, { items: [{ id: item.id, quantity: seats }], proration_behavior: 'create_prorations' });
    }
  } catch (e) {
    console.error(`[billing] seat sync for workspace ${ws} failed:`, e.message);
  }
}

async function applySubscription(sub) {
  const ws =
    Number(sub.metadata?.workspace_id) ||
    (await get('SELECT id FROM workspaces WHERE stripe_customer_id = ?', sub.customer))?.id;
  if (!ws) return console.warn(`[billing] subscription ${sub.id} has no matching workspace`);
  const periodEnd = sub.items?.data?.[0]?.current_period_end ?? sub.current_period_end ?? null;
  await run(
    `UPDATE workspaces SET stripe_subscription_id = ?, subscription_status = ?, current_period_end = ?,
       stripe_customer_id = COALESCE(stripe_customer_id, ?) WHERE id = ?`,
    sub.id,
    sub.status,
    periodEnd ? periodEnd * 1000 : null,
    typeof sub.customer === 'string' ? sub.customer : sub.customer?.id,
    ws
  );
}

/** Stripe webhook handler; needs the raw body. */
export async function handleStripeWebhook(rawBody, signature) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) throw httpError(400, 'STRIPE_WEBHOOK_SECRET is not set');
  let event;
  try {
    event = stripe().webhooks.constructEvent(rawBody, signature, secret);
  } catch (e) {
    throw httpError(400, `Invalid Stripe signature: ${e.message}`);
  }
  const fresh = await run('INSERT INTO stripe_events (id, created_at) VALUES (?, ?) ON CONFLICT DO NOTHING', event.id, now());
  if (!fresh.changes) return; // already handled

  const obj = event.data.object;
  switch (event.type) {
    case 'checkout.session.completed':
      if (obj.mode === 'subscription' && obj.client_reference_id) {
        await run(
          'UPDATE workspaces SET stripe_customer_id = COALESCE(stripe_customer_id, ?), stripe_subscription_id = ? WHERE id = ?',
          obj.customer,
          obj.subscription,
          Number(obj.client_reference_id)
        );
        // Status arrives with customer.subscription.created; fetch it now so access opens immediately.
        if (obj.subscription) await applySubscription(await stripe().subscriptions.retrieve(obj.subscription));
      }
      break;
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
    case 'customer.subscription.paused':
    case 'customer.subscription.resumed':
      await applySubscription(obj);
      break;
    default:
      break;
  }
}

/** Billing summary for the settings page. */
export async function billingSummary(ws) {
  const w = await get('SELECT * FROM workspaces WHERE id = ?', ws);
  return {
    ...accessState(w),
    trialEndsAt: w.trial_ends_at,
    currentPeriodEnd: w.current_period_end,
    hasCustomer: !!w.stripe_customer_id,
    seats: await seatCount(ws),
    priceLabel: process.env.STRIPE_PRICE_LABEL || null,
  };
}

export const listWorkspacesForPlatform = () =>
  all(`SELECT w.id, w.name, w.status, w.trial_ends_at, w.subscription_status, w.created_at,
         (SELECT COUNT(*) FROM users u WHERE u.workspace_id = w.id AND u.active) AS users,
         (SELECT COUNT(*) FROM contacts c WHERE c.workspace_id = w.id) AS contacts,
         (SELECT COUNT(*) FROM messages m WHERE m.workspace_id = w.id AND m.created_at >= ?) AS messages_30d,
         (SELECT COALESCE(display_phone, 'ID ' || phone_number_id) FROM wa_accounts a WHERE a.workspace_id = w.id) AS phone,
         (SELECT email FROM users u WHERE u.workspace_id = w.id AND u.role = 'owner' ORDER BY u.id LIMIT 1) AS owner_email
       FROM workspaces w ORDER BY w.created_at DESC`, now() - 30 * 86400_000);
