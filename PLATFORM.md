# Platform: every app in one deployment

Technical guide for Super Toolcraft. A single host (`platform/`, Next.js on Vercel) serves every client app (`apps/<slug>/`) at `/a/<slug>/`, behind an invite-only login, and groups the apps into workspaces.

```
apps/<slug>/        standalone Toolcraft app (one per project) + platform.json
platform/           Next.js: login (password/SSO), setup, invites, admin, protected /a/<slug>/ route, /mcp + OAuth
scripts/            new-app.mjs · build-all.mjs · platform-init.mjs
starter/, examples/ templates for new apps (from upstream Toolcraft): never edit
```

## First-time setup

1. `pnpm install`
2. `pnpm platform:init --turso <db-name>`. This needs the `turso` CLI, already logged in. Without the CLI, use `--url … --token …`. For local testing only, plain `pnpm platform:init` is enough.
   The script writes `platform/.env.local` (`DATABASE_URL`, `DATABASE_AUTH_TOKEN`, a random `SETUP_TOKEN`) and applies the migrations.
3. Local test: `pnpm build:apps && pnpm dev`, then open `http://localhost:3100/setup?token=<SETUP_TOKEN>`.
4. Vercel:
   1. create a project from the GitHub repo with **Root Directory = `platform`**;
   2. add the three env vars;
   3. deploy. Every deploy runs the migrations and builds all the apps (see `platform/vercel.json`).
   Self-hosted instead (Dokploy, Coolify, plain Docker): build the root `Dockerfile` from the deploy repo (context = repo root). It builds every app and the platform; at start it runs the migrations and serves on port 3100. Mount a volume on `/data` (default `DATABASE_URL=file:/data/super-toolcraft.db`) or point `DATABASE_URL` at Turso. Set the env vars on the container; `NEXT_PUBLIC_PLATFORM_NAME` is a build arg.
5. Open `https://<domain>/setup?token=<SETUP_TOKEN>` and create the admin. From then on `/setup` returns 404.

The `/setup-platform` skill walks through these steps.

## Adding an app for a client

Write a prompt in the repo, for example *"create an app for Acme that does X"*. The `/new-app` skill:
1. runs `pnpm new-app acme-x --workspace acme`;
2. builds the app in `apps/acme-x` following its `AGENTS.md`, including its MCP tool in `tool/` (see "App tools");
3. checks that it integrates with the platform and commits.

After the push and the deploy, the app shows up in the `acme` workspace, which is created if it does not exist. To give the client access: open the workspace → **Invite** → copy the link (or the ready-made message) and send it to them.

It also works by hand:
```bash
pnpm new-app <slug> --workspace <ws> --title "Title" [--template neon-globe]
pnpm install
cd apps/<slug> && pnpm dev
```

`apps/<slug>/platform.json`:
```json
{ "title": "Acme Configurator", "description": "…", "workspaces": ["acme"] }
```
Assignments declared here are synced on every deploy and locked in **Manage apps**. Assignments added from there are kept separately.

Optional `apps/<slug>/cover.webp` (or `.png`, `.jpg`, `.avif`): the image on the app's card, in the command palette and in **Manage apps**. Without it the card gets a generated gradient. Use 16:9, about 800×450, showing the app's output at roughly 1:1 (a crop of the real app is ideal; shrinking a whole screenshot loses detail). It is served behind `/a/<slug>/`, so only people with access to the app can load it.

## Interface

The platform looks like the apps it hosts: same dark theme tokens (from `toolcraft/runtime/styles.css`), Inter, Phosphor icons, Base UI primitives and translucent floating panels on the dotted canvas.

- **Sidebar**: workspace switcher, the current workspace's Apps / Members / Settings, your other workspaces, Agents, and (for admins) People and Invite.
- **⌘K**: search apps, workspaces and actions from anywhere.
- **Apps**: cards with the app's cover (or a generated one); admins use **Manage apps** to toggle deployed apps for the workspace.
- **Workspace image**: admins upload it in the workspace's **Settings**. It is cropped to a square and re-encoded as a 256×256 WebP stored in the database, shown in the sidebar, ⌘K and invite pages, and served at `/w/<slug>/icon` to members and admins only.
- **Invites**: a dialog that creates the link and copies it, alone or with a ready-to-send message.
- **Inside an app**: a small "Your apps" pill (top left, collapses to an icon) takes you back to the last workspace.
- The name in the UI comes from `NEXT_PUBLIC_PLATFORM_NAME` (default "Super Toolcraft").

