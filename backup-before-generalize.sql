--
-- PostgreSQL database dump
--

\restrict JKRZxKPAhnMoegJlzg2nWAB9zsoKvpr5UHrbwz2OLk3mN1agWEi0fkHwHBvMJIT

-- Dumped from database version 17.12
-- Dumped by pg_dump version 17.12

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: public; Type: SCHEMA; Schema: -; Owner: inbox
--

-- *not* creating schema, since initdb creates it


ALTER SCHEMA public OWNER TO inbox;

--
-- Name: SCHEMA public; Type: COMMENT; Schema: -; Owner: inbox
--

COMMENT ON SCHEMA public IS '';


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: canned; Type: TABLE; Schema: public; Owner: inbox
--

CREATE TABLE public.canned (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    title text NOT NULL,
    body text NOT NULL,
    created_at bigint NOT NULL
);


ALTER TABLE public.canned OWNER TO inbox;

--
-- Name: canned_id_seq; Type: SEQUENCE; Schema: public; Owner: inbox
--

CREATE SEQUENCE public.canned_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE public.canned_id_seq OWNER TO inbox;

--
-- Name: canned_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: inbox
--

ALTER SEQUENCE public.canned_id_seq OWNED BY public.canned.id;


--
-- Name: contacts; Type: TABLE; Schema: public; Owner: inbox
--

CREATE TABLE public.contacts (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    wa_id text NOT NULL,
    name text,
    profile_name text,
    stage text DEFAULT 'New'::text NOT NULL,
    tags jsonb DEFAULT '[]'::jsonb NOT NULL,
    assigned_to bigint,
    status text DEFAULT 'open'::text NOT NULL,
    unread integer DEFAULT 0 NOT NULL,
    last_message_at bigint,
    last_message_preview text,
    last_inbound_at bigint,
    last_outbound_at bigint,
    after_hours_sent_at bigint,
    created_at bigint NOT NULL,
    CONSTRAINT contacts_status_check CHECK ((status = ANY (ARRAY['open'::text, 'closed'::text])))
);


ALTER TABLE public.contacts OWNER TO inbox;

--
-- Name: contacts_id_seq; Type: SEQUENCE; Schema: public; Owner: inbox
--

CREATE SEQUENCE public.contacts_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE public.contacts_id_seq OWNER TO inbox;

--
-- Name: contacts_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: inbox
--

ALTER SEQUENCE public.contacts_id_seq OWNED BY public.contacts.id;


--
-- Name: events; Type: TABLE; Schema: public; Owner: inbox
--

CREATE TABLE public.events (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    contact_id bigint NOT NULL,
    user_id bigint,
    type text NOT NULL,
    detail text,
    created_at bigint NOT NULL
);


ALTER TABLE public.events OWNER TO inbox;

--
-- Name: events_id_seq; Type: SEQUENCE; Schema: public; Owner: inbox
--

CREATE SEQUENCE public.events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE public.events_id_seq OWNER TO inbox;

--
-- Name: events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: inbox
--

ALTER SEQUENCE public.events_id_seq OWNED BY public.events.id;


--
-- Name: followups; Type: TABLE; Schema: public; Owner: inbox
--

CREATE TABLE public.followups (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    contact_id bigint NOT NULL,
    created_by bigint,
    rule_id bigint,
    send_at bigint NOT NULL,
    kind text NOT NULL,
    body text,
    template_id bigint,
    template_params jsonb DEFAULT '[]'::jsonb NOT NULL,
    cancel_on_reply boolean DEFAULT true NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    error text,
    message_id bigint,
    created_at bigint NOT NULL,
    CONSTRAINT followups_kind_check CHECK ((kind = ANY (ARRAY['text'::text, 'template'::text])))
);


ALTER TABLE public.followups OWNER TO inbox;

--
-- Name: followups_id_seq; Type: SEQUENCE; Schema: public; Owner: inbox
--

CREATE SEQUENCE public.followups_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE public.followups_id_seq OWNER TO inbox;

--
-- Name: followups_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: inbox
--

ALTER SEQUENCE public.followups_id_seq OWNED BY public.followups.id;


--
-- Name: messages; Type: TABLE; Schema: public; Owner: inbox
--

