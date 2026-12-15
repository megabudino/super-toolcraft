import { PlugsConnectedIcon } from "@phosphor-icons/react/dist/ssr";
import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { AuthPanel } from "@/components/auth/auth-panel";
import { Avatar } from "@/components/ui/avatar";
import { buttonVariants } from "@/components/ui/button";
import { getCurrentUser } from "@/lib/auth/session";
import { PLATFORM_NAME } from "@/lib/brand";
import { cn } from "@/lib/cn";
import { AUTHORIZE_PARAMS, validateAuthorizationRequest } from "@/lib/oauth/authorize";
import { currentOrigin } from "@/lib/origin";

export const metadata: Metadata = { title: "Connect an agent" };
export const dynamic = "force-dynamic";

function describeRedirect(uri: string): string {
  const url = new URL(uri);
  return url.protocol === "http:" || url.protocol === "https:" ? url.host : `${url.protocol}//`;
}

export default async function AuthorizePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const params = new URLSearchParams();
  for (const key of AUTHORIZE_PARAMS) {
    const value = raw[key];
    if (typeof value === "string") params.set(key, value);
  }

  const user = await getCurrentUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(`/oauth/authorize?${params}`)}`);

  const result = await validateAuthorizationRequest(params, await currentOrigin());
  if (result.kind === "fatal") return <AuthPanel title="This connection request isn't valid" description={result.message} />;
  if (result.kind === "redirect") redirect(result.url);

  const { client, redirectUri } = result.request;
  return (
    <AuthPanel
      icon={
        <div className="bg-fill inline-flex size-9 items-center justify-center rounded-lg">
          <PlugsConnectedIcon weight="bold" className="size-4" />
        </div>
      }
      title={`Connect ${client.name}?`}
      description={
        <>
          <span className="text-[color:var(--foreground)]">{client.name}</span> wants to use the tools of the {PLATFORM_NAME} apps you can open, acting as you.
          It can't see your password or manage people and workspaces.
        </>
      }
      footer={<>After approving you'll be sent back to {describeRedirect(redirectUri)}. You can disconnect it at any time from Connected agents.</>}
    >
      <div className="bg-fill mb-4 flex items-center gap-2.5 rounded-lg p-2.5">
        <Avatar name={user.name} seed={user.id} src={user.avatar} size="md" />
        <div className="min-w-0 text-xs">
          <p className="truncate font-medium">{user.name}</p>
          <p className="text-dim truncate">{user.email}</p>
        </div>
      </div>
      <form method="post" action="/oauth/authorize/decision" className="grid grid-cols-2 gap-2">
        {[...params.entries()].map(([key, value]) => (
          <input key={key} type="hidden" name={key} value={value} />
        ))}
        <button type="submit" name="decision" value="deny" className={cn(buttonVariants({ variant: "outline", size: "lg" }))}>
          Cancel
        </button>
        <button type="submit" name="decision" value="approve" className={cn(buttonVariants({ size: "lg" }))}>
          Approve
        </button>
      </form>
    </AuthPanel>
  );
}
