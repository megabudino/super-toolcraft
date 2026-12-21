import { randomBytes } from "node:crypto";
import path from "node:path";
import { Worker } from "node:worker_threads";

import { and, eq, inArray } from "drizzle-orm";

import { db, schema } from "@/db/client";

import type { AppToolResult } from "./app-tool-contract";
import type { LoadedTool } from "./app-tools";
import { deleteExpired, fileTtlMs } from "./files";
import { loadImageInput } from "./images";
import { getPreset } from "./presets";
import { storeContent } from "./results";

/**
 * Async tool calls: `<app>__<tool> { …, async: true }` returns a job id at once; the tool runs in
 * a worker thread of this process with a budget of up to MCP_JOB_MAX_MINUTES (default 15) and the
 * agent polls `jobs__get`. State lives in the database (`mcp_jobs`), so any instance can answer
 * `jobs__get`; a job whose process died is reported as failed once its budget has passed.
 */

const JOB_WORKER = path.join(/*turbopackIgnore: true*/ process.cwd(), "lib/mcp/job-worker.mjs");
const STALE_GRACE_MS = 60_000;

function envNumber(name: string, fallback: number, min: number, max: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= min ? Math.min(value, max) : fallback;
}

export const jobMaxMs = () => envNumber("MCP_JOB_MAX_MINUTES", 15, 1, 120) * 60_000;
const concurrency = () => Math.floor(envNumber("MCP_JOB_CONCURRENCY", 2, 1, 32));
const perUserLimit = () => Math.floor(envNumber("MCP_JOB_PER_USER", 4, 1, 100));

export class JobError extends Error {}

export type JobUser = { id: string; email: string; name: string };
export type JobRow = typeof schema.mcpJobs.$inferSelect;

/** Budget of one job: the platform cap, lowered by the tool's own `async.maxMs`. */
export function budgetFor(entry: LoadedTool): number {
  const own = entry.tool.async?.maxMs;
  return typeof own === "number" && own > 0 ? Math.min(own, jobMaxMs()) : jobMaxMs();
}

// In-process queue: at most `concurrency()` workers at once, the rest wait in order.
let running = 0;
const queue: Array<() => void> = [];
function acquire(): Promise<void> {
  if (running < concurrency()) {
    running++;
    return Promise.resolve();
  }
  return new Promise((resolve) => queue.push(resolve));
}
function release() {
  const next = queue.shift();
  if (next) next();
  else running--;
}

export async function startJob(entry: LoadedTool, args: Record<string, unknown>, user: JobUser): Promise<{ job: JobRow; done: Promise<void> }> {
  if (!entry.moduleUrl) throw new JobError(`${entry.mcpName} can't run as a job: call it without async.`);
  await deleteExpired();
  const active = await db.query.mcpJobs.findMany({ where: and(eq(schema.mcpJobs.userId, user.id), inArray(schema.mcpJobs.status, ["queued", "running"])) });
  if (active.filter((job) => !isStale(job)).length >= perUserLimit()) throw new JobError(`You already have ${perUserLimit()} jobs running: wait for one with jobs__get.`);

  const maxMs = budgetFor(entry);
  const id = `job_${randomBytes(16).toString("base64url")}`;
  const [job] = await db
    .insert(schema.mcpJobs)
    .values({ id, userId: user.id, tool: entry.mcpName, status: "queued", maxMs, expiresAt: new Date(Date.now() + fileTtlMs()) })
    .returning();
  const done = execute(job, entry, args, user).catch((error) => console.error(`Job ${id} crashed`, error));
  return { job, done };
}

async function update(id: string, values: Partial<JobRow>) {
  await db.update(schema.mcpJobs).set(values).where(eq(schema.mcpJobs.id, id));
}