CREATE TABLE public.messages (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    contact_id bigint NOT NULL,
    direction text NOT NULL,
    type text DEFAULT 'text'::text NOT NULL,
    body text,
    media_id text,
    media_mime text,
    filename text,
    wa_message_id text,
    status text NOT NULL,
    error text,
    sender_type text NOT NULL,
    user_id bigint,
    template_name text,
    created_at bigint NOT NULL,
    CONSTRAINT messages_direction_check CHECK ((direction = ANY (ARRAY['in'::text, 'out'::text]))),
    CONSTRAINT messages_sender_type_check CHECK ((sender_type = ANY (ARRAY['applicant'::text, 'user'::text, 'automation'::text])))
);


ALTER TABLE public.messages OWNER TO inbox;

--
-- Name: messages_id_seq; Type: SEQUENCE; Schema: public; Owner: inbox
--

CREATE SEQUENCE public.messages_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE public.messages_id_seq OWNER TO inbox;

--
-- Name: messages_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: inbox
--

ALTER SEQUENCE public.messages_id_seq OWNED BY public.messages.id;


--
-- Name: notes; Type: TABLE; Schema: public; Owner: inbox
--

CREATE TABLE public.notes (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    contact_id bigint NOT NULL,
    user_id bigint,
    body text NOT NULL,
    created_at bigint NOT NULL
);


ALTER TABLE public.notes OWNER TO inbox;

--
-- Name: notes_id_seq; Type: SEQUENCE; Schema: public; Owner: inbox
--

CREATE SEQUENCE public.notes_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE public.notes_id_seq OWNER TO inbox;

--
-- Name: notes_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: inbox
--

ALTER SEQUENCE public.notes_id_seq OWNED BY public.notes.id;


--
-- Name: platform_settings; Type: TABLE; Schema: public; Owner: inbox
--

CREATE TABLE public.platform_settings (
    key text NOT NULL,
    value text NOT NULL
);


ALTER TABLE public.platform_settings OWNER TO inbox;

--
-- Name: rules; Type: TABLE; Schema: public; Owner: inbox
--

CREATE TABLE public.rules (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    name text NOT NULL,
    kind text NOT NULL,
    active boolean DEFAULT true NOT NULL,
    keywords text,
    match_type text DEFAULT 'contains'::text NOT NULL,
    reply_text text,
    template_id bigint,
    template_params jsonb DEFAULT '[]'::jsonb NOT NULL,
    set_stage text,
    add_tag text,
    delay_hours double precision,
    created_at bigint NOT NULL,
    CONSTRAINT rules_kind_check CHECK ((kind = ANY (ARRAY['keyword'::text, 'no_reply'::text])))
);


ALTER TABLE public.rules OWNER TO inbox;

--
-- Name: rules_id_seq; Type: SEQUENCE; Schema: public; Owner: inbox
--

CREATE SEQUENCE public.rules_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE public.rules_id_seq OWNER TO inbox;

--
-- Name: rules_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: inbox
--

ALTER SEQUENCE public.rules_id_seq OWNED BY public.rules.id;


--
-- Name: schema_migrations; Type: TABLE; Schema: public; Owner: inbox
--

CREATE TABLE public.schema_migrations (
    version integer NOT NULL,
    applied_at bigint NOT NULL
);


ALTER TABLE public.schema_migrations OWNER TO inbox;

--
-- Name: settings; Type: TABLE; Schema: public; Owner: inbox
--

CREATE TABLE public.settings (
    workspace_id bigint NOT NULL,
    key text NOT NULL,
    value jsonb NOT NULL
);


ALTER TABLE public.settings OWNER TO inbox;

--
-- Name: stripe_events; Type: TABLE; Schema: public; Owner: inbox
--

CREATE TABLE public.stripe_events (
    id text NOT NULL,
    created_at bigint NOT NULL
);


ALTER TABLE public.stripe_events OWNER TO inbox;

--
-- Name: templates; Type: TABLE; Schema: public; Owner: inbox
--

CREATE TABLE public.templates (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    name text NOT NULL,
    language text DEFAULT 'en_US'::text NOT NULL,
    category text,
    body text NOT NULL,
    created_at bigint NOT NULL
);


ALTER TABLE public.templates OWNER TO inbox;

--
-- Name: templates_id_seq; Type: SEQUENCE; Schema: public; Owner: inbox
--

CREATE SEQUENCE public.templates_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE public.templates_id_seq OWNER TO inbox;

--
-- Name: templates_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: inbox
--

ALTER SEQUENCE public.templates_id_seq OWNED BY public.templates.id;


--
-- Name: users; Type: TABLE; Schema: public; Owner: inbox
--

