import { SignInIcon } from "@phosphor-icons/react/dist/ssr";

import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/cn";

/** Plain link (not next/link): it leaves the app for the identity provider. */
export function SsoButton({ label, href, primary = false }: { label: string; href: string; primary?: boolean }) {
  return (
    <a href={href} className={cn(buttonVariants({ variant: primary ? "default" : "outline", size: "lg" }), "w-full")}>
      <SignInIcon weight="bold" />
      Continue with {label}
    </a>
  );
}

export function OrDivider() {
  return (
    <div className="text-faint my-4 flex items-center gap-3 text-[11px] tracking-wide uppercase">
      <span className="bg-fill h-px flex-1" />
      or
      <span className="bg-fill h-px flex-1" />
    </div>
  );
}

const SSO_ERRORS: Record<string, string> = {
  sso_unavailable: "Single sign-on is unavailable right now. Try again in a moment.",
  sso_expired: "The sign-in took too long or was interrupted. Try again.",
  sso_failed: "Single sign-on failed. Try again.",
  sso_email: "Your identity provider didn't share a verified email address.",
  no_account: "There's no account for this identity. Access is by invitation only: ask an administrator for an invite.",
  disabled: "This account is disabled.",
  invite_invalid: "This invite is invalid or has expired.",
  invite_email: "This invite is for a different email than the one your identity provider returned.",
  rate_limited: "Too many attempts. Try again in a few minutes.",
};

export function ssoErrorMessage(code: string | undefined): string | undefined {
  return code ? (SSO_ERRORS[code] ?? SSO_ERRORS.sso_failed) : undefined;
}