## Single sign-on (OIDC)

One generic OpenID Connect provider (Authentik, Keycloak, Pocket ID, Zitadel, Google Workspace, Entra ID…), configured with env vars only:

| Variable | |
|---|---|
| `OIDC_ISSUER` | Issuer URL (discovery at `<issuer>/.well-known/openid-configuration`). SSO is on when this and `OIDC_CLIENT_ID` are set. |
| `OIDC_CLIENT_ID` | Client ID. |
| `OIDC_CLIENT_SECRET` | Optional: leave empty for a public client (PKCE is always used). |
| `OIDC_TOKEN_AUTH_METHOD` | `client_secret_basic` (default) or `client_secret_post`. |
| `OIDC_PROVIDER_NAME` | Button label, "Continue with …" (default "SSO"). |
| `OIDC_ADMIN_GROUPS` | Optional, comma-separated, e.g. `staff`: members of these groups are administrators (see below). |
| `OIDC_GROUPS_CLAIM` | Claim with the groups (default `groups`). Zitadel: `urn:zitadel:iam:org:project:roles`. |
| `OIDC_EXTRA_SCOPES` | Scopes to request besides `openid email profile`, e.g. `groups` (Pocket ID). |
| `PASSWORD_LOGIN=false` | Hides and disables password sign-in (only when SSO is configured). `/setup` still uses a password. |
| `PLATFORM_URL` | Public URL, e.g. `https://apps.example.com`. Recommended in production: it fixes the redirect URI and the OAuth issuer instead of deriving them from the request host. |

At the provider register the redirect URI `<PLATFORM_URL>/auth/oidc/callback` and, for logout at the provider, the post-logout redirect URI `<PLATFORM_URL>/login`. The scopes are `openid email profile`.

SSO stays **invite-only**: the only accounts it creates on its own are for administrators (admin groups, below).
- **Sign-in**: the account is matched by provider subject (`user_identities`), or on first use by **verified** email, which links the identity. An unknown identity gets "access is by invitation only".
- **Invites**: the invite page shows **Continue with …**. It joins the existing account with that email, or creates one without a password. An invite restricted to an email only accepts that email from the provider.
- **Admin groups** (`OIDC_ADMIN_GROUPS`): the provider decides who is an administrator.
  - At every SSO sign-in the admin role follows the groups, both ways: removed from the group means no longer admin (workspaces are kept). An admin role set by hand in **People** is overwritten at that user's next SSO sign-in.
  - A group member without an account gets an administrator account at the first sign-in, with no invite. On an empty instance the login page offers SSO, so `/setup` isn't needed.
  - If the provider doesn't send the groups claim (in the ID token or userinfo), nobody's role changes and a warning is logged. Groups are compared case-insensitively, without a leading `/` (Keycloak group paths).
  - Disabled accounts stay disabled. Users who only sign in with a password are never synced.
  - Provider setup: Authentik sends `groups` by default; Keycloak needs a "Group Membership" mapper (claim `groups`, in the ID token); Pocket ID needs `OIDC_EXTRA_SCOPES=groups`; Entra ID sends group IDs, so list the IDs.