CREATE TABLE public.users (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    name text NOT NULL,
    email text NOT NULL,
    password_hash text NOT NULL,
    role text DEFAULT 'recruiter'::text NOT NULL,
    active boolean DEFAULT true NOT NULL,
    is_superadmin boolean DEFAULT false NOT NULL,
    created_at bigint NOT NULL,
    CONSTRAINT users_role_check CHECK ((role = ANY (ARRAY['owner'::text, 'admin'::text, 'recruiter'::text])))
);


ALTER TABLE public.users OWNER TO inbox;

--
-- Name: users_id_seq; Type: SEQUENCE; Schema: public; Owner: inbox
--

CREATE SEQUENCE public.users_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE public.users_id_seq OWNER TO inbox;

--
-- Name: users_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: inbox
--

ALTER SEQUENCE public.users_id_seq OWNED BY public.users.id;


--
-- Name: wa_accounts; Type: TABLE; Schema: public; Owner: inbox
--

CREATE TABLE public.wa_accounts (
    id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    mode text DEFAULT 'byo'::text NOT NULL,
    phone_number_id text NOT NULL,
    waba_id text,
    display_phone text,
    verified_name text,
    access_token_enc text NOT NULL,
    app_secret_enc text,
    connected_at bigint NOT NULL,
    CONSTRAINT wa_accounts_mode_check CHECK ((mode = ANY (ARRAY['byo'::text, 'embedded'::text])))
);


ALTER TABLE public.wa_accounts OWNER TO inbox;

--
-- Name: wa_accounts_id_seq; Type: SEQUENCE; Schema: public; Owner: inbox
--

CREATE SEQUENCE public.wa_accounts_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE public.wa_accounts_id_seq OWNER TO inbox;

--
-- Name: wa_accounts_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: inbox
--

ALTER SEQUENCE public.wa_accounts_id_seq OWNED BY public.wa_accounts.id;


--
-- Name: workspaces; Type: TABLE; Schema: public; Owner: inbox
--

CREATE TABLE public.workspaces (
    id bigint NOT NULL,
    name text NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    webhook_key text NOT NULL,
    webhook_verify_token text NOT NULL,
    trial_ends_at bigint,
    stripe_customer_id text,
    stripe_subscription_id text,
    subscription_status text,
    current_period_end bigint,
    created_at bigint NOT NULL,
    CONSTRAINT workspaces_status_check CHECK ((status = ANY (ARRAY['active'::text, 'suspended'::text])))
);


ALTER TABLE public.workspaces OWNER TO inbox;

--
-- Name: workspaces_id_seq; Type: SEQUENCE; Schema: public; Owner: inbox
--

CREATE SEQUENCE public.workspaces_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE public.workspaces_id_seq OWNER TO inbox;

--
-- Name: workspaces_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: inbox
--

ALTER SEQUENCE public.workspaces_id_seq OWNED BY public.workspaces.id;


--
-- Name: canned id; Type: DEFAULT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.canned ALTER COLUMN id SET DEFAULT nextval('public.canned_id_seq'::regclass);


--
-- Name: contacts id; Type: DEFAULT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.contacts ALTER COLUMN id SET DEFAULT nextval('public.contacts_id_seq'::regclass);


--
-- Name: events id; Type: DEFAULT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.events ALTER COLUMN id SET DEFAULT nextval('public.events_id_seq'::regclass);


--
-- Name: followups id; Type: DEFAULT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.followups ALTER COLUMN id SET DEFAULT nextval('public.followups_id_seq'::regclass);


--
-- Name: messages id; Type: DEFAULT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.messages ALTER COLUMN id SET DEFAULT nextval('public.messages_id_seq'::regclass);


--
-- Name: notes id; Type: DEFAULT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.notes ALTER COLUMN id SET DEFAULT nextval('public.notes_id_seq'::regclass);


--
-- Name: rules id; Type: DEFAULT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.rules ALTER COLUMN id SET DEFAULT nextval('public.rules_id_seq'::regclass);


--
-- Name: templates id; Type: DEFAULT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.templates ALTER COLUMN id SET DEFAULT nextval('public.templates_id_seq'::regclass);


--
-- Name: users id; Type: DEFAULT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.users ALTER COLUMN id SET DEFAULT nextval('public.users_id_seq'::regclass);


--
-- Name: wa_accounts id; Type: DEFAULT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.wa_accounts ALTER COLUMN id SET DEFAULT nextval('public.wa_accounts_id_seq'::regclass);


