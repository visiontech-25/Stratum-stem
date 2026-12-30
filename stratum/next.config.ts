import type { NextConfig } from "next";
import { readFoundationConfiguration } from "./src/lib/configuration";

// Validate supplied values without making requests or enabling unfinished features.
readFoundationConfiguration(process.env);

const config: NextConfig = {
  poweredByHeader: false,
  // Local Auth uses real callback URLs. Keep their query strings out of dev logs.
  logging: { incomingRequests: { ignore: [/\/auth\//] }, browserToTerminal: false },
  // Preserve the original origin/path for exact Host and signed-route checks, including loopback previews.
  skipProxyUrlNormalize: true,
  devIndicators: false,
  // Bound build workers on memory-constrained hosts. Dev static paths use a thread instead of another process.
  experimental: { cpus: 2, workerThreads: process.env.NODE_ENV === "development" },
  // Tests stay available for verification but are never copied into route runtime bundles.
  outputFileTracingExcludes: {
    "/*": [
      "./src/**/*.test.*",
      "./scripts/**/*.test.mjs",
      "./scripts/sql-*.mjs",
      "./tests/**/*",
      "./vitest.config.mjs",
      "./playwright.config.ts",
    ],
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "no-referrer" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
          },
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
        ],
      },
    ];
  },
};

export default config;
