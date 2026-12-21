# tool/ — MCP tools (required)

Every Super Toolcraft app exposes its main output to agents over MCP. This folder is owned by the platform, not by Toolcraft: the app's `AGENTS.md` and protected-file rules don't apply here.

- `index.ts` exports `tools: AppTool[]` (at least one) and, if it fits, `presets`. Contract: `platform/lib/mcp/app-tool-contract.ts`; guide: `PLATFORM.md` → "App tools".
- The scaffold `render` tool draws a placeholder gradient. Replace `renderImage` with a CPU port of the app's pure render logic (reuse `@/...` modules), and add the app's real parameters to the schema and presets.
- Node only: no DOM, WebGL or Toolcraft runtime imports. If the app renders on the GPU, port the passes to the CPU keeping the same look. For vector output use `@napi-rs/canvas`.
- Verify: render the same parameters in the app and through the tool, and compare the tool's image with the app's export (same size, visually identical; transparent PNG where the app exports one).
- `pnpm build:apps` fails if this file is missing or exports no tools. Only an app that truly can't have one may opt out in `platform.json`: `"mcp": false, "mcpReason": "<why>"`.
- Heavy renders: agents can call any tool with `async: true` (background job, polled with `jobs__get`, up to 15 min). Read `context.mode` / `context.budgetMs` and render at full quality in async mode (more samples, all passes, no upscale); keep sync calls under 50 s. Call `context.progress(fraction, message)` in long loops. Set `async: { maxMs }` on the tool to cap its job budget.
- Image outputs get a download link automatically (`/mcp/files/<id>.png`, 24 h): return pixels, the platform does the rest.