--
-- Name: workspaces id; Type: DEFAULT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.workspaces ALTER COLUMN id SET DEFAULT nextval('public.workspaces_id_seq'::regclass);


--
-- Data for Name: canned; Type: TABLE DATA; Schema: public; Owner: inbox
--

COPY public.canned (id, workspace_id, title, body, created_at) FROM stdin;
1	1	Ask for CV	Thanks {{first_name}}! Could you please send your latest CV (PDF or Word) here?	1796895909961
2	1	Ask for role	Which position are you applying for, and where did you see the vacancy?	1796895909963
3	1	Interview invite	Hi {{first_name}}, we would like to invite you to an interview. Which of these times suits you best?	1796895909964
4	1	Received, under review	Thank you, {{first_name}}. We have received your application and the team is reviewing it. We will update you within 3 working days.	1796895909966
5	1	Not selected	Hi {{first_name}}, thank you for your interest. After careful review we will not be moving forward with your application this time. We wish you the best in your search.	1796895909967
6	2	Ask for CV	Thanks {{first_name}}! Could you please send your latest CV (PDF or Word) here?	1796896110602
7	2	Ask for role	Which position are you applying for, and where did you see the vacancy?	1796896110603
8	2	Interview invite	Hi {{first_name}}, we would like to invite you to an interview. Which of these times suits you best?	1796896110604
9	2	Received, under review	Thank you, {{first_name}}. We have received your application and the team is reviewing it. We will update you within 3 working days.	1796896110606
10	2	Not selected	Hi {{first_name}}, thank you for your interest. After careful review we will not be moving forward with your application this time. We wish you the best in your search.	1796896110607
11	3	Ask for CV	Thanks {{first_name}}! Could you please send your latest CV (PDF or Word) here?	1797455307747
12	3	Ask for role	Which position are you applying for, and where did you see the vacancy?	1797455307748
13	3	Interview invite	Hi {{first_name}}, we would like to invite you to an interview. Which of these times suits you best?	1797455307750
14	3	Received, under review	Thank you, {{first_name}}. We have received your application and the team is reviewing it. We will update you within 3 working days.	1797455307751
15	3	Not selected	Hi {{first_name}}, thank you for your interest. After careful review we will not be moving forward with your application this time. We wish you the best in your search.	1797455307752
\.


--
-- Data for Name: contacts; Type: TABLE DATA; Schema: public; Owner: inbox
--

COPY public.contacts (id, workspace_id, wa_id, name, profile_name, stage, tags, assigned_to, status, unread, last_message_at, last_message_preview, last_inbound_at, last_outbound_at, after_hours_sent_at, created_at) FROM stdin;
1	2	447700900624	Alex Morgan	Alex Morgan	New	[]	2	open	0	1796896123188	Hi Alex, thanks for contacting the Acme recruitment team! A recruiter will reply shortly. Meanwhile, please tell us which role you are apply	1796896123000	1796896123188	\N	1796896123000
2	3	447700900458	Alex Morgan	Alex Morgan	New	[]	5	open	0	1797455488438	Thanks for your message, Alex! Our recruitment team is offline right now (working hours: Mon, Tue, Wed, Thu, Fri 09:00–18:00 (UTC)). We'll g	1797455488000	1797455488438	1797455488444	1797455488000
\.


--
-- Data for Name: events; Type: TABLE DATA; Schema: public; Owner: inbox
--

COPY public.events (id, workspace_id, contact_id, user_id, type, detail, created_at) FROM stdin;
1	2	1	\N	created	Applicant started a conversation	1796896123150
2	2	1	\N	assigned	Auto-assigned to Jamal	1796896123165
3	2	1	\N	automation	Welcome message sent	1796896123197
4	3	2	\N	created	Applicant started a conversation	1797455488395
5	3	2	\N	assigned	Auto-assigned to Rita Recruiter	1797455488406
6	3	2	\N	automation	After-hours auto-reply sent	1797455488444
\.


--
-- Data for Name: followups; Type: TABLE DATA; Schema: public; Owner: inbox
--

COPY public.followups (id, workspace_id, contact_id, created_by, rule_id, send_at, kind, body, template_id, template_params, cancel_on_reply, status, error, message_id, created_at) FROM stdin;
\.


--
-- Data for Name: messages; Type: TABLE DATA; Schema: public; Owner: inbox
--

