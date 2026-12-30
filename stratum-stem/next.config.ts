import type { NextConfig } from "next";
import { readFoundationConfiguration } from "./src/lib/configuration";

// Validate supplied values without making requests or enabling unfinished features.
try {
  readFoundationConfiguration(process.env);
} catch {
  console.warn(
    "[stratum-stem] Foundation configuration incomplete or invalid; authentication remains disabled.",
  );
}

const config: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  // Local Auth uses real callback URLs. Keep their query strings out of dev logs.
  logging: { incomingRequests: { ignore: [/\/auth\//] }, browserToTerminal: false },
  // Preserve the original origin/path for exact Host and signed-route checks, including loopback previews.
  skipProxyUrlNormalize: true,
  // Hide the floating Next.js "N" development badge.
  devIndicators: false,
  // Bound build workers on memory-constrained hosts. Dev static paths use a thread instead of another process.
  experimental: { cpus: 2, workerThreads: process.env.NODE_ENV === "development" },
  // Tests stay available for verification but are never copied into route runtime bundles.
  outputFileTracingExcludes: {
    "/*": [
      "./src/**/*.test.*",
      "./scripts/**/*.test.mjs",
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
