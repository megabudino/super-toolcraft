# Super Toolcraft

**One deployment that hosts every client app**, behind invite-only auth with workspaces. It started as a fork of `pixel-point/toolcraft` (remote `upstream`) but is its own project now and is never merged back: only `starter/` and `examples/` still come from upstream.

## Repo map

| Path | Owner | Notes |
|---|---|---|
| `starter/`, `examples/*` | upstream (Toolcraft CLI syncs) | **Never edit.** They are templates for new apps and get rewritten by `chore: sync Toolcraft CLI …` commits. |
| `apps/<slug>/` | us | One Toolcraft app per client project. Standalone Vite app + `platform.json`. Empty in this public repo: client apps live in the private deploy repo (see Git). |
| `platform/` | us | Next.js host: auth (Turso/libSQL + Drizzle), workspaces, admin, serves app builds at `/a/<slug>/`. |
| `scripts/` (root) | us | `new-app.mjs`, `build-all.mjs`, `platform-init.mjs`, shared `platform-lib.mjs`. |
| `README.md`, `PLATFORM.md` | us | Product overview and technical guide. They describe this project, not Toolcraft. |
| `LICENSE.md`, `NOTICE.md` | us | Keep both copyright lines (Pixel Point and Davide Ruggeri) and never remove `LICENSE.md`/`NOTICE.md` from apps. |

## Creating a client app

Use the `/new-app` skill (`.claude/skills/new-app/SKILL.md`). A request like "create an app for Acme that does X" means: scaffold with `pnpm new-app`, build the product inside `apps/<slug>`, verify, commit.

Never scaffold by copying `starter/` by hand: `src/app/app-identity.ts` and other files are hash-protected by the signed manifest in `src/toolcraft/.toolcraft-manifest.json`; only the pinned Toolcraft CLI (invoked by `scripts/new-app.mjs`, version in root `package.json` → `toolcraft.cliVersion`) produces a valid app.

## Working inside an app

- `cd apps/<slug>` and follow **that app's `AGENTS.md`** (read it and `docs/toolcraft/workflow.md` before editing). Its rules on protected files, verification tiers and product-owned files all apply.
- Dev server: `pnpm dev` inside the app (standalone, as upstream intends). The platform is not needed to develop an app.
- `apps/<slug>/platform.json` is ours: `{ "title", "description", "workspaces": ["<workspace-slug>"] }`. Declared workspaces are created automatically and the app is assigned to them on the next deploy.
- **MCP tools are required.** Every app has `apps/<slug>/tool/index.ts` exporting `tools: AppTool[]` with at least one tool that returns the app's main output (e.g. a transparent PNG), plus `presets` when it fits (contract in `platform/lib/mcp/app-tool-contract.ts`, guide in `PLATFORM.md` → "App tools", rules in `apps/<slug>/tool/AGENTS.md`). `pnpm new-app` scaffolds a working `render` tool: replace its placeholder with a CPU port of the app's pure logic. It lives outside `src/`, runs on Node (no DOM/WebGL/Toolcraft runtime imports); if the app renders on the GPU, port the passes to the CPU keeping the same look, and check the tool's output against the app's export. Read `context.mode`/`context.budgetMs`: in async jobs (`async: true`, up to 15 min) render at full quality and report `context.progress`; image links and jobs are handled by the platform. `pnpm build:apps` fails without it; the only exception is `"mcp": false` with a `"mcpReason"` in `platform.json`.
- Storage is namespaced per slug by the platform (`app:<slug>:` prefix injected into `index.html`), so apps never need to change persistence code.

## Platform

- Local: `pnpm install`, `pnpm platform:init` (writes `platform/.env.local`, runs migrations), `pnpm build:apps`, `pnpm dev` → http://localhost:3100.
- Tests: `pnpm test` (root script tests + `platform` vitest). Typecheck: `pnpm --filter platform typecheck`.
- Schema changes: edit `platform/db/schema.ts`, then `pnpm --filter platform db:generate --name <change>`; migrations run on every deploy.
- Auth code (`platform/lib/auth/**`, `platform/lib/oauth/**`, `platform/lib/mcp/**`, `platform/proxy.ts`, `platform/app/a/**`, `platform/app/mcp/**`, `platform/app/oauth/**`, `platform/app/auth/**`, `platform/app/.well-known/**`, `platform/app/(auth)/**`) is security-sensitive: change it only when explicitly asked, and keep the tests in `platform/tests/` passing.
- UI: keep it consistent with the Toolcraft apps. Tokens in `platform/app/globals.css` mirror `starter/src/toolcraft/runtime/styles.css` (dark theme); primitives in `platform/components/ui/` mirror `toolcraft/ui` (button variants, input, panel surface, dialog, menu, switch). Reuse them instead of new styles; don't import from `apps/` or `starter/`.
- There is intentionally **no sign-up route**. Accounts come from `/setup` (first admin, needs `SETUP_TOKEN`) or invite links created from a workspace (**Invite**) or from **People**.

## Git

- Work on a branch; the user pushes and deploys.
- This repo is public and holds only the platform. Client apps and the deployment live in a private repo (`super-toolcraft-private`, local `~/Documents/super-toolcraft-private`) that adds `apps/<slug>/` on top of this one and pulls it as the `public` remote (`git pull public main`). Develop the platform here, apps there; never commit a client app here.
- Merge platform PRs with a merge commit or fast-forward, not a squash, so the private repo can keep pulling without conflicts.
- Upstream sync (optional, only to refresh the templates): `git fetch upstream && git merge upstream/main`. Take theirs for `starter/` and `examples/`; keep ours for everything else (`README.md`, root files, `platform/`, `apps/`, `scripts/`).