COPY public.messages (id, workspace_id, contact_id, direction, type, body, media_id, media_mime, filename, wa_message_id, status, error, sender_type, user_id, template_name, created_at) FROM stdin;
1	2	1	in	text	hi	\N	\N	\N	sim.391c1f38-c471-4cf4-bb95-8f0228f1d75e	received	\N	applicant	\N	\N	1796896123000
2	2	1	out	text	Hi Alex, thanks for contacting the Acme recruitment team! A recruiter will reply shortly. Meanwhile, please tell us which role you are applying for and send your CV.	\N	\N	\N	mock.c61580b9-bdcc-4886-bba8-77e858e8a25d	read	\N	automation	\N	\N	1796896123188
3	3	2	in	text	hi	\N	\N	\N	sim.e2e88739-46e8-4dd5-aee5-c38c004d9cae	received	\N	applicant	\N	\N	1797455488000
4	3	2	out	text	Thanks for your message, Alex! Our recruitment team is offline right now (working hours: Mon, Tue, Wed, Thu, Fri 09:00–18:00 (UTC)). We'll get back to you on the next working day.	\N	\N	\N	mock.e7034b6b-1206-4b41-9bb8-7d3ceeec9f21	read	\N	automation	\N	\N	1797455488438
\.


--
-- Data for Name: notes; Type: TABLE DATA; Schema: public; Owner: inbox
--

COPY public.notes (id, workspace_id, contact_id, user_id, body, created_at) FROM stdin;
\.


--
-- Data for Name: platform_settings; Type: TABLE DATA; Schema: public; Owner: inbox
--

COPY public.platform_settings (key, value) FROM stdin;
dev_encryption_key	BnJoQtGypfLCAgCOHuS4psJQQV1Rw7xAizc9dHC12Mw=
dev_jwt_secret	525621670df2bd1fc8853d12764f3c512896876692094afd6b03a2a45facd42444f4e19a8f08ae238781e138a7974395
\.


--
-- Data for Name: rules; Type: TABLE DATA; Schema: public; Owner: inbox
--

COPY public.rules (id, workspace_id, name, kind, active, keywords, match_type, reply_text, template_id, template_params, set_stage, add_tag, delay_hours, created_at) FROM stdin;
1	1	CV received	keyword	t	cv, resume, attached	contains	Thanks {{first_name}}, we have your CV. A recruiter will review it and get back to you.	\N	[]	Screening	cv-received	\N	1796895909969
2	2	CV received	keyword	t	cv, resume, attached	contains	Thanks {{first_name}}, we have your CV. A recruiter will review it and get back to you.	\N	[]	Screening	cv-received	\N	1796896110609
3	3	CV received	keyword	t	cv, resume, attached	contains	Thanks {{first_name}}, we have your CV. A recruiter will review it and get back to you.	\N	[]	Screening	cv-received	\N	1797455307755
\.


--
-- Data for Name: schema_migrations; Type: TABLE DATA; Schema: public; Owner: inbox
--

COPY public.schema_migrations (version, applied_at) FROM stdin;
1	1796895909889
\.


--
-- Data for Name: settings; Type: TABLE DATA; Schema: public; Owner: inbox
--

COPY public.settings (workspace_id, key, value) FROM stdin;
1	company_name	"Platform operator"
2	company_name	"Acme"
2	rr_last_user_id	2
3	company_name	"Demo Recruitment"
3	rr_last_user_id	5
\.


--
-- Data for Name: stripe_events; Type: TABLE DATA; Schema: public; Owner: inbox
--

COPY public.stripe_events (id, created_at) FROM stdin;
\.


--
-- Data for Name: templates; Type: TABLE DATA; Schema: public; Owner: inbox
--

COPY public.templates (id, workspace_id, name, language, category, body, created_at) FROM stdin;
1	1	sample_application_followup	en_US	demo	Hi {{1}}, this is {{2}} from the recruitment team. Are you still interested in the position? Reply YES to continue your application.	1796895909972
2	2	sample_application_followup	en_US	demo	Hi {{1}}, this is {{2}} from the recruitment team. Are you still interested in the position? Reply YES to continue your application.	1796896110612
3	3	sample_application_followup	en_US	demo	Hi {{1}}, this is {{2}} from the recruitment team. Are you still interested in the position? Reply YES to continue your application.	1797455307759
\.


--
-- Data for Name: users; Type: TABLE DATA; Schema: public; Owner: inbox
--

