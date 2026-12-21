// Runs one async MCP tool call (lib/mcp/jobs.ts) in a worker thread, so a long CPU render never
// blocks the platform's event loop and can be hard-stopped with worker.terminate().
// Plain ESM: loaded by path, not bundled by Next.
import { parentPort, workerData } from "node:worker_threads";

const { moduleUrl, toolName, args, user, budgetMs } = workerData;
const controller = new AbortController();
const pending = new Map();
let nextCall = 0;

function call(method, params) {
  const id = nextCall++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    parentPort.postMessage({ type: "call", id, method, params });
  });
}

parentPort.on("message", (message) => {
  if (message.type === "abort") controller.abort(new Error("The job ran out of time."));
  if (message.type === "reply") {
    const entry = pending.get(message.id);
    pending.delete(message.id);
    if (!entry) return;
    if (message.error) entry.reject(new Error(message.error));
    else entry.resolve(message.value);
  }
});

let lastProgress = 0;
const context = {
  mode: "async",
  budgetMs,
  signal: controller.signal,
  user,
  loadImage: (input, options) => call("loadImage", { input, options }),
  presets: { get: (name) => call("preset", { name }) },
  progress(fraction, message) {
    const now = Date.now();
    if (now - lastProgress < 500 && fraction < 1) return;
    lastProgress = now;
    parentPort.postMessage({ type: "progress", fraction: Number(fraction), message: typeof message === "string" ? message.slice(0, 200) : undefined });
  },
};

try {
  const mod = await import(moduleUrl);
  const tool = mod.tools?.find((candidate) => candidate.name === toolName);
  if (!tool) throw new Error(`Tool "${toolName}" not found.`);
  const result = await tool.run(args, context);
  const transfer = [];
  for (const item of result?.content ?? []) if (item?.type === "image" && item.image?.data?.buffer) transfer.push(item.image.data.buffer);
  parentPort.postMessage({ type: "done", result }, transfer.filter((buffer, index) => transfer.indexOf(buffer) === index && !(buffer instanceof SharedArrayBuffer)));
} catch (error) {
  parentPort.postMessage({ type: "error", message: error instanceof Error ? error.message : "The tool failed.", aborted: controller.signal.aborted });
}
