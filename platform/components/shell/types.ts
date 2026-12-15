import type { AppEntry } from "@/lib/apps";

export type ShellUser = { id: string; name: string; email: string; isAdmin: boolean; avatar?: string | null };
export type ShellWorkspace = { id: string; slug: string; name: string; icon: string | null; apps: AppEntry[] };