COPY public.users (id, workspace_id, name, email, password_hash, role, active, is_superadmin, created_at) FROM stdin;
1	1	Platform operator	operator@example.com	$2a$10$yrFYVBqN2nVLRXMa6GXuZ.zxyyTCQgoa8Pk1Wk4TZWytvKIJcB/lW	owner	t	t	1796895909955
2	2	Jamal	jamal@unravelers.tech	$2a$10$tEDCZ7/4sxYAXVUYt7jPnu5ZfWjXlt7ZSAkky8HrBQ20KiF.pb2rO	owner	t	f	1796896110597
3	3	Olivia Owner	owner@demo.test	$2a$10$cZ1sEBbLayY6QHjwHrISAuL2MmmwD4ral3QKsXQCCcgt6FjF8n1Wu	owner	t	f	1797455307688
4	3	Adam Admin	admin@demo.test	$2a$10$R88nycAw6HLXCMqvENz.2.9HLT6/sYCsN2x/tl5UqDk0QkdbLlpLO	admin	t	f	1797455307739
5	3	Rita Recruiter	recruiter@demo.test	$2a$10$R88nycAw6HLXCMqvENz.2.9HLT6/sYCsN2x/tl5UqDk0QkdbLlpLO	recruiter	t	f	1797455307742
\.


--
-- Data for Name: wa_accounts; Type: TABLE DATA; Schema: public; Owner: inbox
--

COPY public.wa_accounts (id, workspace_id, mode, phone_number_id, waba_id, display_phone, verified_name, access_token_enc, app_secret_enc, connected_at) FROM stdin;
\.


--
-- Data for Name: workspaces; Type: TABLE DATA; Schema: public; Owner: inbox
--

COPY public.workspaces (id, name, status, webhook_key, webhook_verify_token, trial_ends_at, stripe_customer_id, stripe_subscription_id, subscription_status, current_period_end, created_at) FROM stdin;
1	Platform operator	active	duyRLxPAalt6SXKRki1gaD8w	o2juIRzXeu5Bg02X9WXp9Whq	1798105509953	\N	\N	\N	\N	1796895909954
2	Acme	active	hz88-4NVT99vtbs6dlh5tGoc	YJ8RhNsDEBS24pw_0rDINWCw	1798105710595	\N	\N	\N	\N	1796896110595
3	Demo Recruitment	active	4hzYPZD4B-I7CzlswHb1MQyu	M_M10wfLfdizWtlVj7O6170b	1798664907682	\N	\N	\N	\N	1797455307682
\.


--
-- Name: canned_id_seq; Type: SEQUENCE SET; Schema: public; Owner: inbox
--

SELECT pg_catalog.setval('public.canned_id_seq', 15, true);


--
-- Name: contacts_id_seq; Type: SEQUENCE SET; Schema: public; Owner: inbox
--

SELECT pg_catalog.setval('public.contacts_id_seq', 2, true);


--
-- Name: events_id_seq; Type: SEQUENCE SET; Schema: public; Owner: inbox
--

SELECT pg_catalog.setval('public.events_id_seq', 6, true);


--
-- Name: followups_id_seq; Type: SEQUENCE SET; Schema: public; Owner: inbox
--

SELECT pg_catalog.setval('public.followups_id_seq', 1, false);


--
-- Name: messages_id_seq; Type: SEQUENCE SET; Schema: public; Owner: inbox
--

SELECT pg_catalog.setval('public.messages_id_seq', 4, true);


--
-- Name: notes_id_seq; Type: SEQUENCE SET; Schema: public; Owner: inbox
--

SELECT pg_catalog.setval('public.notes_id_seq', 1, false);


--
-- Name: rules_id_seq; Type: SEQUENCE SET; Schema: public; Owner: inbox
--

SELECT pg_catalog.setval('public.rules_id_seq', 3, true);


--
-- Name: templates_id_seq; Type: SEQUENCE SET; Schema: public; Owner: inbox
--

SELECT pg_catalog.setval('public.templates_id_seq', 3, true);


--
-- Name: users_id_seq; Type: SEQUENCE SET; Schema: public; Owner: inbox
--

SELECT pg_catalog.setval('public.users_id_seq', 5, true);


--
-- Name: wa_accounts_id_seq; Type: SEQUENCE SET; Schema: public; Owner: inbox
--

SELECT pg_catalog.setval('public.wa_accounts_id_seq', 1, false);


--
-- Name: workspaces_id_seq; Type: SEQUENCE SET; Schema: public; Owner: inbox
--

