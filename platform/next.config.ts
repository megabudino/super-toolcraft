import path from "node:path";
import type { NextConfig } from "next";

const repoRoot = path.join(import.meta.dirname, "..");

const nextConfig: NextConfig = {
  outputFileTracingRoot: repoRoot,
  turbopack: { root: repoRoot },
  // App builds are served by an authenticated route handler, never from public/.
  // App tool modules (apps/<slug>/tool) are bundled into .app-tools and only loaded by /mcp.
  outputFileTracingIncludes: {
    "/a/**": ["./.app-builds/**/*"],
    "/mcp": ["./.app-tools/**/*", "./lib/mcp/job-worker.mjs"],
    "/*": ["./.app-builds/manifest.json"],
  },
  // Native module (prebuilt per platform): loaded from node_modules, not bundled.
  serverExternalPackages: ["@napi-rs/canvas"],
  poweredByHeader: false,
  // The UI never uses next/image (app covers and avatars are plain <img> behind auth), so the
  // Image Optimization endpoint is turned off: /_next/image is excluded from auth in proxy.ts and
  // is where the Next.js image RCE/SSRF advisories (GHSA-2464-fhr4-w9xw, GHSA-cjq9-62q9-8jv4) live.
  images: { unoptimized: true },
  async headers() {
    // The consent page must never be framed (clickjacking an "Approve" click).
    return [
      {
        source: "/oauth/authorize",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
        ],
      },
    ];
  },
};

export default nextConfig;