async function execute(job: JobRow, entry: LoadedTool, args: Record<string, unknown>, user: JobUser): Promise<void> {
  await acquire();
  try {
    await update(job.id, { status: "running", startedAt: new Date() });
    const outcome = await runInWorker(job, entry, args, user);
    if (outcome.ok) {
      const items = await storeContent(user.id, outcome.result.content ?? []);
      await update(job.id, { status: "succeeded", progress: 100, result: items, isError: outcome.result.isError ?? false, finishedAt: new Date() });
    } else {
      await update(job.id, { status: "failed", message: outcome.message, finishedAt: new Date() });
    }
  } catch (error) {
    await update(job.id, { status: "failed", message: error instanceof Error ? error.message : "The job failed.", finishedAt: new Date() }).catch(() => {});
  } finally {
    release();
  }
}

type Outcome = { ok: true; result: AppToolResult } | { ok: false; message: string };

function runInWorker(job: JobRow, entry: LoadedTool, args: Record<string, unknown>, user: JobUser): Promise<Outcome> {
  return new Promise((resolve) => {
    const worker = new Worker(JOB_WORKER, { workerData: { moduleUrl: entry.moduleUrl, toolName: entry.tool.name, args, user, budgetMs: job.maxMs } });
    const controller = new AbortController();
    let settled = false;
    const finish = (outcome: Outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(soft);
      clearTimeout(hard);
      controller.abort();
      void worker.terminate();
      resolve(outcome);
    };
    const minutes = Math.round(job.maxMs / 60_000);
    // Soft limit: abort the tool's signal; hard limit: kill the thread (CPU loops that never check it).
    const soft = setTimeout(() => {
      controller.abort();
      worker.postMessage({ type: "abort" });
    }, job.maxMs);
    const hard = setTimeout(() => finish({ ok: false, message: `The job took longer than ${minutes} min and was stopped.` }), job.maxMs + 5_000);

    let lastWrite = 0;
    worker.on("message", async (message) => {
      if (message.type === "progress") {
        const now = Date.now();
        if (now - lastWrite < 1_000) return;
        lastWrite = now;
        const fraction = Math.max(0, Math.min(1, Number(message.fraction) || 0));
        void update(job.id, { progress: Math.round(fraction * 100), ...(message.message ? { message: message.message } : {}) }).catch(() => {});
      } else if (message.type === "call") {
        try {
          const value =
            message.method === "loadImage"
              ? await loadImageInput(message.params.input, { ...message.params.options, signal: controller.signal })
              : await getPreset(user.id, entry.app.slug, message.params.name);
          worker.postMessage({ type: "reply", id: message.id, value });
        } catch (error) {
          worker.postMessage({ type: "reply", id: message.id, error: error instanceof Error ? error.message : "Failed." });
        }
      } else if (message.type === "done") {
        finish({ ok: true, result: message.result });
      } else if (message.type === "error") {
        finish({ ok: false, message: message.aborted ? `The job took longer than ${minutes} min and was stopped.` : message.message });
      }
    });
    worker.on("error", (error) => finish({ ok: false, message: error.message }));
    worker.on("exit", () => finish({ ok: false, message: "The job stopped unexpectedly." }));
  });
}

/** A queued/running job past its budget (+ grace) belongs to a process that died. */
function isStale(job: JobRow, now = Date.now()): boolean {
  const since = (job.startedAt ?? job.createdAt).getTime();
  const wait = job.startedAt ? job.maxMs : jobMaxMs() * 4;
  return (job.status === "running" || job.status === "queued") && now - since > wait + STALE_GRACE_MS;
}

export async function getJob(id: string, userId: string): Promise<JobRow | null> {
  const job = await db.query.mcpJobs.findFirst({ where: and(eq(schema.mcpJobs.id, id), eq(schema.mcpJobs.userId, userId)) });
  if (!job) return null;
  if (isStale(job)) {
    const values = { status: "failed" as const, message: "The job was interrupted (the server restarted or the instance stopped). Start it again.", finishedAt: new Date() };
    await update(job.id, values);
    return { ...job, ...values };
  }
  return job;
}
