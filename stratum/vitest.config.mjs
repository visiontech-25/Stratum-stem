import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import nextConfig from "./next.config.ts";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "server-only": fileURLToPath(new URL("./tests/server-only.mjs", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    // Match the installed NextRequest switch emitted by Next for this reviewed config option.
    env: { __NEXT_NO_MIDDLEWARE_URL_NORMALIZE: nextConfig.skipProxyUrlNormalize ? "true" : "" },
    include: ["src/**/*.test.ts", "scripts/**/*.test.mjs"],
    coverage: { provider: "v8" },
  },
});