SELECT pg_catalog.setval('public.workspaces_id_seq', 3, true);


--
-- Name: canned canned_pkey; Type: CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.canned
    ADD CONSTRAINT canned_pkey PRIMARY KEY (id);


--
-- Name: contacts contacts_pkey; Type: CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.contacts
    ADD CONSTRAINT contacts_pkey PRIMARY KEY (id);


--
-- Name: contacts contacts_workspace_id_wa_id_key; Type: CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.contacts
    ADD CONSTRAINT contacts_workspace_id_wa_id_key UNIQUE (workspace_id, wa_id);


--
-- Name: events events_pkey; Type: CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.events
    ADD CONSTRAINT events_pkey PRIMARY KEY (id);


--
-- Name: followups followups_pkey; Type: CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.followups
    ADD CONSTRAINT followups_pkey PRIMARY KEY (id);


--
-- Name: messages messages_pkey; Type: CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.messages
    ADD CONSTRAINT messages_pkey PRIMARY KEY (id);


--
-- Name: messages messages_workspace_id_wa_message_id_key; Type: CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.messages
    ADD CONSTRAINT messages_workspace_id_wa_message_id_key UNIQUE (workspace_id, wa_message_id);


--
-- Name: notes notes_pkey; Type: CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.notes
    ADD CONSTRAINT notes_pkey PRIMARY KEY (id);


--
-- Name: platform_settings platform_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.platform_settings
    ADD CONSTRAINT platform_settings_pkey PRIMARY KEY (key);


--
-- Name: rules rules_pkey; Type: CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.rules
    ADD CONSTRAINT rules_pkey PRIMARY KEY (id);


--
-- Name: schema_migrations schema_migrations_pkey; Type: CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.schema_migrations
    ADD CONSTRAINT schema_migrations_pkey PRIMARY KEY (version);


--
-- Name: settings settings_pkey; Type: CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.settings
    ADD CONSTRAINT settings_pkey PRIMARY KEY (workspace_id, key);


--
-- Name: stripe_events stripe_events_pkey; Type: CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.stripe_events
    ADD CONSTRAINT stripe_events_pkey PRIMARY KEY (id);


--
-- Name: templates templates_pkey; Type: CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.templates
    ADD CONSTRAINT templates_pkey PRIMARY KEY (id);


--
-- Name: templates templates_workspace_id_name_language_key; Type: CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.templates
    ADD CONSTRAINT templates_workspace_id_name_language_key UNIQUE (workspace_id, name, language);


--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);


--
-- Name: wa_accounts wa_accounts_phone_number_id_key; Type: CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.wa_accounts
    ADD CONSTRAINT wa_accounts_phone_number_id_key UNIQUE (phone_number_id);


--
-- Name: wa_accounts wa_accounts_pkey; Type: CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.wa_accounts
    ADD CONSTRAINT wa_accounts_pkey PRIMARY KEY (id);


--
-- Name: wa_accounts wa_accounts_workspace_id_key; Type: CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.wa_accounts
    ADD CONSTRAINT wa_accounts_workspace_id_key UNIQUE (workspace_id);


--
-- Name: workspaces workspaces_pkey; Type: CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.workspaces
    ADD CONSTRAINT workspaces_pkey PRIMARY KEY (id);


--
-- Name: workspaces workspaces_stripe_customer_id_key; Type: CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.workspaces
    ADD CONSTRAINT workspaces_stripe_customer_id_key UNIQUE (stripe_customer_id);


--
-- Name: workspaces workspaces_webhook_key_key; Type: CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.workspaces
    ADD CONSTRAINT workspaces_webhook_key_key UNIQUE (webhook_key);


--
-- Name: contacts_ws_assigned; Type: INDEX; Schema: public; Owner: inbox
--

CREATE INDEX contacts_ws_assigned ON public.contacts USING btree (workspace_id, assigned_to, status);


--
-- Name: contacts_ws_last; Type: INDEX; Schema: public; Owner: inbox
--

CREATE INDEX contacts_ws_last ON public.contacts USING btree (workspace_id, last_message_at DESC);


--
-- Name: events_contact; Type: INDEX; Schema: public; Owner: inbox
--

CREATE INDEX events_contact ON public.events USING btree (contact_id);


--
-- Name: followups_contact; Type: INDEX; Schema: public; Owner: inbox
--

CREATE INDEX followups_contact ON public.followups USING btree (contact_id);