- **Profile image**: at every SSO sign-in the platform downloads the provider's `picture` claim (ID token or userinfo, `profile` scope), re-encodes it as a 128×128 WebP stored in the database and shows it instead of the initials. It is served at `/u/<id>/avatar` to signed-in users. If the picture is missing or can't be downloaded (it must be reachable from the server, without the user's cookies), the current image stays and a warning is logged.
- **Sign out** of an SSO session also ends it at the provider (RP-initiated logout with `id_token_hint`), when the provider supports it.

## Agents (MCP)

The platform is an MCP server at `<PLATFORM_URL>/mcp` (Streamable HTTP, stateless) and an OAuth 2.1 authorization server for it. You can add it as a custom connector in Claude, ChatGPT or Cursor, or with `claude mcp add --transport http <name> <PLATFORM_URL>/mcp` in Claude Code. The first time, the agent opens a consent page here, where the user signs in (password or SSO) and approves it.

- **What an agent can do**: call the tools of the apps the user can open, acting as that user (same rules as `/a/<slug>/`: admins see every app). It can't manage people, workspaces or invites.
- **Agents page** (sidebar → **Agents**): MCP URL, Claude Code command, available tools and connected agents, each with **Disconnect**.
- **OAuth**:
  - discovery: `/.well-known/oauth-protected-resource` (RFC 9728) and `/.well-known/oauth-authorization-server` (RFC 8414);
  - open dynamic client registration at `/oauth/register` (RFC 7591);
  - authorization code with mandatory PKCE S256, resource indicators (RFC 8707: tokens are bound to `/mcp`), `iss` in the response (RFC 9207);
  - redirect URIs: https, http on loopback (any port) or private-use schemes (`cursor://`), always exact match;
  - access tokens last 1 hour; refresh tokens rotate and last 30 days. A replayed refresh token or authorization code revokes the connection.
  - Revocation at `/oauth/revoke`.
- **Storage**: tokens and codes are stored hashed (sha256), like sessions. Disabling a user revokes their agents too.

## App tools

**Every app exposes its main output to agents as MCP tools**, for example "parameters in, transparent PNG out" or "image + parameters in, dithered image out". Tools run **on the server** (Node, no browser), so they reuse the app's pure logic, not its WebGL/canvas preview.

- **Required.** `validateApps` (run by `pnpm build:apps`) fails when an app has no `tool/index.ts` exporting `tools`, and the build fails when the bundle exports zero tools. An app that genuinely can't have one opts out in `platform.json`: `{ "mcp": false, "mcpReason": "…" }` (the reason is mandatory).
- **Scaffolded.** `pnpm new-app` copies `scripts/templates/tool/` into `apps/<slug>/tool/`: a working `render` tool (placeholder gradient PNG, size/colors/format arguments, `preset` support) with `presets`, and a `tool/AGENTS.md`. Replace `renderImage` with the CPU port of the app's renderer and add its real parameters. Templates that already ship `tool/index.ts` keep theirs.
- **Same look as the app.** If the app renders on the GPU, the tool ports the passes to the CPU and keeps the same output. Before shipping, render the same parameters in the app and through the tool and compare the tool's image with the app's export (size, colors, transparency).

```
apps/<slug>/tool/index.ts   export const tools: AppTool[]   (contract: platform/lib/mcp/app-tool-contract.ts)
```

- `pnpm build:apps` bundles it with esbuild into `platform/.app-tools/<slug>.mjs` (outside `.app-builds`, so it's never served at `/a/<slug>/`). The `@/` alias points to the app's `src/`.
- Each tool has a `name` (snake_case), a `description` written for agents, a JSON Schema `inputSchema` and `run(args, context)`. Over MCP it's called `<slug>__<name>`.
- `context.loadImage(value)` decodes image arguments: https URL (public hosts only, max 20 MB) or base64/data URI. A result can contain `text`, `json` and `image` (`RgbaImage` pixels, encoded by the platform as PNG or JPEG).
- Throw an `Error` with a clear message for invalid arguments: the agent receives it as a tool error.
- Keep the tool free of DOM, WebGL and Toolcraft runtime imports. If the app renders on the GPU, port the passes to the CPU while reusing the shared math. A minimal example is `platform/tests/fixtures/sample-app/tool/`. To draw vector output (paths, arcs, strokes) a tool can import `@napi-rs/canvas`, the platform's server-side canvas: it is left out of the bundle and resolved from `platform/node_modules`, so pin the platform's version in the app's devDependencies for types and use its 2D context like a browser one. It lives outside `src/`, so it doesn't touch the app's Toolcraft rules or protected files.
- Tool code runs inside the platform process with its privileges: it's repo code, reviewed like the platform. Limits: 50 seconds per normal call; async jobs below.

### Image downloads

Every `image` in a tool result is encoded once, saved in the database (`mcp_files`) and returned three ways: the inline `image` block, a `resource_link` and a text line with the URL, e.g. `https://<host>/mcp/files/<id>.png`. The link needs no login, so agents, `curl` and design tools (Paper) can download it: the id is 192 random bits and is the capability. Links expire after `MCP_FILE_TTL_HOURS` (default 24); expired files and jobs are deleted on the next write, no cron needed. Treat a link like the image itself: whoever has it can download it until it expires.

### Async jobs (long renders)

Any app tool accepts `async: true` (the platform adds it to every app tool's schema and strips it before `run`, unless the tool defines its own `async` argument). The call returns `{ job_id, status, budget_seconds }` at once; the agent polls `jobs__get { job_id, wait_seconds? }` (waits up to 40 s server-side) for `status` (`queued`/`running`/`succeeded`/`failed`), `progress` (0–100) and `message`, and on success the same content as a normal call, image links included.

- The job runs in a **worker thread** (`platform/lib/mcp/job-worker.mjs`), so a CPU-bound render never blocks the server and can be killed: `signal` aborts at the budget, the thread is terminated 5 s later.
- Budget: `MCP_JOB_MAX_MINUTES` (default 15, max 120), lowered per tool with `async: { maxMs }` on the `AppTool`. At most `MCP_JOB_CONCURRENCY` jobs run at once per server process (default 2, the rest queue) and `MCP_JOB_PER_USER` active jobs per user (default 4).
- In the tool: `context.mode` is `"sync"` or `"async"`, `context.budgetMs` is the time available; scale quality to it (e.g. full-resolution march and all passes in async mode, fewer samples in sync mode). Report progress with `context.progress(fraction, message?)`. `loadImage` and `presets.get` work the same (proxied to the main thread).
- Job state lives in `mcp_jobs`, so any instance can answer `jobs__get`. A job whose process died (restart, redeploy) is reported as failed once its budget has passed: start it again. Results are kept `MCP_FILE_TTL_HOURS`.
- Vercel: the job keeps the function alive with `after()`, so it is capped by the `/mcp` route's `maxDuration` (300 s, the Hobby maximum; raise it to 800 on Pro). Self-hosted (Docker) has no such cap.
- Agents can't upload local files over MCP: pass a public URL, or base64 for small images.

### Presets

An app can also export `presets: AppPresets` from `tool/index.ts`. The platform then stores named presets **per user and app** (table `app_presets`) and adds three tools:

- `<slug>__save_preset { name, arguments?, app_settings? }`: `app_settings` is the JSON downloaded with the app's **Export Settings** button, so a look tuned by hand in the app becomes a preset. `arguments` override it. Saving an existing name (case-insensitive) replaces it.
- `<slug>__list_presets` and `<slug>__delete_preset { name }`.

The app decides what a preset holds with `normalize({ arguments, appSettings })`, which validates and returns the canonical values (throw an `Error` to reject). Its tools read them with `context.presets.get(name)` and usually accept `preset: "<name>"`, with explicit arguments winning over the preset. Up to 100 presets per user and app, 16 KB each.

## Access model

- **Admin**: sees and manages everything. The first admin comes from `/setup`, the others from an "admin" invite.
- **Member**: sees only the apps of the workspaces they belong to. One person can be in several workspaces: if they get a second invite, they sign in and are added to the new workspace.
- **Invites**: single-use links, valid for 7 days, revocable. They can be restricted to one email. Only the sha256 of the token is stored in the database.
- **Sessions**: httpOnly cookie that lasts 30 days and is renewed with use. Disabling a user ends their sessions immediately.
- **Login**: rate-limited per email+IP and per IP. Passwords are hashed with scrypt. Optional SSO (see above).
- **Agents**: OAuth connections approved by a user, limited to that user's apps (see above).

## Technical details

- Each app's build (`vite build --base /a/<slug>/`) goes into `platform/.app-builds/<slug>/`, outside `public/`. The `/a/[slug]/[[...path]]` route serves it only after checking the session and the workspace membership.
- All apps share one domain. The platform injects a shim into `index.html` that prefixes `localStorage`/`sessionStorage` keys and IndexedDB database names with `app:<slug>:`, so two apps never overwrite each other's data, even when they come from the same template.
- Each app has its own `pnpm-lock.yaml` (`sharedWorkspaceLockfile: false`), as the Toolcraft scripts expect.
- Apps stay on the Toolcraft version they were created with (`toolcraft.cliVersion` in the root `package.json` sets the version for new apps). To upgrade an app: `npx @pixel-point/toolcraft@<new> create /tmp/x --template apps/<slug> --name <slug> --yes --no-install --no-skills`, then compare and replace.
- Apps from older Toolcraft versions (whose signed `src/router.tsx` has no `basepath`) would show "Not Found" under `/a/<slug>/`. `build-all` detects them and adds the basepath at build time with a Vite plugin (`scripts/legacy-router.mjs`), without touching the app's files.
- Vercel limit: 250 MB per function. The `/a` route includes every build, so keep an eye on the size of `platform/.app-builds` as the number of apps grows.
- App data stays in the user's browser, as in Toolcraft: the platform protects access, it does not sync state.
