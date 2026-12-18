# Team Inbox

**A shared WhatsApp inbox for any team: one company number, many team members.**

Team Inbox is a multi-tenant SaaS built on Meta's official **WhatsApp Business Cloud API**. Each customer gets its own workspace where the whole team answers WhatsApp messages from one company number. Every chat is assigned to someone, replies arrive in real time, automations handle the routine messages, and access is controlled with six roles. It works for any industry: sales, customer support, recruitment, real estate, clinics, schools, restaurants and more. Each workspace starts with a starter pack for its field.

![Inbox with an open conversation, contact details and a scheduled follow-up](docs/screenshots/inbox.png)

---

## Contents

- [Features](#features)
- [Screenshots](#screenshots)
- [Roles and permissions](#roles-and-permissions)
- [Industry starter packs](#industry-starter-packs)
- [Tech stack](#tech-stack)
- [Quick start](#quick-start)
- [Demo accounts](#demo-accounts)
- [Configuration](#configuration)
- [Connecting WhatsApp](#connecting-whatsapp)
- [Billing with Stripe](#billing-with-stripe)
- [How the SaaS works](#how-the-saas-works)
- [Architecture](#architecture)
- [Data model](#data-model)
- [REST API](#rest-api)
- [API keys and webhooks](#api-keys-and-webhooks)
- [Security](#security)
- [Deployment](#deployment)
- [Scaling](#scaling)
- [Before selling it](#before-selling-it)
- [Project layout](#project-layout)
- [License](#license)

---

## Features

### Shared inbox
- **One number, many people.** Every message to the company's WhatsApp number shows up for the whole team. Customers only ever see the company number.
- **Real-time.** New messages, delivery and read receipts, assignments and notes appear instantly for everyone (Socket.IO).
- **No double replies.** Live "also viewing" and "typing…" indicators show who is working on a chat.
- **Views:** Open, Mine, Unassigned, Closed and All, each with counts and unread badges. Overdue and Snoozed appear when they have something in them.
- **Bulk actions.** Select several conversations and assign, tag, close or reopen them together.
- **Snooze.** Hide a conversation until later today, tomorrow, next Monday or a time you pick. It comes back by itself then, or sooner if the contact writes.
- **No limits on history.** The conversation list and long chats load more as you scroll.
- **Keyboard and screen-reader support.** Every control has a name and a visible focus ring, dialogs keep and return focus, new messages are announced, and motion is reduced when the device asks for it.
- **Light and dark theme.** Follows the device setting; each person can switch it under Account.
- **Search** across names, phone numbers, message text and internal notes, plus filters by pipeline stage and tag.
- **Media both ways.** Images, documents, voice notes and video from contacts are shown in the chat. The team can send images, videos, audio files and documents with the **Attach** button, by pasting, or by dropping a file on the conversation.

- **Quoted replies and reactions.** Reply to a specific message so the customer sees what you are answering, and react with an emoji. Replies and reactions from contacts show on the message they belong to.

### Assignment
- **Auto-assignment** of new conversations: round-robin, or to the agent with the fewest open chats. You can also turn it off.
- **"Take it"** button. Whoever replies first to an unassigned chat takes it automatically.
- Reassign at any time. When someone is deactivated, their open chats go back to the queue.

### Conversation tools
- **Internal notes** that only the team can see.
- **Contact fields.** Keep extra details per contact, such as email, company or order number. Each workspace defines its own fields; they show next to the conversation and are searchable.
- **Import and export contacts** as CSV. Imported contacts are matched by phone number, and nothing is sent to them.
- **Pipeline stages and tags** per contact, with a full activity log of every change.
- **Quick replies** with placeholders: `{{first_name}}`, `{{name}}`, `{{company}}` and `{{agent}}`.
- **WhatsApp templates** for starting conversations and replying after the 24-hour window closes. Templates can be synced from Meta.
- **Scheduled follow-ups** that cancel themselves when the contact replies first.
- **24-hour window awareness.** The composer shows when free-form replies are allowed and switches to templates when they aren't.
- **Export** any conversation as a text transcript.

### Automation
- **Welcome message** for first-time contacts.
- **After-hours auto-reply** based on business hours and time zone, at most once every 12 hours per contact.
- **Message rules:** when a message contains certain words, or meets conditions you choose, send a reply, move the contact to a stage, add a tag and assign the conversation to someone.
  - Conditions: only a contact's first message, during or outside business hours, the contact's stage, a tag on the contact. Keywords are optional.
  - Only the first rule that fits runs, checked from oldest to newest. A rule that assigns takes the place of auto-assignment.
  - A rule without keywords can only auto-reply to a first message, so it can never answer every message a contact sends.
- **Response time target:** set how many minutes a contact may wait for a reply from a person. Conversations over the target are marked ⏱ in the inbox, listed under an **Overdue** view and counted on the dashboard. Optionally they return to the unassigned queue or go to a named team member. Time outside working hours can be left out of the count.
- **"No reply" follow-ups:** automatic nudges after N hours of silence, cancelled as soon as the contact answers.

### Broadcasts
- **One template to many contacts.** Pick an approved template and an audience (everyone, a pipeline stage, a tag, or both) and see how many contacts it reaches before sending.
- **Personalised.** Template variables can use `{{first_name}}`, `{{name}}`, `{{agent}}` and `{{company}}`.
- **Results per broadcast:** sent, delivered, read, replied and failed, with the reasons for failures.
- **Opt-out.** Contacts tagged `opt-out` never receive a broadcast. A keyword rule can add that tag when someone writes STOP.
- **Safe to run.** Messages go out in the background at about 10 a second, a running broadcast can be stopped, and nobody is sent the same broadcast twice.

### Integrations
- **API keys.** Other software can use the same REST API as the web app: read conversations, send messages, update contacts. A key acts as the person who created it and is shown once.
- **Webhooks.** Call an address of yours when a contact writes, a message is sent or changes, or a conversation changes. Every request is signed.

### Team and SaaS
- **Email invites and password reset.** New team members get a link to choose their own password, and anyone can reset a forgotten password from the sign-in page. Without a mail server, admins get the invite link to pass on themselves.
- **Six roles** with fine-grained permissions (see [Roles and permissions](#roles-and-permissions)).
- **Dashboard:**
  - Right now: open chats, chats waiting for a reply, chats over the response target, unassigned chats and pending follow-ups.
  - Over 7, 30 or 90 days: messages received and sent, new contacts, typical response time, conversations closed and failed deliveries, each compared with the period before.
  - A chart of messages per day (received, sent by the team, automated), with a table view and CSV download.
  - Per team member: messages sent, replies to waiting contacts, typical response time and conversations closed.
  - Contacts by stage.
- **Self-serve sign-up** with an industry starter pack and a free trial.
- **Get-started checklist** for new workspaces: try a test message, set working hours, invite the team, connect a number. Each step ticks itself off, and admins can hide the list.
- **Demo mode:** a "Simulate message" button lets new workspaces try everything before connecting a number.
- **Stripe billing** per active seat, with trial, customer portal and automatic seat sync.
- **Platform operator panel** to see all workspaces, extend trials and suspend accounts.

---

## Screenshots

All screenshots come from the built-in **Demo Company** workspace in demo mode, with sample data.

### Sign in and sign up

| One-click demo sign-ins | Sign-up with industry starter pack |
| --- | --- |
| ![Sign-in page with demo account buttons for each role](docs/screenshots/sign-in.png) | ![Sign-up form with company, industry, name, email and password](docs/screenshots/sign-up.png) |

### Inbox

**Working a conversation:** keyword rule automation, a reply from an agent, an internal note and a scheduled follow-up.

![Inbox showing Sofia Martinez's conversation with automation, agent reply and internal note](docs/screenshots/inbox.png)

**Team collaboration:** a manager's conversation with stage, tags and an internal note for the team.

![Conversation with James Okafor showing a manager reply and an internal note](docs/screenshots/conversation-notes.png)

**Demo mode:** simulate an incoming WhatsApp message before connecting a real number. It runs the same code path as a real webhook.

![Simulate an incoming message dialog](docs/screenshots/simulator.png)

### Roles in action

| Limited agent: only own and unassigned chats | Viewer: read-only |
| --- | --- |
| ![Limited agent inbox showing only two conversations](docs/screenshots/limited-agent.png) | ![Viewer looking at a conversation with a read-only notice instead of the composer](docs/screenshots/viewer-read-only.png) |

### Dashboard

![Dashboard with open, waiting, unassigned, first response, volume, team workload and stage counts](docs/screenshots/dashboard.png)

### Team and roles

![Team page with role descriptions, team members with role pickers and the add-member form](docs/screenshots/team-roles.png)

### Automation

| Welcome, after-hours, assignment and stages | Keyword rules and automatic follow-ups |
| --- | --- |
| ![Automation settings](docs/screenshots/automation.png) | ![Rules and follow-ups](docs/screenshots/rules-followups.png) |

| Templates | Quick replies |
| --- | --- |
| ![Templates list](docs/screenshots/templates.png) | ![Quick replies list](docs/screenshots/quick-replies.png) |

### WhatsApp connection and billing

| Connect your own Meta app | Billing |
| --- | --- |
| ![WhatsApp connection steps with credentials form and webhook values](docs/screenshots/whatsapp-connection.png) | ![Billing page](docs/screenshots/billing.png) |

### Mobile

On phones, or whenever the full top bar doesn't fit, it switches to a compact form. The demo and trial badges fold into one status menu, and Account and Sign out move into an avatar menu.

| Conversation | Compact top bar with the Demo menu open |
| --- | --- |
| <img src="docs/screenshots/mobile-chat.png" alt="Conversation on a phone-sized screen" width="300"> | <img src="docs/screenshots/mobile-menu.png" alt="Compact top bar with the Demo menu open on a phone" width="300"> |

---

## Roles and permissions

| Role | What they can do |
| --- | --- |
| **Owner** | Everything, including billing. One per workspace; can't be demoted or deactivated. |
| **Admin** | Everything: team, settings, WhatsApp connection, billing, automations, templates, dashboard and inbox. |
| **Manager** | Every chat, assigning to anyone, dashboard, broadcasts, contact fields with import and export, quick replies, automations and templates. No team, settings or billing. |
| **Agent** | Works every chat (reply, notes, follow-ups, stages, tags, assigning, export) and manages quick replies. |
| **Limited agent** | Only chats assigned to them plus the unassigned queue. Can take or release a chat, but not hand it to someone else. No export or dashboard. |
| **Viewer** | Read-only view of every chat and the dashboard. Can't reply or change anything, and doesn't send read receipts. |

**Permission matrix**

| Permission | Owner | Admin | Manager | Agent | Limited agent | Viewer |
| --- | :-: | :-: | :-: | :-: | :-: | :-: |
| See every conversation | ✓ | ✓ | ✓ | ✓ | own + unassigned | ✓ |
| Reply, notes, follow-ups, stages, tags | ✓ | ✓ | ✓ | ✓ | ✓ | |
| Assign chats to anyone | ✓ | ✓ | ✓ | ✓ | self only | |
| Export a conversation | ✓ | ✓ | ✓ | ✓ | | ✓ |
| Delete a conversation | ✓ | ✓ | | | | |
| Contact fields, import and export of contacts | ✓ | ✓ | ✓ | | | |
| Broadcasts | ✓ | ✓ | ✓ | | | |
| API keys and webhooks | ✓ | ✓ | | | | |
| Manage quick replies | ✓ | ✓ | ✓ | ✓ | | |
| Dashboard | ✓ | ✓ | ✓ | | | ✓ |
| Automations and rules | ✓ | ✓ | ✓ | | | |
| Templates | ✓ | ✓ | ✓ | | | |
| Workspace settings and WhatsApp connection | ✓ | ✓ | | | | |
| Team management | ✓ | ✓ | | | | |
| Billing | ✓ | ✓ | | | | |

**How it's enforced**
- **One table:** all permissions are defined once, in `ROLES` in [`src/auth.js`](src/auth.js). To change a role, edit that table.
- **API:** every route checks the permission it needs. Conversations a Limited agent can't see return "not found".
- **Live updates:** Socket.IO events are filtered per user, so a Limited agent never receives other people's chats. A chat reassigned away from them disappears from their screen.
- **Web app:** buttons a role can't use are hidden or disabled. When a user's role changes, their session reloads with the new permissions.
- **Auto-assignment:** new chats are only given to Agents and Limited agents.

---

## Industry starter packs

At sign-up each workspace picks an industry. The pack seeds the workspace with:
- pipeline stages
- welcome and after-hours messages
- five quick replies
- a keyword rule
- a sample template

Everything is editable afterwards.

| Industry | Pipeline stages |
| --- | --- |
| General business | New → In progress → Waiting on customer → Won / Lost |
| Sales | New lead → Qualified → Proposal sent → Negotiation → Won / Lost |
| Customer support | New → Open → Waiting on customer → Escalated → Resolved |
| Recruitment | New → Screening → Interview → Offer → Hired / Rejected |
| Real estate | New enquiry → Viewing booked → Offer made → Under contract → Closed / Lost |
| Healthcare / clinic | New → Appointment requested → Booked → Completed → Follow-up / Cancelled |
| Education / training | New enquiry → Info sent → Application → Enrolled / Not enrolled |
| Hospitality / restaurant | New → Booking requested → Confirmed → Completed / Cancelled |

Packs live in [`src/industries.js`](src/industries.js). To add an industry, add one entry there; it appears in the sign-up form automatically.

---

## Tech stack

| Layer | Technology |
| --- | --- |
| Runtime | **Node.js 22+** (ES modules) |
| Web server | **Express 4** |
| Real-time | **Socket.IO 4**, one room per workspace, events filtered per role |
| Database | **PostgreSQL 17** via `pg`; hand-written SQL (no ORM), numbered migrations in `src/db.js` |
| Authentication | JWT (`jsonwebtoken`, 7-day tokens), `bcryptjs` password hashing |
| Encryption | Node `crypto`, AES-256-GCM for stored WhatsApp tokens and app secrets |
| Email | SMTP through `nodemailer`: team invites and password reset |
| Billing | **Stripe**: Checkout, customer portal and webhooks; per-seat subscription |
| Messaging | **WhatsApp Business Cloud API** (Meta Graph API), called over HTTPS with no SDK |
| Frontend | Plain HTML, CSS and JavaScript with no framework and no build step |
| Packaging | Docker (`node:22-alpine`) and Docker Compose (app + Postgres) |

There are only 7 runtime dependencies: `express`, `socket.io`, `pg`, `jsonwebtoken`, `bcryptjs`, `stripe` and `nodemailer`.

---

## Quick start

### Option A: everything in Docker

Requires Docker Desktop.

```powershell
copy .env.example .env
```

Fill in `JWT_SECRET` and `ENCRYPTION_KEY` in `.env`. The app runs with `NODE_ENV=production` inside Docker, which requires them. Generate them with:

```powershell
openssl rand -base64 48
```

```powershell
openssl rand -base64 32
```

Then start the app and the database:

```powershell
docker compose up -d --build
```

Open http://localhost:3000. To keep the demo sign-in buttons in Docker, add `DEMO_LOGINS=true` to `.env`.

### Option B: Node locally, Postgres in Docker

Requires Node.js 22+ and Docker.

```powershell
copy .env.example .env
```

```powershell
npm install
```

```powershell
npm run db:up
```

```powershell
npm start
```

Open http://localhost:3000. Outside production, `JWT_SECRET` and `ENCRYPTION_KEY` can stay empty: development keys are generated and stored in the database. Use `npm run dev` to restart automatically on file changes.

### First steps

1. Click a **demo account** button on the sign-in page, or create your own workspace at http://localhost:3000/#signup.
2. Click **Simulate message** to receive a fake WhatsApp message and watch auto-assignment and auto-replies run.
3. When you're ready, connect a real number in **Settings → WhatsApp connection**.

Migrations run automatically on every start.

---

## Demo accounts

When demo sign-ins are on, the server creates a **Demo Company** workspace with one user per role. The sign-in page shows a one-click button for each.

| Role | Email | Password |
| --- | --- | --- |
| Owner | `owner@demo.test` | `demo1234` |
| Admin | `admin@demo.test` | `demo1234` |
| Manager | `manager@demo.test` | `demo1234` |
| Agent | `agent@demo.test` | `demo1234` |
| Limited agent | `limited@demo.test` | `demo1234` |
| Viewer | `viewer@demo.test` | `demo1234` |

Demo sign-ins are **on by default** and **off when `NODE_ENV=production`**. Set `DEMO_LOGINS=true` to force them on (for example on a public demo server) or `DEMO_LOGINS=false` to hide them. Never enable them on a server that holds real customer data.

---

## Configuration

All settings come from environment variables, usually through `.env`. See [`.env.example`](.env.example).

| Variable | Required | Description |
| --- | --- | --- |
| `PORT` | | HTTP port. Default `3000`. |
| `APP_NAME` | | Product name shown in the app and browser tab. Default `Team Inbox`. |
| `APP_URL` | production | Public HTTPS address. Used for the webhook URLs shown to customers and for Stripe redirects. |
| `DATABASE_URL` | ✓ | Postgres connection string, e.g. `postgres://inbox:inbox@localhost:5432/inbox`. |
| `PG_SSL` | | `true` for managed Postgres that requires SSL (Neon, Supabase, RDS). |
| `PG_POOL_MAX` | | Database connection pool size. Default `10`. |
| `JWT_SECRET` | production | Signs sign-in tokens. `openssl rand -base64 48`. |
| `ENCRYPTION_KEY` | production | 32 bytes, base64. Encrypts customers' WhatsApp credentials. `openssl rand -base64 32`. **Back it up**: without it, stored tokens can't be decrypted. |
| `TRUST_PROXY` | | Set when behind a reverse proxy, e.g. `1` or `true`. |
| `SUPERADMIN_EMAIL` | | Platform operator account, created on first start. |
| `SUPERADMIN_PASSWORD` | | Its password. If empty, a random one is printed in the log once. |
| `DEMO_LOGINS` | | `true` / `false`. See [Demo accounts](#demo-accounts). |
| `SIGNUP_ENABLED` | | `false` closes self-serve sign-up. Default `true`. |
| `TRIAL_DAYS` | | Free trial length for new workspaces. Default `14`. |
| `SMTP_URL` | email | Mail server for invites and password reset, e.g. `smtps://user:password@smtp.example.com:465`. While empty, no email is sent: in development the message is printed in the server log, and in production "Forgot your password?" is hidden and admins get invite links to share by hand. |
| `MAIL_FROM` | email | Sender, e.g. `Team Inbox <no-reply@example.com>`. Use an address your mail provider lets you send from. |
| `STRIPE_SECRET_KEY` | billing | Stripe secret key. Billing is off while empty, and every workspace has full access. |
| `STRIPE_PRICE_ID` | billing | Recurring per-seat price, e.g. `price_123`. |
| `STRIPE_WEBHOOK_SECRET` | billing | Signing secret of `https://<APP_URL>/stripe/webhook`. |
| `STRIPE_PRICE_LABEL` | | Shown on the billing page, e.g. `€29 per user / month`. |
| `WA_API_VERSION` | | Graph API version. Default `v23.0`. |
| `META_WHATSAPP_APP_ID` | later | Your own Meta app, for Embedded Signup. |
| `META_WHATSAPP_APP_SECRET` | later | Verifies webhooks sent to the shared `/webhook` endpoint. |
| `META_WHATSAPP_CONFIG_ID` | later | Facebook Login for Business configuration, for Embedded Signup. |
| `META_WHATSAPP_VERIFY_TOKEN` | later | Verify token for the shared `/webhook` endpoint. |

---

## Connecting WhatsApp

Each workspace connects **its own** WhatsApp Business number. Admins follow the steps in **Settings → WhatsApp connection**:

1. **Create a Meta app.** At developers.facebook.com, create a Business app and add the WhatsApp product.
2. **Add the number.** Add and verify the company number. It must not be active in the WhatsApp phone app at the same time.
3. **Create a permanent token.** In Business Settings, create a System User with a permanent token that has `whatsapp_business_messaging` and `whatsapp_business_management`.
4. **Enter the credentials** in the app: Phone number ID, WhatsApp Business Account ID, permanent token and app secret. The app checks them with Meta before saving and stores the token and secret encrypted.
5. **Point Meta's webhook** at the workspace-specific **Callback URL** and **Verify token** shown on the page. Then subscribe to the `messages` webhook field.
6. **Bring in templates.** Create message templates in WhatsApp Manager. Once Meta approves them, use **Templates → Sync from Meta**.

Every incoming webhook is checked against that workspace's app secret (`X-Hub-Signature-256`). Customers pay Meta directly for their own conversations and template messages.

**WhatsApp rules the app follows**
- **24-hour window:** free-form replies are only allowed within 24 hours of the contact's last message. After that, only approved templates can be sent, and the composer switches to templates automatically.
- **Starting a conversation:** the business must open it with an approved template.
- **Replies and reactions:** only inside the 24-hour window, and only on messages WhatsApp has received. Each side has one reaction per message.
- **Files:** only inside the 24-hour window, and only the types and sizes WhatsApp accepts: JPEG or PNG images up to 5 MB, MP4 or 3GPP video and audio up to 16 MB, and PDF, Word, Excel, PowerPoint or text documents (capped at 16 MB here). Audio has no caption.

---

## Billing with Stripe

Billing is optional. With no Stripe keys, every workspace has full access.

1. **Create a price.** In the Stripe dashboard, create a product with a **recurring per-unit price** (per user per month). Put its ID in `STRIPE_PRICE_ID` and a label in `STRIPE_PRICE_LABEL`.
2. **Add your key.** Put your secret key in `STRIPE_SECRET_KEY`. Use test mode first.
3. **Add a webhook.** Create an endpoint at `https://<APP_URL>/stripe/webhook` with these events:
   - `checkout.session.completed`
   - `customer.subscription.created`
   - `customer.subscription.updated`
   - `customer.subscription.deleted`
   - `customer.subscription.paused`
   - `customer.subscription.resumed`

   Put its signing secret in `STRIPE_WEBHOOK_SECRET`.
4. **Enable the customer portal** under Billing → Customer portal in Stripe settings.

To test locally, forward events with the Stripe CLI:

```powershell
stripe listen --forward-to localhost:3000/stripe/webhook
```

**How access works**
- **Seats:** the subscription quantity equals the number of active team members and updates automatically when the team changes.
- **Locked workspace:** when a trial ends without a plan, or a subscription is canceled or suspended, the app locks and only **Billing** stays reachable. Incoming WhatsApp messages are **still stored**, so nothing is lost.
- **Failed payment:** if a card fails (`past_due`), access continues while Stripe retries.

---

## How the SaaS works

- **Workspaces.** Every customer is a workspace. Every table carries `workspace_id` and every query filters on it, so data never crosses between customers.
- **Sign-up** at `/#signup` creates a workspace and its owner, seeds the chosen industry pack, and starts the free trial (`TRIAL_DAYS`, no card).
- **Demo mode** is active until a number is connected. Simulated messages run through the same code as real webhooks, including auto-assignment, rules, auto-replies and follow-up cancelling.
- **Connecting WhatsApp, bring your own (today):** each customer uses their own Meta app and gets a workspace-specific webhook URL, as described in [Connecting WhatsApp](#connecting-whatsapp).
- **Embedded Signup (later):** the data model and a second webhook (`/webhook`, routed by phone number ID and verified with `META_WHATSAPP_APP_SECRET`) are ready for when you become a Meta **Tech Provider**. Customers will then connect with a "Log in with Facebook" button. The Facebook login flow itself is not built yet.
- **Platform operator:** the `SUPERADMIN_EMAIL` account gets **Settings → Platform (operator)**. It lists every workspace with owner, number, users, contacts, 30-day message volume and plan, with "extend trial" and "suspend" actions.

---

## Architecture

```
            WhatsApp users
                  │
                  ▼
   Meta WhatsApp Business Cloud API ◄───────────────────┐
                  │ webhooks                            │ send messages,
                  ▼                                     │ templates, media
┌──────────────────────────────────────────────────────┴──────────┐
│ Node.js (Express)                                                │
│                                                                  │
│  /webhook/:key ──► webhook.js ──► messaging.js ──► automation.js │
│  (per workspace)    verify         store, receipts   assign,     │
│                     signature      activity log      rules,      │
│                                                      follow-ups  │
│  /api/* ──────────► api.js (role checks from auth.js ROLES)      │
│  /stripe/webhook ─► billing.js                                   │
│  Socket.IO ───────► realtime.js (room per workspace,             │
│                     events filtered per role)                    │
└──────────────┬───────────────────────────────────┬───────────────┘
               │                                   │
               ▼                                   ▼
          PostgreSQL                         Stripe API
               ▲
               │ REST + live events
     Browser (public/: plain JS app)
```

- **Incoming message:**
  1. Meta calls `/webhook/:key`.
  2. The signature is checked with the workspace's app secret.
  3. The message is stored and the conversation is created or reopened.
  4. Pending follow-ups are cancelled, and auto-assignment and automations run.
  5. Live events go to everyone in the workspace who is allowed to see the chat.
- **Outgoing message:**
  1. The browser calls the API.
  2. The role and the 24-hour window are checked.
  3. The message is sent through the Cloud API with the workspace's decrypted token, then stored.
  4. Delivery and read receipts update it later through the webhook.
- **Broadcasts:** a second background loop sends queued broadcast messages in batches of 20, with the same locking.
- **Response target:** a third loop checks every 30 seconds for conversations that have waited past the target, flags each one once and applies the escalation.
- **Scheduler:** a background loop sends due follow-ups. It uses `FOR UPDATE SKIP LOCKED`, so several app instances can run safely.

---

## Data model

| Table | Holds |
| --- | --- |
| `workspaces` | Customers: name, status, webhook key and verify token, trial end, Stripe customer and subscription. |
| `users` | Team members: workspace, name, email, password hash, role, active, platform operator flag. |
| `auth_tokens` | Password reset and invite links: a hash of the token, its kind and expiry. |
| `wa_accounts` | One connected WhatsApp number per workspace, with the access token and app secret **encrypted**. |
| `contacts` | Conversations: WhatsApp ID, name, stage, tags, custom field values, waiting-since and response-target times, assignee, status, unread count, last message times. |
| `messages` | Every message in and out: type, body, media, WhatsApp message ID, delivery status, sender (contact, user or automation). |
| `media_files` | A copy of every file the team sends, so it stays viewable after Meta's 30-day media retention and in demo mode. |
| `notes` | Internal notes per conversation. |
| `events` | Activity log: assignments, stage and tag changes, automations, follow-ups. |
| `templates` | WhatsApp message templates (synced from Meta or added by hand). |
| `rules` | Message rules (keywords, conditions, actions) and "no reply" follow-up rules. |
| `broadcasts` | Broadcasts: name, template, variables, audience filter, status. |
| `broadcast_recipients` | One row per contact in a broadcast: status, the message sent, error. |
| `api_keys` | API keys: name, a hash of the key, the user it acts as, last use. |
| `webhooks` | Outgoing webhooks: address, events, encrypted signing secret, last delivery result. |
| `followups` | Scheduled messages: send time, text or template, status, cancel-on-reply. |
| `canned` | Quick replies. |
| `settings` | Per-workspace settings as JSON: stages, automation texts, business hours, industry and so on. |
| `platform_settings` | Platform-wide values, such as development keys. |
| `stripe_events` | Processed Stripe webhook IDs, so retries aren't applied twice. |
| `schema_migrations` | Applied migration versions. |

---

## REST API

All endpoints are under `/api` and use JSON. Except for the public ones, they need an `Authorization: Bearer <token>` header. "Permission" refers to the role table above.

**Public**

| Method | Path | Description |
| --- | --- | --- |
| GET | `/config` | App name, sign-up on/off, trial days, industries, roles, demo accounts |
| POST | `/auth/login` | Email and password → token |
| POST | `/auth/signup` | Create a workspace (company, industry, name, email, password) → token |
| POST | `/auth/demo` | Demo account → token (only when demo sign-ins are on) |
| POST | `/auth/forgot` | Email a password reset link. Answers the same whether or not the account exists |
| GET | `/auth/link/:token` | What a reset or invite link is for: kind, name, email, workspace |
| POST | `/auth/link` | Use a reset or invite link: `token`, `password` (and `name` for an invite) → token |

**Session and account**

| Method | Path | Permission | Description |
| --- | --- | --- | --- |
| GET | `/bootstrap` | signed in | User, workspace, team, settings, templates, quick replies, WhatsApp status |
| POST | `/me/password` | signed in | Change own password |
| GET | `/users` | signed in | Team members |
| POST | `/users` | `team` | Add a member with a role. Without `password` they are invited by email; the answer is `{ users, invite }` |
| POST | `/users/:id/invite` | `team` | Send a pending invite again with a fresh link |
| PATCH | `/users/:id` | `team` | Rename, change role, deactivate, reset password |

**Conversations**

| Method | Path | Permission | Description |
| --- | --- | --- | --- |
| GET | `/contacts` | signed in | List with `filter` (open, mine, unassigned, overdue, snoozed, closed, all), `stage`, `tag`, `q`. Paged: `limit` (default 50, max 500) and `before` (the `next_cursor` of the previous page) |
| POST | `/contacts` | `inbox.reply` | Start a chat with a template |
| GET | `/contacts/:id` | signed in | The newest 60 messages (`more` says whether older ones exist), notes, events, follow-ups |
| GET | `/contacts/:id/messages` | signed in | Older messages: `before=<created_at>_<id>` of the oldest loaded message, `limit` (default 60, max 200) |
| PATCH | `/contacts/:id` | `inbox.reply` | Name, stage, tags, status, assignee, `fields` (values by field key), `snoozed_until` (a time in milliseconds, or null to wake) |
| PUT | `/contact-fields` | `contacts.manage` | Define the workspace's contact fields: `{ fields: [{ key, label }] }` |
| GET | `/contacts.csv` | `contacts.manage` | Every contact as a CSV file |
| POST | `/contacts/import` | `contacts.manage` | Import contacts from `{ csv }` (up to 5,000 rows). Needs a "Phone" column; optional Name, Stage, Tags and one column per contact field |
| DELETE | `/contacts/:id` | `contacts.delete` | Delete a conversation |
| POST | `/contacts/:id/read` | `inbox.reply` | Mark as read (also sends a WhatsApp read receipt) |
| POST | `/contacts/:id/messages` | `inbox.reply` | Send text or a template. `reply_to` (a message id) quotes that message |
| POST | `/contacts/:id/media` | `inbox.reply` | Send a file. The body is the raw file; `X-File-Type`, `X-File-Name` and `X-Caption` headers (URL-encoded) carry its type, name and caption |
| POST | `/contacts/:id/notes` | `inbox.reply` | Add an internal note |
| POST | `/contacts/:id/followups` | `inbox.reply` | Schedule a follow-up |
| DELETE | `/followups/:id` | `inbox.reply` | Cancel a follow-up |
| GET | `/contacts/:id/export` | `export` | Text transcript |
| POST | `/messages/:id/reaction` | `inbox.reply` | React with `emoji`; an empty value removes the team's reaction |
| GET | `/media/:mediaId` | signed in | Media proxy (received files are fetched from Meta with the workspace token; sent files come from `media_files`) |
| POST | `/dev/simulate` | `inbox.reply` | Demo mode: simulate an incoming message. With `reply_to` it quotes a message; with `react_to` and `emoji` it is a reaction |

**Integrations**

| Method | Path | Permission | Description |
| --- | --- | --- | --- |
| GET | `/integrations` | `integrations` | API keys (without the keys), webhooks, available events |
| POST / DELETE | `/api-keys`, `/api-keys/:id` | `integrations` | Create (returns the key once) and revoke |
| POST / PUT / DELETE | `/webhooks`, `/webhooks/:id` | `integrations` | Create (returns the signing secret once), change and delete |
| POST | `/webhooks/:id/test` | `integrations` | Send a `ping` event now and report the answer |

**Broadcasts**

| Method | Path | Permission | Description |
| --- | --- | --- | --- |
| GET | `/broadcasts` | `broadcasts` | The latest 50 broadcasts with their results |
| POST | `/broadcasts/preview` | `broadcasts` | How many contacts an audience (`stage`, `tag`) reaches |
| POST | `/broadcasts` | `broadcasts` | Start one: `name`, `template_id`, `params`, optional `stage` and `tag`. Up to 10,000 contacts |
| GET | `/broadcasts/:id/errors` | `broadcasts` | The most common failure reasons |
| POST | `/broadcasts/:id/cancel` | `broadcasts` | Stop a running broadcast |

**Settings and automation**

| Method | Path | Permission | Description |
| --- | --- | --- | --- |
| GET / PUT | `/settings` | read: signed in, write: `settings` | Workspace settings |
| GET / PUT / DELETE | `/whatsapp` | `settings` | Connection status, connect, disconnect |
| GET / POST | `/rules`, PUT / DELETE `/rules/:id` | `automations` | Message rules and follow-up rules. Message rules take `keywords`, `conditions` (`when`, `hours`, `stage`, `tag`), `reply_text`, `set_stage`, `add_tag`, `assign_to` |
| GET | `/templates` | signed in | Templates |
| POST / PUT / DELETE | `/templates`, `/templates/:id` | `templates` | Manage templates |
| POST | `/templates/sync` | `templates` | Sync from Meta |
| POST / PUT / DELETE | `/canned`, `/canned/:id` | `canned` | Manage quick replies |
| GET | `/onboarding` | `settings` | Which get-started steps are done, and whether the checklist was hidden |
| POST | `/onboarding/dismiss` | `settings` | Hide the checklist for the workspace |
| GET | `/stats` | `reports` | Dashboard numbers. `days` (default 7, max 365) sets the period for `range`: totals, the period before, a daily series and per-member figures |

**Billing and platform**

| Method | Path | Permission | Description |
| --- | --- | --- | --- |
| GET | `/billing` | `billing` | Plan, trial, seats |
| POST | `/billing/checkout` | `billing` | Stripe Checkout URL |
| POST | `/billing/portal` | `billing` | Stripe customer portal URL |
| GET | `/platform/workspaces` | operator | All workspaces |
| PATCH | `/platform/workspaces/:id` | operator | Extend trial, suspend or reactivate |

**Other endpoints**

| Method | Path | Description |
| --- | --- | --- |
| GET / POST | `/webhook/:key` | Meta webhook per workspace (verification and events) |
| GET / POST | `/webhook` | Shared Meta webhook for Embedded Signup, routed by phone number ID |
| POST | `/stripe/webhook` | Stripe events |
| GET | `/healthz` | Health check (checks the database) |

---

## API keys and webhooks

Admins manage both in **Settings → Integrations**.

**API keys**

Send the key as a bearer token to any endpoint in [REST API](#rest-api):

```powershell
curl -H "Authorization: Bearer tik_your_key" https://your-app.example.com/api/contacts?filter=open
```

- A key acts as the team member who created it: same workspace, same role. It stops working when that person is deactivated.
- Keys can't manage the team, billing, the WhatsApp connection or integrations.
- Each key is limited to 120 requests a minute. A workspace can have 20 keys.
- The key is shown once. Only a hash is stored.

**Webhooks**

Each webhook has an address and a choice of events:

| Event | When | `data` |
| --- | --- | --- |
| `message.received` | A contact sent a message | The message |
| `message.sent` | The team or an automation sent a message | The message |
| `message.updated` | A message was delivered, read, failed, or got a reaction | The message |
| `contact.updated` | A conversation was created or changed (stage, tags, fields, assignee, status) | The contact |

The request is a `POST` with a JSON body:

```json
{ "id": "…", "event": "message.received", "workspace_id": 1, "created_at": "2026-01-01T12:00:00.000Z", "data": { } }
```

- **Signature:** the `X-TeamInbox-Signature` header is `sha256=` followed by the HMAC-SHA256 of the raw body, made with the webhook's signing secret. The secret is shown once when the webhook is created and stored encrypted.
- **Retries:** a delivery that fails or takes longer than 10 seconds is tried again after 5 and 30 seconds. After 20 failed events in a row the webhook is switched off; saving it switches it back on.
- **Addresses** must be public HTTPS in production. Private and internal addresses are refused and redirects are not followed, so a workspace can't use webhooks to reach your own network. Plain `http://` and local addresses are allowed outside production for testing.
- Deliveries are held in memory, not in a queue: events from the moments around a restart can be lost.

---

## Security

- **Tenant isolation:** every query is scoped by `workspace_id`, and Socket.IO rooms are per workspace.
- **Roles:** permissions are enforced on the server for every API call and every live event. The UI only mirrors them.
- **Passwords** are hashed with bcrypt. Sign-in is rate-limited to 10 attempts per 15 minutes per IP and email, and sign-up to 5 per hour per IP.
- **Reset and invite links** work once, and only a hash of each token is stored. Reset links expire after 1 hour and invites after 7 days. A password reset signs out every other session of that account. Reset requests are limited to 5 per hour per IP and per email.
- **WhatsApp credentials** are encrypted at rest with AES-256-GCM (`ENCRYPTION_KEY`).
- **Webhooks:** Meta webhooks are verified with the workspace's app secret, Stripe webhooks with `STRIPE_WEBHOOK_SECRET`, and Stripe events are processed only once.
- **Headers:** `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin` and `X-Frame-Options: DENY`.
- **Media:** files are served through an authenticated proxy, and only safe content types are shown inline.
- **Production:** the app refuses to start without `JWT_SECRET` and `ENCRYPTION_KEY`, and demo sign-ins are off unless explicitly enabled.

---

## Deployment

1. **Prepare `.env`:** set `APP_URL`, `JWT_SECRET`, `ENCRYPTION_KEY`, the `SUPERADMIN_*` values and, if you charge customers, the `STRIPE_*` values.
2. **Start the app:**

   ```powershell
   docker compose up -d --build
   ```

3. **Add HTTPS** in front with Caddy, nginx or a cloud load balancer. Set `APP_URL` to the public address and `TRUST_PROXY=1`.
4. **Back up `ENCRYPTION_KEY`** separately from the database.
5. **Managed Postgres (optional):** for Neon, Supabase or RDS, set `DATABASE_URL` and `PG_SSL=true`, and remove the `db` service from `docker-compose.yml`. Also remove the `5432` port mapping if you keep the bundled database.
6. Migrations run automatically on start. The container's health check calls `/healthz`.

---

## Scaling

- **Several app instances** can share one database: migrations take a lock, and the follow-up queue uses `FOR UPDATE SKIP LOCKED`.
- **Live updates across instances** need the Socket.IO Redis adapter. Sign-in and API-key rate limits are kept in memory, so move them to Redis too.
- **High volume:** webhooks answer Meta immediately and process afterwards. At high volume, move processing to a job queue.
- **Sent files** are stored in Postgres (`media_files`). That is fine for a small team; at volume, move them to object storage such as S3.

---

## Before selling it

- **Meta:** to onboard customers without them creating their own Meta app, apply to become a **Tech Provider** (business verification and app review). Then build Embedded Signup.
- **Broadcast rules:** WhatsApp requires opt-in for marketing messages and lowers a number's quality rating, and its daily sending limit, when recipients block or report it. The app enforces the `opt-out` tag but cannot check consent for you.
- **Legal:** you process your customers' contacts' personal data on their behalf. You need terms of service, a privacy policy and a data processing agreement (DPA), and you should decide how long data is kept.
- **Email:** set `SMTP_URL` and `MAIL_FROM` so invites and password resets are sent. Sign-up does not confirm the email address yet.

---

## Project layout

```
src/
  index.js         loads .env, starts the server
  server.js        Express + Socket.IO, Stripe & Meta webhooks, startup
  db.js            Postgres pool, migrations, per-workspace settings
  secrets.js       encryption of customers' WhatsApp credentials
  auth.js          accounts, roles & permissions, sign-in tokens, operator and demo accounts
  billing.js       Stripe checkout/portal/webhooks, trial & access rules, seat sync
  whatsapp.js      Cloud API client per workspace, credential check & storage
  webhook.js       Meta webhooks per workspace (BYO) and for Embedded Signup
  messaging.js     conversations, sending, receipts, activity log
  automation.js    auto-assign, auto-replies, follow-up scheduler
  realtime.js      Socket.IO rooms, presence, role-filtered live events
  api.js           REST API used by the web app
  industries.js    industry starter packs (stages, texts, quick replies, rules)
  seed.js          starter content for new workspaces
public/            web app (plain HTML/CSS/JS, no build step); colors are variables at the top of styles.css, with a dark set beside them
docs/screenshots/  screenshots used in this README
Dockerfile
docker-compose.yml
.env.example
```

---

## License

Team Inbox is released under the [MIT License](LICENSE).
