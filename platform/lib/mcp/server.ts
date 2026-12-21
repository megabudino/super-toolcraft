import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { ensureManifestSynced, listWorkspacesForUser } from "@/lib/apps";
import type { SessionUser } from "@/lib/auth/session";
import { PLATFORM_NAME } from "@/lib/brand";

import { after } from "next/server";

import type { JsonSchema } from "./app-tool-contract";
import { listAllTools, type LoadedTool } from "./app-tools";
import { ImageInputError, loadImageInput } from "./images";
import { getJob, JobError, startJob, type JobRow } from "./jobs";
import { getPreset, PresetError } from "./presets";
import { renderContent, storeContent, type StoredItem } from "./results";

export const TOOL_TIMEOUT_MS = 50_000;

export const JOBS_GET = "jobs__get";
const MAX_WAIT_SECONDS = 40;

/** App tools accept `async: true` on top of their own arguments (stripped before run). */
function withAsyncArgument(schema: JsonSchema): JsonSchema {
  if ("async" in (schema.properties ?? {})) return schema;
  return {
    ...schema,
    properties: {
      ...schema.properties,
      async: { type: "boolean", description: "Run as a background job without the 50 s limit (full quality for heavy renders): returns a job id at once; poll jobs__get for progress and the result." },
    },
  };
}

const jobsGetTool = {
  name: JOBS_GET,
  title: "Job status",
  description: "Status, progress and (when finished) the result of a job started by calling an app tool with async: true. Pass wait_seconds to wait up to 40 s for it to finish before answering.",
  inputSchema: {
    type: "object" as const,
    properties: { job_id: { type: "string" }, wait_seconds: { type: "number", minimum: 0, maximum: MAX_WAIT_SECONDS } },
    required: ["job_id"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

function runInBackground(promise: Promise<void>) {
  // Vercel: keeps the function alive until the job ends (capped by the route's maxDuration).
  // Outside a request scope (tests, scripts) `after` throws and the promise simply keeps running.
  try {
    after(() => promise);
  } catch {
    void promise;
  }
}

async function jobContent(job: JobRow, origin: string): Promise<CallToolResult> {
  const status = { job_id: job.id, tool: job.tool, status: job.status, progress: job.progress ?? 0, message: job.message ?? undefined, created_at: job.createdAt.toISOString(), finished_at: job.finishedAt?.toISOString() };
  if (job.status === "succeeded") {
    return { isError: job.isError, content: [{ type: "text", text: JSON.stringify(status) }, ...(await renderContent((job.result as StoredItem[]) ?? [], origin))] };
  }
  if (job.status === "failed") return { isError: true, content: [{ type: "text", text: JSON.stringify(status) }] };
  return {
    isError: false,
    content: [
      { type: "text", text: JSON.stringify(status) },
      { type: "text", text: `Not finished yet: call ${JOBS_GET} again (wait_seconds up to ${MAX_WAIT_SECONDS}).` },
    ],
  };
}

/** Tools of the apps this user can open (same rule as /a/<slug>/: admins see every app). */
export async function toolsForUser(user: SessionUser): Promise<LoadedTool[]> {
  await ensureManifestSynced();
  const tools = await listAllTools();
  if (user.isAdmin) return tools;
  const allowed = new Set((await listWorkspacesForUser(user)).flatMap((workspace) => workspace.apps.map((app) => app.slug)));
  return tools.filter((entry) => allowed.has(entry.app.slug));
}

function toolError(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

/** One stateless MCP server per request, bound to the authenticated user. */
export function createMcpServer(user: SessionUser, origin: string): Server {
  const server = new Server(
    { name: "super-toolcraft", title: PLATFORM_NAME, version: "1.0.0" },
    {
      capabilities: { tools: {} },
      instructions: `Tools of the ${PLATFORM_NAME} apps available to ${user.name}. Each tool is named <app>__<tool>. Image inputs accept an https URL, a data URI or base64; image outputs are returned as image content plus a download URL (resource_link and text, no login, valid 24 h). Any app tool accepts async: true to run as a background job without the 50 s limit; poll jobs__get { job_id, wait_seconds }. Apps with presets have <app>__save_preset / list_presets / delete_preset, and their tools accept preset: "<name>".`,
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const tools = await toolsForUser(user);
    return {
      tools: [
        jobsGetTool,
        ...tools.map(({ app, tool, mcpName, moduleUrl }) => ({
          name: mcpName,
          title: tool.title ? `${app.title}: ${tool.title}` : app.title,
          description: tool.description,
          inputSchema: moduleUrl ? withAsyncArgument(tool.inputSchema) : tool.inputSchema,
          ...(tool.annotations ? { annotations: tool.annotations } : {}),
        })),
      ],
    };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request, extra): Promise<CallToolResult> => {
    const args = { ...(request.params.arguments ?? {}) } as Record<string, unknown>;
    if (request.params.name === JOBS_GET) {
      const id = typeof args.job_id === "string" ? args.job_id.trim() : "";
      const waitMs = Math.max(0, Math.min(MAX_WAIT_SECONDS, Number(args.wait_seconds) || 0)) * 1000;
      const deadline = Date.now() + waitMs;
      let job = id ? await getJob(id, user.id) : null;
      while (job && (job.status === "queued" || job.status === "running") && Date.now() < deadline && !extra.signal.aborted) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        job = await getJob(id, user.id);
      }
      return job ? jobContent(job, origin) : toolError(`No job "${id}" (jobs and their results are kept for 24 h).`);
    }

    const entry = (await toolsForUser(user)).find((candidate) => candidate.mcpName === request.params.name);
    if (!entry) return toolError(`Unknown tool "${request.params.name}", or you don't have access to its app.`);

    const sessionUser = { id: user.id, email: user.email, name: user.name };
    const asyncMode = entry.moduleUrl !== null && args.async === true && !("async" in (entry.tool.inputSchema.properties ?? {}));
    if (entry.moduleUrl !== null && !("async" in (entry.tool.inputSchema.properties ?? {}))) delete args.async;
    if (asyncMode) {
      try {
        const { job, done } = await startJob(entry, args, sessionUser);
        runInBackground(done);
        return {
          isError: false,
          content: [
            { type: "text", text: JSON.stringify({ job_id: job.id, status: job.status, budget_seconds: Math.round(job.maxMs / 1000) }) },
            { type: "text", text: `Started. Call ${JOBS_GET} { "job_id": "${job.id}", "wait_seconds": ${MAX_WAIT_SECONDS} } until status is "succeeded" or "failed".` },
          ],
        };
      } catch (error) {
        return toolError(error instanceof JobError ? error.message : "Could not start the job.");
      }
    }

    const signal = AbortSignal.any([extra.signal, AbortSignal.timeout(TOOL_TIMEOUT_MS)]);
    try {
      const result = await entry.tool.run(args, {
        signal,
        mode: "sync",
        budgetMs: TOOL_TIMEOUT_MS,
        progress: () => {},
        user: sessionUser,
        loadImage: (input, options) => loadImageInput(input, { ...options, signal }),
        presets: { get: (name) => getPreset(user.id, entry.app.slug, name) },
      });
      return { isError: result.isError ?? false, content: await renderContent(await storeContent(user.id, result.content), origin) };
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
