import * as client from "openid-client";

/**
 * Single generic OpenID Connect provider (Authentik, Keycloak, Pocket ID, Zitadel, Google…),
 * configured through env only. SSO signs in existing users (matched by provider subject, then
 * verified email) or redeems an invite. The only accounts it creates on its own are for members
 * of the admin groups (OIDC_ADMIN_GROUPS), whose admin role then follows the provider.
 */
export type SsoConfig = {
  issuer: string;
  clientId: string;
  clientSecret: string | undefined;
  tokenAuthMethod: "client_secret_basic" | "client_secret_post";
  label: string;
  /** Extra scopes after "openid email profile", e.g. "groups" for providers that need it. */
  extraScopes: string[];
  /** Members of any of these groups are administrators. Empty: no group sync. */
  adminGroups: string[];
  /** Claim that lists the groups (ID token or userinfo). */
  groupsClaim: string;
};

export const OIDC_COOKIE = "platform_oidc";
export const OIDC_COOKIE_MAX_AGE = 10 * 60;

export function getSsoConfig(): SsoConfig | null {
  const issuer = process.env.OIDC_ISSUER?.trim();
  const clientId = process.env.OIDC_CLIENT_ID?.trim();
  if (!issuer || !clientId) return null;
  return {
    issuer: issuer.replace(/\/+$/, ""),
    clientId,
    clientSecret: process.env.OIDC_CLIENT_SECRET?.trim() || undefined,
    tokenAuthMethod: process.env.OIDC_TOKEN_AUTH_METHOD === "client_secret_post" ? "client_secret_post" : "client_secret_basic",
    label: process.env.OIDC_PROVIDER_NAME?.trim() || "SSO",
    extraScopes: splitList(process.env.OIDC_EXTRA_SCOPES, /[\s,]+/),
    adminGroups: splitList(process.env.OIDC_ADMIN_GROUPS, /,/).map(normalizeGroup),
    groupsClaim: process.env.OIDC_GROUPS_CLAIM?.trim() || "groups",
  };
}

function splitList(value: string | undefined, separator: RegExp): string[] {
  return (value ?? "").split(separator).map((item) => item.trim()).filter(Boolean);
}

/** Keycloak's group mapper sends full paths ("/staff"): compare without the leading slash. */
function normalizeGroup(group: string): string {
  return group.trim().replace(/^\/+/, "").toLowerCase();
}

export function oidcScopes(config: SsoConfig): string {
  return [...new Set(["openid", "email", "profile", ...config.extraScopes])].join(" ");
}

/**
 * Reads the groups claim: an array of names, a single name, or an object keyed by name (Zitadel roles).
 * Null when the claim is missing, so a provider that doesn't send it never changes anyone's role.
 */
export function groupsFromClaims(claims: Record<string, unknown>, claim: string): string[] | null {
  const value = claims[claim];
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string").map(normalizeGroup);
  if (typeof value === "string") return [normalizeGroup(value)];
  if (value && typeof value === "object") return Object.keys(value).map(normalizeGroup);
  return null;
}

/** True/false when group sync is on and the provider sent the groups claim, otherwise null (leave the role alone). */
export function adminFromGroups(config: Pick<SsoConfig, "adminGroups">, groups: string[] | null): boolean | null {
  if (!config.adminGroups.length || !groups) return null;
  return groups.some((group) => config.adminGroups.includes(group));
}

/** Password login can be turned off with PASSWORD_LOGIN=false, but only when SSO is configured. */
export function isPasswordLoginEnabled(): boolean {
  return !(getSsoConfig() && process.env.PASSWORD_LOGIN?.trim().toLowerCase() === "false");
}

/** What the login and invite pages need to render the SSO button. */
export function getSsoButton(): { label: string } | null {
  const config = getSsoConfig();
  return config ? { label: config.label } : null;
}

let discovered: { key: string; promise: Promise<client.Configuration> } | undefined;

export function getOidcClient(config: SsoConfig): Promise<client.Configuration> {
  const key = `${config.issuer}|${config.clientId}|${config.tokenAuthMethod}|${config.clientSecret ? "secret" : "public"}`;
  if (discovered?.key !== key) {
    const auth = !config.clientSecret
      ? client.None()
      : config.tokenAuthMethod === "client_secret_post"
        ? client.ClientSecretPost(config.clientSecret)
        : client.ClientSecretBasic(config.clientSecret);
    const issuerUrl = new URL(config.issuer);
    const promise = client.discovery(issuerUrl, config.clientId, undefined, auth, {
      // Local providers (e.g. Keycloak on http://localhost) in development only.
      execute: issuerUrl.protocol === "http:" && process.env.NODE_ENV !== "production" ? [client.allowInsecureRequests] : [],
    });
    // A failed discovery is retried on the next login instead of being cached forever.
    promise.catch(() => {
      if (discovered?.promise === promise) discovered = undefined;
    });
    discovered = { key, promise };
  }
  return discovered.promise;
}

/** Login state kept in a short-lived httpOnly cookie between /auth/oidc/start and the callback. */
export type OidcLoginState = {
  state: string;
  nonce: string;
  codeVerifier: string;
  next: string;
  invite?: string;
};

export function encodeLoginState(value: OidcLoginState): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

export function decodeLoginState(value: string | undefined): OidcLoginState | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Partial<OidcLoginState>;
    if (typeof parsed.state !== "string" || typeof parsed.nonce !== "string" || typeof parsed.codeVerifier !== "string" || typeof parsed.next !== "string") {
      return null;
    }
    return {
      state: parsed.state,
      nonce: parsed.nonce,
      codeVerifier: parsed.codeVerifier,
      next: parsed.next,
      invite: typeof parsed.invite === "string" ? parsed.invite : undefined,
    };
  } catch {
    return null;
  }
}

export type SsoProfile = {
  issuer: string;
  subject: string;
  email: string;
  name: string;
  /** From OIDC_ADMIN_GROUPS: true/false when known, null or missing when group sync doesn't apply. */
  isAdmin?: boolean | null;
  /** The standard `picture` claim (profile scope): copied as the profile image at sign-in. */
  picture?: string;
};

/** Extracts the identity from validated ID token claims. Null when the email is missing or unverified. */
export function profileFromClaims(issuer: string, claims: Record<string, unknown>): SsoProfile | null {
  const subject = typeof claims.sub === "string" ? claims.sub : "";
  const email = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";
  const verified = claims.email_verified === true || claims.email_verified === "true";
  if (!subject || !email || !verified) return null;
  const name =
    (typeof claims.name === "string" && claims.name.trim()) ||
    [claims.given_name, claims.family_name].filter((part) => typeof part === "string" && part.trim()).join(" ") ||
    (typeof claims.preferred_username === "string" && claims.preferred_username.trim()) ||
    email.split("@")[0];
  const picture = typeof claims.picture === "string" && claims.picture.trim() ? claims.picture.trim() : undefined;
  return { issuer, subject, email, name: name.slice(0, 120), ...(picture ? { picture } : {}) };
}
