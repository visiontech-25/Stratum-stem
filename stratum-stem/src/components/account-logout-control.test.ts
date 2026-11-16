import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Authored, NOT RUN. Static source definitions are not rendering or accessibility evidence.
const source = readFileSync(new URL("./account-logout-control.tsx", import.meta.url), "utf8");
describe("account logout control source boundary", () => {
  it("uses an explicit controller action with captured availability and polite focused status", () => {
    expect(source).toContain("useState(() => createAccountLogoutController(enabled, setView))");
    expect(source).toContain("controller.start()");
    expect(source).toContain("disabled={!visible || !ready || reserved}");
    expect(source).toContain('aria-live="polite"');
    expect(source).toContain("status.current?.focus()");
    expect(source).toContain("if (!controller.available)");
  });
  it("contains no form, credentials, SDK, storage, automatic navigation or effect-started request", () => {
    for (const forbidden of [
      "<form",
      "<input",
      "@supabase",
      "localStorage",
      "sessionStorage",
      "window.location",
      "fetch(",
    ])
      expect(source).not.toContain(forbidden);
    expect(source).toContain("controller.activate()");
    expect(source).toContain("controller.deactivate()");
    expect(source).not.toContain("controller.activate();\n    controller.start()");
  });
});
