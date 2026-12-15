import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { AuthPanel, FormError } from "@/components/auth/auth-panel";
import { OrDivider, SsoButton, ssoErrorMessage } from "@/components/auth/sso";
import { getSsoButton, isPasswordLoginEnabled } from "@/lib/auth/oidc";
import { getCurrentUser } from "@/lib/auth/session";
import { hasAnyUser, safeNextPath } from "@/lib/auth/users";

import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const { next, error } = await searchParams;
  if (await getCurrentUser()) redirect(safeNextPath(next));

  if (!(await hasAnyUser())) {
    return (
      <AuthPanel
        title="This instance isn't set up yet"
        description={
          <>
            Open <code className="rounded bg-fill px-1 py-0.5 font-mono text-xs text-[color:var(--foreground)]">/setup?token=…</code> with the{" "}
            <code className="rounded bg-fill px-1 py-0.5 font-mono text-xs text-[color:var(--foreground)]">SETUP_TOKEN</code> from your environment to create the first administrator.
          </>
        }
      />
    );
  }

  const sso = getSsoButton();
  const passwordLogin = isPasswordLoginEnabled();
  const nextPath = safeNextPath(next);
  return (
    <AuthPanel title="Welcome back" description="Sign in to open your apps." footer="Access is by invitation only.">
      {sso ? (
        <div className="grid gap-3">
          <FormError message={ssoErrorMessage(error)} />
          <SsoButton label={sso.label} href={`/auth/oidc/start?next=${encodeURIComponent(nextPath)}`} primary={!passwordLogin} />
        </div>
      ) : null}
      {sso && passwordLogin ? <OrDivider /> : null}
      {passwordLogin ? <LoginForm next={nextPath} /> : null}
    </AuthPanel>
  );
}
