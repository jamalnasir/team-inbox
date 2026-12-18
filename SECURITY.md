# Security Policy

Team Inbox handles customer conversations, phone numbers and WhatsApp credentials, so security reports are taken seriously.

## Supported versions

Only the latest code on the `main` branch receives security fixes.

## Reporting a vulnerability

**Please do not open a public issue, pull request or discussion for a security problem.**

Report it privately through GitHub:

1. Open the repository's [Security tab](https://github.com/jamalnasir/team-inbox/security).
2. Click **Report a vulnerability**.
3. Describe the problem.

A useful report includes:

- what the problem is and what an attacker could do with it,
- the steps, request or code needed to reproduce it,
- the commit or version you tested,
- any fix you can suggest.

## What happens next

- You should get a reply within 5 working days.
- If the problem is confirmed, a fix is prepared privately and released as soon as it is ready. You will be told when it ships.
- You will be credited in the fix unless you prefer not to be.

Please allow time for a fix before making the details public.

## Testing rules

- Test only against your own installation, never against someone else's deployment or data.
- Do not run denial-of-service tests, send spam or use social engineering.
- If you come across another person's data by accident, stop, do not keep it, and say so in your report.

## In scope

- Access across workspaces (tenant isolation).
- Bypassing roles and permissions, in the REST API or in live events.
- Sign-in, sessions, password reset and invite links, and API keys.
- Verification of Meta and Stripe webhooks, and signing of outgoing webhooks.
- Handling of stored WhatsApp credentials.
- Cross-site scripting, injection, and unsafe handling of uploaded or proxied files.

## Out of scope

- Problems that only affect the built-in demo accounts or demo mode.
- Missing hardening with no demonstrated impact.
- Vulnerabilities in dependencies that cannot be reached through Team Inbox. Report those to the dependency's own project.
- A deployment's own configuration, such as a missing HTTPS proxy or weak secrets.

The security measures the app already has are listed in the [README](README.md#security).
