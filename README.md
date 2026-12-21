# Super Toolcraft

![Super Toolcraft: one private home for all your Toolcraft apps](brand/super-toolcraft-cover-dark.png)

Disclaimer: this is an independent fork of https://github.com/pixel-point/toolcraft with no affiliation with the original authors or project.

One private home for all your Toolcraft apps.

Super Toolcraft hosts all your Toolcraft apps in a **single deployment**, behind an **invite-only login**, organized in **workspaces**. Each client sees only their own apps. Adding a new app is a prompt to your AI agent and a push: no new project, no new deploy, no new domain.

## Table of contents

- [How it works](#how-it-works)
- [Getting started](#getting-started)
- [Adding an app](#adding-an-app)
- [Inviting people](#inviting-people)
- [Agent presets](#agent-presets)
- [Repository structure](#repository-structure)
- [Commands](#commands)
- [FAQ](#faq)
- [License](#license)

## How it works

- **One deploy for all apps.** Every app lives in `apps/<slug>/` and is served at `/a/<slug>/` by the Next.js host in `platform/`, deployed once on Vercel with a Turso (libSQL) database, or self-hosted with the root `Dockerfile`.
- **Invite-only access.** The first time the instance runs, `/setup` creates the administrator. There is no sign-up page: everyone else joins through single-use invite links.
- **Workspaces.** A workspace groups apps and people, typically one per client. Members see only the apps of the workspaces they belong to; administrators see everything.
- **Apps stay private.** App files are never public: they are served only after checking the session and the workspace membership. App data stays in the user's browser, isolated per app.
- **Single sign-on.** Optionally sign in with your OpenID Connect provider (Authentik, Keycloak, Google…), still invite-only.
- **Agents.** The platform is an MCP server with OAuth: connect Claude, ChatGPT or Cursor and let them use the tools your apps expose, such as "dither this image". Every app ships MCP tools as standard: `pnpm new-app` scaffolds a working `render` tool, and the build fails if an app has none (opt-out only with `"mcp": false` and a reason in `platform.json`). Image results come with a download link valid 24 h, and heavy renders can run as background jobs (`async: true`, up to 15 min).
- **Consistent interface.** The dashboard uses the same design language as the apps: dark canvas, floating panels, ⌘K search, and a "Your apps" button inside every app to get back.

## Getting started

Requirements: Node.js 22+, pnpm 10, a [Vercel](https://vercel.com) account and a [Turso](https://turso.tech) account.

You can ask your agent to do it (the `/setup-platform` skill walks through every step), or run:

```bash
pnpm install
pnpm platform:init --turso <db-name>   # creates the database, writes platform/.env.local, runs migrations
pnpm build:apps && pnpm dev            # http://localhost:3100
```

Open `http://localhost:3100/setup?token=<SETUP_TOKEN>` (the token is in `platform/.env.local`) and create the administrator account.

To try it locally without Turso, run `pnpm platform:init` with no options: it uses a local `file:local.db` database.

### Deploy

1. Create a Vercel project from this repository with **Root Directory = `platform`**.
2. Add the environment variables `DATABASE_URL`, `DATABASE_AUTH_TOKEN` and `SETUP_TOKEN` (values in `platform/.env.local`). Optionally set `NEXT_PUBLIC_PLATFORM_NAME` to change the name shown in the interface.
3. Deploy, then open `https://<your-domain>/setup?token=<SETUP_TOKEN>` to create the administrator.

Every deploy runs the database migrations and builds all the apps (`platform/vercel.json`).

### Self-hosting (Dokploy, Coolify, Docker)

The root `Dockerfile` builds every app and the platform in one image. Vercel doesn't use it.

1. Build from the repository root (build context = root). Use the private deploy repo, the one with the client apps in `apps/`.
2. Mount a volume on `/data`. The default database is the libSQL file `file:/data/super-toolcraft.db`; set `DATABASE_URL` (and `DATABASE_AUTH_TOKEN`) to use Turso instead.
3. Set `SETUP_TOKEN` and the other env vars on the container. `NEXT_PUBLIC_PLATFORM_NAME` is a **build arg**, baked into the bundle at build time.
4. Expose port `3100` (`PORT` to change it), deploy, then open `https://<your-domain>/setup?token=<SETUP_TOKEN>`.

```bash
docker build -t super-toolcraft --build-arg NEXT_PUBLIC_PLATFORM_NAME="Super Toolcraft" .
docker run -p 3100:3100 -v toolcraft-data:/data -e SETUP_TOKEN=<token> super-toolcraft
```

The container applies pending migrations at every start, before serving.

### Database migrations

Schema and migrations live in `platform/db/` (Drizzle): `schema.ts` and the SQL files in `platform/db/migrations/`. `platform/db/migrate.mjs` applies the pending ones; it reads `DATABASE_URL` (default `file:local.db`) and `DATABASE_AUTH_TOKEN`.

- **Locally:** `pnpm db:migrate` from the root (runs in `platform/` and loads `platform/.env.local`). `pnpm platform:init` runs it too.
- **Vercel:** every build runs `pnpm db:migrate` first; it fails if `DATABASE_URL` is missing.
- **Docker:** every container start runs `node db/migrate.mjs` from `platform/`, the same directory as the server, so a relative `file:` URL points both at the same database.
- **Changing the schema:** edit `platform/db/schema.ts`, then `pnpm --filter platform db:generate` to create the next migration, and commit it.


## Adding an app

Ask your agent, for example:

```text
Create an app for Acme that generates product labels from a CSV.
```

The `/new-app` skill:

1. scaffolds `apps/acme-labels` (from the neutral starter, or from one of the templates in `examples/`);
2. builds the app following the rules in its own `AGENTS.md`;
3. checks that it builds inside the platform and commits it.

Push, and after the deploy the app appears in the `acme` workspace, which is created automatically if it doesn't exist.

By hand, the same thing is:

```bash
pnpm new-app acme-labels --workspace acme --title "Label Studio" [--template <example>]
pnpm install
cd apps/acme-labels && pnpm dev
```

Each app declares its workspaces in `apps/<slug>/platform.json`:

```json
{ "title": "Label Studio", "description": "Product labels from a CSV.", "workspaces": ["acme"] }
```

Administrators can also add or remove deployed apps from a workspace in the dashboard (**Manage apps**).

## Inviting people

Open a workspace and click **Invite**. Choose the role (member or administrator) and optionally restrict the link to one email. Then copy the link, or the ready-made message, and send it however you like.

Invite links work once and expire after 7 days. If the person already has an account, they sign in and are added to the new workspace. Pending invites can be revoked from **Members**. From **People** you can promote administrators or disable accounts, which signs them out immediately.

## Agent presets

An app whose `tool/index.ts` exports `presets` gets three extra MCP tools, so agents can reuse a look or setup by name:

- `<slug>__save_preset { name, arguments?, app_settings? }`: `app_settings` is the JSON from the app's **Export Settings** button, so a setup tuned by hand becomes a preset; `arguments` override it. Saving an existing name (case-insensitive) replaces it.
- `<slug>__list_presets` and `<slug>__delete_preset { name }`.

Presets are **private to each user**, per app (table `app_presets`), up to 100 per user and app, 16 KB each. The app validates them with `normalize`, and its tools read them with `context.presets.get(name)`, usually via a `preset` argument; explicit arguments win. Details in [PLATFORM.md](PLATFORM.md#presets).

## Repository structure

| Path | What it is |
|---|---|
| `platform/` | Next.js host: login, setup, invites, dashboard, admin, and the protected `/a/<slug>/` route |
| `platform/db/` | Drizzle schema and migrations (Turso / libSQL) |
| `platform/lib/auth/` | Passwords (scrypt), sessions, SSO (OIDC), guards, rate limiting |
| `platform/lib/oauth/`, `platform/lib/mcp/` | OAuth 2.1 authorization server and the MCP endpoint for agents |
| `apps/<slug>/` | One standalone app per project, plus its `platform.json` and its `tool/` (MCP tools, required) |
| `scripts/` | `new-app`, `build-all`, `platform-init` |
| `starter/`, `examples/` | Templates new apps are created from (don't edit them directly) |
| `.claude/skills/` | `/new-app` and `/setup-platform` |
| `CLAUDE.md` | Rules for AI agents working on this repository |
| `PLATFORM.md` | Detailed technical guide |

## Commands

```bash
pnpm install              # Install all dependencies
pnpm platform:init        # First-time setup: database, env, migrations
pnpm dev                  # Start the platform on http://localhost:3100
pnpm new-app <slug> ...   # Create a new app in apps/<slug>
pnpm build:apps           # Build every app under /a/<slug>/
pnpm build                # Build all apps and the platform
pnpm db:migrate           # Apply database migrations
pnpm test                 # Script tests and platform tests
```

## FAQ

<details>
<summary>Do I need a new deployment for each client?</summary>

No. All apps share one Vercel project and one database. A new app is a new folder in `apps/`, and access is managed with workspaces and invites.

</details>

<details>
<summary>Can a client see another client's apps?</summary>

No. Members only see and open the apps of their workspaces. The app files are served by an authenticated route that checks the membership on every request.

</details>

<details>
<summary>Where is the app data stored?</summary>

In the user's browser (localStorage and IndexedDB), prefixed per app so different apps never mix. The database only stores accounts, workspaces, invites, sessions, the agents' presets, and tool outputs and jobs for 24 h (download links).

</details>

<details>
<summary>Can I work on an app without the platform?</summary>

Yes. Each app in `apps/` is a standalone project: `cd apps/<slug> && pnpm dev`.

</details>

## License

[MIT](LICENSE.md) © Pixel Point and Davide Ruggeri.

The app starter, the templates and the runtime inside every app come from [Toolcraft](https://github.com/pixel-point/toolcraft) by Pixel Point, under the MIT License. The platform layer (`platform/`, `scripts/`, skills) is by Davide Ruggeri, also under MIT. See [NOTICE.md](NOTICE.md) for what comes from where, including third-party components.