--
-- Name: followups_due; Type: INDEX; Schema: public; Owner: inbox
--

CREATE INDEX followups_due ON public.followups USING btree (status, send_at);


--
-- Name: messages_contact; Type: INDEX; Schema: public; Owner: inbox
--

CREATE INDEX messages_contact ON public.messages USING btree (contact_id, created_at);


--
-- Name: messages_ws_created; Type: INDEX; Schema: public; Owner: inbox
--

CREATE INDEX messages_ws_created ON public.messages USING btree (workspace_id, created_at);


--
-- Name: messages_ws_media; Type: INDEX; Schema: public; Owner: inbox
--

CREATE INDEX messages_ws_media ON public.messages USING btree (workspace_id, media_id);


--
-- Name: notes_contact; Type: INDEX; Schema: public; Owner: inbox
--

CREATE INDEX notes_contact ON public.notes USING btree (contact_id);


--
-- Name: rules_ws; Type: INDEX; Schema: public; Owner: inbox
--

CREATE INDEX rules_ws ON public.rules USING btree (workspace_id, kind);


--
-- Name: users_email_uq; Type: INDEX; Schema: public; Owner: inbox
--

CREATE UNIQUE INDEX users_email_uq ON public.users USING btree (lower(email));


--
-- Name: users_ws; Type: INDEX; Schema: public; Owner: inbox
--

CREATE INDEX users_ws ON public.users USING btree (workspace_id);


--
-- Name: canned canned_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.canned
    ADD CONSTRAINT canned_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: contacts contacts_assigned_to_fkey; Type: FK CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.contacts
    ADD CONSTRAINT contacts_assigned_to_fkey FOREIGN KEY (assigned_to) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: contacts contacts_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.contacts
    ADD CONSTRAINT contacts_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: events events_contact_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.events
    ADD CONSTRAINT events_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES public.contacts(id) ON DELETE CASCADE;


--
-- Name: events events_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.events
    ADD CONSTRAINT events_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: events events_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.events
    ADD CONSTRAINT events_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: followups followups_contact_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.followups
    ADD CONSTRAINT followups_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES public.contacts(id) ON DELETE CASCADE;


--
-- Name: followups followups_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.followups
    ADD CONSTRAINT followups_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: followups followups_message_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.followups
    ADD CONSTRAINT followups_message_id_fkey FOREIGN KEY (message_id) REFERENCES public.messages(id) ON DELETE SET NULL;


--
-- Name: followups followups_rule_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.followups
    ADD CONSTRAINT followups_rule_id_fkey FOREIGN KEY (rule_id) REFERENCES public.rules(id) ON DELETE SET NULL;


--
-- Name: followups followups_template_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.followups
    ADD CONSTRAINT followups_template_id_fkey FOREIGN KEY (template_id) REFERENCES public.templates(id) ON DELETE SET NULL;


--
-- Name: followups followups_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.followups
    ADD CONSTRAINT followups_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: messages messages_contact_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.messages
    ADD CONSTRAINT messages_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES public.contacts(id) ON DELETE CASCADE;


--
-- Name: messages messages_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.messages
    ADD CONSTRAINT messages_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: messages messages_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.messages
    ADD CONSTRAINT messages_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: notes notes_contact_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.notes
    ADD CONSTRAINT notes_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES public.contacts(id) ON DELETE CASCADE;


--
-- Name: notes notes_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.notes
    ADD CONSTRAINT notes_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: notes notes_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.notes
    ADD CONSTRAINT notes_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: rules rules_template_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.rules
    ADD CONSTRAINT rules_template_id_fkey FOREIGN KEY (template_id) REFERENCES public.templates(id) ON DELETE SET NULL;


--
-- Name: rules rules_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.rules
    ADD CONSTRAINT rules_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: settings settings_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.settings
    ADD CONSTRAINT settings_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: templates templates_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.templates
    ADD CONSTRAINT templates_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: users users_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: wa_accounts wa_accounts_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: inbox
--

ALTER TABLE ONLY public.wa_accounts
    ADD CONSTRAINT wa_accounts_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: SCHEMA public; Type: ACL; Schema: -; Owner: inbox
--

REVOKE USAGE ON SCHEMA public FROM PUBLIC;


--
-- PostgreSQL database dump complete
--

\unrestrict JKRZxKPAhnMoegJlzg2nWAB9zsoKvpr5UHrbwz2OLk3mN1agWEi0fkHwHBvMJIT

