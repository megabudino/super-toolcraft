import * as client from "openid-client";

/**
 * Single generic OpenID Connect provider (Authentik, Keycloak, Pocket ID, Zitadel, Google…),
 * configured through env only. SSO never creates accounts by itself: it signs in existing
 * users (matched by provider subject, then verified email) or redeems an invite.
 */
export type SsoConfig = {
  issuer: string;
  clientId: string;
  clientSecret: string | undefined;
  tokenAuthMethod: "client_secret_basic" | "client_secret_post";
  label: string;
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
  };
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

export type SsoProfile = { issuer: string; subject: string; email: string; name: string };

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
  return { issuer, subject, email, name: name.slice(0, 120) };
}
