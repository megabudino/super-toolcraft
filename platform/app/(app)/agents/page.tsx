import { PlugsIcon } from "@phosphor-icons/react/dist/ssr";
import type { Metadata } from "next";

import { ConnectedAgentsPanel } from "@/components/agents/connected-agents-panel";
import { CopySnippet } from "@/components/copy-snippet";
import { EmptyState, PageHeader } from "@/components/page-header";
import { Panel, PanelHeader, PanelSeparator } from "@/components/ui/panel";
import { requireUser } from "@/lib/auth/guards";
import { PLATFORM_NAME } from "@/lib/brand";
import { listUserGrants } from "@/lib/oauth/grants";
import { mcpResource } from "@/lib/oauth/config";
import { toolsForUser } from "@/lib/mcp/server";
import { currentOrigin } from "@/lib/origin";
import { fromNow } from "@/lib/time";

export const metadata: Metadata = { title: "Agents" };
export const dynamic = "force-dynamic";

export default async function AgentsPage() {
  const user = await requireUser();
  const url = mcpResource(await currentOrigin());
  const [tools, grants] = await Promise.all([toolsForUser(user), listUserGrants(user.id)]);
  const serverName = PLATFORM_NAME.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "toolcraft";

  return (
    <>
      <PageHeader
        title="Agents"
        description={`Connect AI agents (Claude, Cursor, ChatGPT…) to ${PLATFORM_NAME} over MCP. They can use the tools of the apps you can open, acting as you; you approve each agent once.`}
      />

      <div className="grid gap-4">
        <Panel className="rise-in grid gap-3 p-4">
          <CopySnippet label="MCP server URL" value={url} />
          <CopySnippet label="Claude Code" value={`claude mcp add --transport http ${serverName} ${url}`} />
          <p className="text-faint text-xs leading-relaxed">
            In Claude, ChatGPT or Cursor add a custom connector with this URL. The first time, the agent opens a page here to sign in and approve it.
          </p>
        </Panel>

        <Panel className="rise-in overflow-hidden">
          <PanelHeader title={`Available tools · ${tools.length}`} />
          <PanelSeparator />
          {tools.length ? (
            <ul className="divide-y divide-[color:color-mix(in_oklab,var(--border)_6%,transparent)]">
              {tools.map(({ app, tool, mcpName }) => (
                <li key={mcpName} className="px-3 py-2.5">
                  <p className="flex flex-wrap items-baseline gap-x-2 text-[13px] font-medium">
                    {tool.title ?? tool.name}
                    <span className="text-faint text-xs font-normal">{app.title}</span>
                  </p>
                  <p className="text-faint mt-0.5 font-mono text-[11px]">{mcpName}</p>
                  <p className="text-dim mt-1 text-xs leading-relaxed">{tool.description}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-dim px-3 py-4 text-[13px]">None of your apps exposes tools yet.</p>
          )}
        </Panel>

        {grants.length ? (
          <ConnectedAgentsPanel
            agents={grants.map((grant) => ({
              id: grant.id,
              name: grant.clientName,
              connected: fromNow(grant.createdAt),
              lastUsed: grant.lastUsedAt ? fromNow(grant.lastUsedAt) : null,
            }))}
          />
        ) : (
          <EmptyState icon={<PlugsIcon />} title="No connected agents">
            Agents you approve show up here, and you can disconnect them at any time.
          </EmptyState>
        )}
      </div>
    </>
  );
}
