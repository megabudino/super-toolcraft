"use client";

import { PlugsConnectedIcon } from "@phosphor-icons/react";

import { disconnectAgent } from "@/app/(app)/actions";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { Panel, PanelHeader, PanelSeparator } from "@/components/ui/panel";
import { toast } from "@/components/ui/toaster";

type Agent = { id: string; name: string; connected: string; lastUsed: string | null };

export function ConnectedAgentsPanel({ agents }: { agents: Agent[] }) {
  const confirm = useConfirm();
  return (
    <Panel className="rise-in overflow-hidden">
      <PanelHeader title={`Connected agents · ${agents.length}`} />
      <PanelSeparator />
      <ul className="divide-y divide-[color:color-mix(in_oklab,var(--border)_6%,transparent)]">
        {agents.map((agent) => (
          <li key={agent.id} className="flex min-h-13 items-center gap-3 px-3 py-2">
            <span className="bg-fill text-dim inline-flex size-6 shrink-0 items-center justify-center rounded-md">
              <PlugsConnectedIcon className="size-3.5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-medium">{agent.name}</p>
              <p className="text-faint truncate text-xs">
                Connected {agent.connected}
                {agent.lastUsed ? ` · last used ${agent.lastUsed}` : ""}
              </p>
            </div>
            <Button
              variant="ghost-muted"
              size="sm"
              onClick={() =>
                confirm({
                  title: `Disconnect ${agent.name}?`,
                  description: "Its tokens stop working immediately. To use it again, connect and approve it again.",
                  confirmLabel: "Disconnect",
                  destructive: true,
                  onConfirm: async () => {
                    const result = await disconnectAgent({ grantId: agent.id });
                    if (result.ok) toast.success(`${agent.name} disconnected`);
                    else toast.error(result.error);
                  },
                })
              }
            >
              Disconnect
            </Button>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
