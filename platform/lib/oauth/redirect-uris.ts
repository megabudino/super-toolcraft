// Pure helpers (no DB): redirect URI rules for OAuth clients (RFC 6749, RFC 8252, OAuth 2.1).

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const FORBIDDEN_SCHEMES = new Set(["javascript:", "data:", "file:", "vbscript:", "blob:", "about:"]);

function isLoopback(url: URL): boolean {
  return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
}

/**
 * Allowed at registration: https URLs, http on loopback (native apps) and private-use
 * schemes like cursor:// or vscode://. No fragments, no credentials, no dangerous schemes.
 */
export function isAllowedRedirectUri(value: string): boolean {
  if (value.length > 2000) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.hash || url.username || url.password) return false;
  if (FORBIDDEN_SCHEMES.has(url.protocol)) return false;
  if (url.protocol === "https:") return Boolean(url.hostname);
  if (url.protocol === "http:") return isLoopback(url);
  return /^[a-z][a-z0-9+.-]*:$/.test(url.protocol);
}

/**
 * Exact string match against the registered URIs, except that loopback redirect URIs
 * may use any port (RFC 8252 §7.3): native clients pick a free port at runtime.
 */
export function matchesRegisteredRedirectUri(registered: string[], requested: string): boolean {
  if (registered.includes(requested)) return true;
  let target: URL;
  try {
    target = new URL(requested);
  } catch {
    return false;
  }
  if (!isLoopback(target)) return false;
  return registered.some((entry) => {
    try {
      const candidate = new URL(entry);
      return (
        isLoopback(candidate) &&
        candidate.hostname === target.hostname &&
        candidate.pathname === target.pathname &&
        candidate.search === target.search
      );
    } catch {
      return false;
    }
  });
}
