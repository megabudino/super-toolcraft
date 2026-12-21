import { sql } from "drizzle-orm";
import { blob, index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

const createdAt = () =>
  integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .default(sql`(unixepoch() * 1000)`);

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  // "" for accounts created through SSO: verifyPassword never matches it.
  passwordHash: text("password_hash").notNull(),
  isAdmin: integer("is_admin", { mode: "boolean" }).notNull().default(false),
  disabledAt: integer("disabled_at", { mode: "timestamp_ms" }),
  /** Set when the user has a profile image (user_avatars); versions its URL. */
  avatarUpdatedAt: integer("avatar_updated_at", { mode: "timestamp_ms" }),
  createdAt: createdAt(),
});

/** Profile image copied from the identity provider at SSO sign-in: a 128×128 WebP (lib/user-avatar.ts). Kept out of `users` so user queries stay small. */
export const userAvatars = sqliteTable("user_avatars", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  image: blob("image", { mode: "buffer" }).notNull(),
});

export const sessions = sqliteTable(
  "sessions",
  {
    // sha256(token) in hex: the raw token only lives in the cookie.
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    // Set for SSO sessions: used as id_token_hint for logout at the identity provider.
    oidcIdToken: text("oidc_id_token"),
    createdAt: createdAt(),
  },
  (table) => [index("sessions_user_idx").on(table.userId)],
);

/** Links an account to a subject at the OIDC identity provider (SSO never creates accounts on its own). */
export const userIdentities = sqliteTable(
  "user_identities",
  {
    issuer: text("issuer").notNull(),
    subject: text("subject").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    lastLoginAt: integer("last_login_at", { mode: "timestamp_ms" }),
    createdAt: createdAt(),
  },
  (table) => [primaryKey({ columns: [table.issuer, table.subject] }), index("identities_user_idx").on(table.userId)],
);

export const workspaces = sqliteTable("workspaces", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  /** Workspace image: a 256×256 WebP re-encoded by the platform (lib/workspace-icon.ts). */
  icon: blob("icon", { mode: "buffer" }),
  iconUpdatedAt: integer("icon_updated_at", { mode: "timestamp_ms" }),
  createdAt: createdAt(),
});

export const workspaceMembers = sqliteTable(
  "workspace_members",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.userId] }), index("members_user_idx").on(table.userId)],
);

export const workspaceApps = sqliteTable(
  "workspace_apps",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    appSlug: text("app_slug").notNull(),
    // "manifest" rows come from apps/<slug>/platform.json and are kept in sync on deploy;
    // "admin" rows are added from /admin.
    source: text("source", { enum: ["manifest", "admin"] }).notNull().default("admin"),
    createdAt: createdAt(),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.appSlug] }), index("apps_slug_idx").on(table.appSlug)],
);

export const invites = sqliteTable("invites", {
  id: text("id").primaryKey(),
  tokenHash: text("token_hash").notNull().unique(),
  workspaceId: text("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
  email: text("email"),
  isAdmin: integer("is_admin", { mode: "boolean" }).notNull().default(false),
  createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  usedAt: integer("used_at", { mode: "timestamp_ms" }),
  usedBy: text("used_by").references(() => users.id, { onDelete: "set null" }),
  revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
  createdAt: createdAt(),
});

export const loginAttempts = sqliteTable("login_attempts", {
  key: text("key").primaryKey(),
  count: integer("count").notNull(),
  windowStart: integer("window_start", { mode: "timestamp_ms" }).notNull(),
});

/** OAuth 2.1 clients (MCP agents), created through dynamic client registration. */
export const oauthClients = sqliteTable("oauth_clients", {
  id: text("id").primaryKey(),
  // sha256 of the secret; null for public clients (token_endpoint_auth_method "none").
  secretHash: text("secret_hash"),
  authMethod: text("auth_method", { enum: ["none", "client_secret_basic", "client_secret_post"] }).notNull(),
  name: text("name").notNull(),
  uri: text("uri"),
  redirectUris: text("redirect_uris", { mode: "json" }).$type<string[]>().notNull(),
  createdAt: createdAt(),
});

/** Single-use authorization codes (stored hashed, short-lived). */
export const oauthCodes = sqliteTable("oauth_codes", {
  id: text("id").primaryKey(),
  clientId: text("client_id")
    .notNull()
    .references(() => oauthClients.id, { onDelete: "cascade" }),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  redirectUri: text("redirect_uri").notNull(),
  codeChallenge: text("code_challenge").notNull(),
  scope: text("scope").notNull(),
  resource: text("resource").notNull(),
  // Set when the code is exchanged; reusing it revokes the grant it produced.
  grantId: text("grant_id"),
  usedAt: integer("used_at", { mode: "timestamp_ms" }),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  createdAt: createdAt(),
});

/**
 * One row per authorized agent connection. Holds the current access/refresh token pair
 * (hashed); refresh tokens rotate and a replayed old one revokes the whole grant.
 */
export const oauthGrants = sqliteTable(
  "oauth_grants",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClients.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    scope: text("scope").notNull(),
    resource: text("resource").notNull(),
    accessTokenHash: text("access_token_hash").notNull().unique(),
    accessExpiresAt: integer("access_expires_at", { mode: "timestamp_ms" }).notNull(),
    refreshTokenHash: text("refresh_token_hash").notNull().unique(),
    previousRefreshTokenHash: text("previous_refresh_token_hash"),
    refreshExpiresAt: integer("refresh_expires_at", { mode: "timestamp_ms" }).notNull(),
    lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
    createdAt: createdAt(),
  },
  (table) => [index("grants_user_idx").on(table.userId), index("grants_previous_refresh_idx").on(table.previousRefreshTokenHash)],
);

export const meta = sqliteTable("meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export type User = typeof users.$inferSelect;
export type Workspace = typeof workspaces.$inferSelect;
export type OAuthClient = typeof oauthClients.$inferSelect;

/** Named presets of an app's MCP tools, per user (lib/mcp/presets.ts). `values` is the app's canonical JSON. */
export const appPresets = sqliteTable(
  "app_presets",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    appSlug: text("app_slug").notNull(),
    name: text("name").notNull(),
    values: text("values", { mode: "json" }).notNull().$type<Record<string, unknown>>(),
    createdAt: createdAt(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (table) => [primaryKey({ columns: [table.userId, table.appSlug, table.name] })],
);

/**
 * Files produced by MCP tools (lib/mcp/files.ts), served without login at /mcp/files/<id>.<ext>:
 * the 192-bit random id is the capability, and the row expires (MCP_FILE_TTL_HOURS, default 24).
 */
export const mcpFiles = sqliteTable(
  "mcp_files",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    mimeType: text("mime_type").notNull(),
    data: blob("data", { mode: "buffer" }).notNull(),
    createdAt: createdAt(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("mcp_files_expires_idx").on(table.expiresAt)],
);

/** Async MCP tool calls (lib/mcp/jobs.ts). `result` holds text and file references, never pixels. */
export const mcpJobs = sqliteTable(
  "mcp_jobs",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tool: text("tool").notNull(),
    status: text("status", { enum: ["queued", "running", "succeeded", "failed"] }).notNull(),
    progress: integer("progress"),
    message: text("message"),
    result: text("result", { mode: "json" }).$type<unknown>(),
    isError: integer("is_error", { mode: "boolean" }).notNull().default(false),
    maxMs: integer("max_ms").notNull(),
    createdAt: createdAt(),
    startedAt: integer("started_at", { mode: "timestamp_ms" }),
    finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("mcp_jobs_user_idx").on(table.userId, table.status), index("mcp_jobs_expires_idx").on(table.expiresAt)],
);
