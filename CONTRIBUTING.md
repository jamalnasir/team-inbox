# Contributing to Team Inbox

Thanks for wanting to help. This page explains how to run the project, what a good change looks like, and how to send it.

By taking part you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Ways to contribute

- **Report a bug** with the bug report form under [Issues](https://github.com/jamalnasir/team-inbox/issues/new/choose).
- **Suggest a feature** with the feature request form. For anything large, open an issue before writing code so the approach can be agreed first.
- **Report a security problem** privately. See [SECURITY.md](SECURITY.md); never use a public issue.
- **Report an accessibility barrier.** See [ACCESSIBILITY.md](ACCESSIBILITY.md).

## Running it locally

You need Node.js 22.13 or newer and Docker.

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
npm run dev
```

Open http://localhost:3000 and use one of the demo account buttons. Outside production, `JWT_SECRET` and `ENCRYPTION_KEY` can stay empty, and no WhatsApp account is needed: the app runs in demo mode, and **Simulate message** creates incoming messages.

The [README](README.md#quick-start) has the full setup, the configuration reference and the project layout.

## How the code is organised

- `src/` is the server: Express, Socket.IO and PostgreSQL through `pg`, written as ES modules.
- `public/` is the web app: plain HTML, CSS and JavaScript with **no build step and no framework**. Please keep it that way.

## Rules for changes

**Server**

- **Every query is scoped by `workspace_id`.** One workspace must never be able to read or change another's data. This is the most important rule in the codebase.
- **Check permissions on the server** with `requirePerm(...)` for every route. Hiding a button in the UI is not access control.
- **Database changes go in a new migration** appended to the list in `src/db.js`. Never edit a migration that has already shipped.
- **Live events** go through `emit()` in `src/realtime.js`. If an event carries contact data, add it to `CONTACT_EVENTS` so agents with limited access only receive their own conversations.
- **Validate input** in the route and return a clear error message with the right status code.

**Web app**

- Use the colour variables at the top of `public/styles.css`. A new colour needs a value in both the light and the dark set.
- Every control needs a name (visible text, `title` or `aria-label`), must work with the keyboard and must show the focus ring.
- Check the change at phone width as well as on a desktop.

**Both**

- Keep the change focused: one fix or feature per pull request.
- Update `README.md` when you add or change a feature, setting, permission, API route or table.
- Add new settings to `.env.example` with a comment.
- Do not add a dependency for something a few lines of code can do.
- Never commit secrets, `.env` files, database dumps or real customer data.

## Checking your change

There is no automated test suite yet, so test by hand:

1. Run a syntax check on each JavaScript file you changed, for example:

   ```powershell
   node --check public/app.js
   ```

2. Start the app and try the change in the browser, including what happens with bad input.
3. Try it as a role that should **not** be allowed to do it, for example the demo agent.
4. If you changed the UI, check light and dark mode and keyboard-only use.

Say in the pull request what you tested and what you could not test, for example anything that needs a real WhatsApp number.

## Sending a pull request

1. Fork the repository and create a branch from `main`.
2. Make your change in small commits. Write commit messages as a short imperative sentence, for example `Add conversation snoozing`.
3. Open a pull request against `main` and fill in the template.
4. Add screenshots for visible changes.

A maintainer will review it and may ask for changes. Thank you for your time.

## License

Team Inbox is released under the [MIT License](LICENSE). By sending a pull request you agree that your contribution is licensed under the same terms.
