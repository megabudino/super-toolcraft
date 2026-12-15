# Self-hosted image (Dokploy, Coolify, plain Docker). Vercel doesn't use it: see platform/vercel.json.
# Build context is the repo root: the private deploy repo, which has the client apps in apps/.

FROM node:22-bookworm-slim AS build
RUN corepack enable
WORKDIR /repo
ENV NEXT_TELEMETRY_DISABLED=1
# Baked into the client bundle at build time.
ARG NEXT_PUBLIC_PLATFORM_NAME="Super Toolcraft"
ENV NEXT_PUBLIC_PLATFORM_NAME=$NEXT_PUBLIC_PLATFORM_NAME
COPY . .
RUN pnpm install --frozen-lockfile
# Builds every app into platform/.app-builds, bundles their MCP tools, then builds the platform.
RUN node scripts/build-all.mjs
# App sources and their dependencies are only needed for the build.
RUN rm -rf apps platform/.next/cache

FROM node:22-bookworm-slim
WORKDIR /repo
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3100
COPY --from=build /repo /repo
# Default database: a libSQL file on the /data volume. Set DATABASE_URL to use Turso instead.
ENV DATABASE_URL=file:/data/super-toolcraft.db
VOLUME /data
EXPOSE 3100
# Migrations run at every start (the volume isn't available at build time), from platform/ like the
# server, so a relative file: DATABASE_URL points both at the same database.
CMD ["sh", "-c", "cd platform && node db/migrate.mjs && exec node_modules/.bin/next start -H 0.0.0.0 -p \"$PORT\""]
