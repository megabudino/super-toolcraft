import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { ensureManifestSynced, listWorkspacesForUser } from "@/lib/apps";
import type { SessionUser } from "@/lib/auth/session";
import { PLATFORM_NAME } from "@/lib/brand";

import type { AppToolContent } from "./app-tool-contract";
import { listAllTools, type LoadedTool } from "./app-tools";
import { encodeImage, ImageInputError, loadImageInput } from "./images";
import { getPreset, PresetError } from "./presets";

export const TOOL_TIMEOUT_MS = 50_000;

/** Tools of the apps this user can open (same rule as /a/<slug>/: admins see every app). */
export async function toolsForUser(user: SessionUser): Promise<LoadedTool[]> {
  await ensureManifestSynced();
  const tools = await listAllTools();
  if (user.isAdmin) return tools;
  const allowed = new Set((await listWorkspacesForUser(user)).flatMap((workspace) => workspace.apps.map((app) => app.slug)));
  return tools.filter((entry) => allowed.has(entry.app.slug));
}

async function toMcpContent(content: AppToolContent[]): Promise<CallToolResult["content"]> {
  return Promise.all(
    content.map(async (item) => {
      if (item.type === "text") return { type: "text" as const, text: item.text };
      if (item.type === "json") return { type: "text" as const, text: JSON.stringify(item.value, null, 2) };
      const { data, mimeType } = await encodeImage(item.image, item.format, item.quality);
      return { type: "image" as const, data, mimeType };
    }),
  );
}

function toolError(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

/** One stateless MCP server per request, bound to the authenticated user. */
export function createMcpServer(user: SessionUser): Server {
  const server = new Server(
    { name: "super-toolcraft", title: PLATFORM_NAME, version: "1.0.0" },
    {
      capabilities: { tools: {} },
      instructions: `Tools of the ${PLATFORM_NAME} apps available to ${user.name}. Each tool is named <app>__<tool>. Image inputs accept an https URL, a data URI or base64; image outputs are returned as image content. Apps with presets have <app>__save_preset / list_presets / delete_preset, and their tools accept preset: "<name>".`,
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const tools = await toolsForUser(user);
    return {
      tools: tools.map(({ app, tool, mcpName }) => ({
        name: mcpName,
        title: tool.title ? `${app.title}: ${tool.title}` : app.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        ...(tool.annotations ? { annotations: tool.annotations } : {}),
      })),
    };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request, extra): Promise<CallToolResult> => {
    const entry = (await toolsForUser(user)).find((candidate) => candidate.mcpName === request.params.name);
    if (!entry) return toolError(`Unknown tool "${request.params.name}", or you don't have access to its app.`);

    const signal = AbortSignal.any([extra.signal, AbortSignal.timeout(TOOL_TIMEOUT_MS)]);
    try {
      const result = await entry.tool.run(request.params.arguments ?? {}, {
        signal,
        user: { id: user.id, email: user.email, name: user.name },
        loadImage: (input, options) => loadImageInput(input, { ...options, signal }),
        presets: { get: (name) => getPreset(user.id, entry.app.slug, name) },
      });
      return { isError: result.isError ?? false, content: await toMcpContent(result.content) };
    } catch (error) {
      if (signal.aborted) return toolError("The tool took too long and was stopped.");
      // Tools throw plain Errors for invalid arguments: report them to the agent, log only a line.
      const message = error instanceof Error ? error.message : "The tool failed.";
      if (!(error instanceof ImageInputError || error instanceof PresetError)) console.warn(`Tool ${entry.mcpName} failed: ${message}`);
      return toolError(message);
    }
  });

  return server;
}
