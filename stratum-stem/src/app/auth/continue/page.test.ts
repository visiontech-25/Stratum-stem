import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AccountContinuationPage, { dynamic, metadata, revalidate, runtime } from "./page";
import { readAccountRuntimeConfiguration } from "../../../lib/account-runtime-configuration";
import { DocumentLink } from "../../../components/document-link";

// Authored, NOT RUN. Synthetic JSX/configuration/component seams, not server/RSC
// rendering, environment activation, browser dispatch or Auth/provider evidence.
vi.mock("react/jsx-runtime", () => ({
  Fragment: "synthetic-fragment",
  jsx: (type: unknown, props: unknown) => ({ type, props }),
  jsxs: (type: unknown, props: unknown) => ({ type, props }),
}));
vi.mock("next/link", () => ({ default: "synthetic-link" }));
vi.mock("../../../components/brand", () => ({ Brand: "synthetic-brand" }));
vi.mock("../../../components/account-continuation", () => ({
  AccountContinuation: "synthetic-continuation",
}));
vi.mock("../../../lib/account-runtime-configuration", () => ({
  readAccountRuntimeConfiguration: vi.fn(),
}));

const configuration = vi.mocked(readAccountRuntimeConfiguration);
const enabled = {
  state: "enabled",
  appOrigin: "https://synthetic-public.invalid",
  supabaseUrl: "https://synthetic.supabase.co",
  publishableKey: "synthetic-public-key",
  csrfSecret: "synthetic-private-csrf",
  rateLimitUrl: "https://synthetic.upstash.io/",
  rateLimitToken: "synthetic-private-rate-token",
  abuseNamespace: "synthetic-account",
  networkHeader: "cf-connecting-ip",
  turnstileSecret: "synthetic-private-challenge",
  turnstileSiteKey: "synthetic-site-key",
  secureCookies: true,
} as const;
type Node = { type: unknown; props: Record<string, unknown> };
function nodes(value: unknown): Node[] {
  if (Array.isArray(value)) return value.flatMap(nodes);
  if (!value || typeof value !== "object" || !("type" in value) || !("props" in value)) return [];
  const node = value as Node;
  // Expand only the pure native-link wrapper; request controls remain synthetic seams.
  if (node.type === DocumentLink)
    return nodes(DocumentLink(node.props as Parameters<typeof DocumentLink>[0]));
  return [node, ...nodes(node.props.children)];
}
function control(tree: unknown) {
  const found = nodes(tree).filter((node) => node.type === "synthetic-continuation");
  expect(found).toHaveLength(1);
  return found[0];
}
beforeEach(() => {
  configuration.mockReset();
  configuration.mockReturnValue({ state: "disabled" });
});

describe("continuation server-page boundary (synthetic seams; execution deferred)", () => {
  it.each(["disabled", "enabled", "exception"] as const)(
    "passes only the %s availability decision, never configuration values",
    (state) => {
      if (state === "enabled") configuration.mockReturnValueOnce(enabled);
      if (state === "exception")
        configuration.mockImplementationOnce(() => {
          throw new Error("synthetic-private-config-error");
        });
      const tree = AccountContinuationPage();
      expect(configuration).toHaveBeenCalledTimes(1);
      expect(configuration.mock.calls[0]).toHaveLength(1);
      expect(configuration.mock.calls[0][0] === process.env).toBe(true); // Identity only; do not enumerate/log real environment.
      expect(control(tree).props).toEqual({ enabled: state === "enabled" });
      const serialized = JSON.stringify(tree);
      expect(serialized).toContain(
        state === "enabled" ? "Unverified workflow source" : "Setup only",
      );
      // The state discriminant is not configuration payload; "enabled" is also the allowed prop name.
      const payloadValues = Object.entries(enabled)
        .filter(([key]) => key !== "state")
        .map(([, value]) => value);
      for (const value of [
        ...payloadValues.filter((value) => typeof value === "string"),
        "synthetic-private-config-error",
      ])
        expect(serialized).not.toContain(value);
    },
  );

  it("recomputes each server render's boolean without retaining an earlier enabled configuration", () => {
    configuration.mockReturnValueOnce(enabled).mockReturnValueOnce({ state: "disabled" });
    expect(control(AccountContinuationPage()).props).toEqual({ enabled: true });
    expect(control(AccountContinuationPage()).props).toEqual({ enabled: false });
    expect(configuration).toHaveBeenCalledTimes(2);
  });

  it("fails closed on a later configuration exception without reusing prior availability", () => {
    configuration.mockReturnValueOnce(enabled).mockImplementationOnce(() => {
      throw new Error("synthetic-private-later-config");
    });
    expect(control(AccountContinuationPage()).props).toEqual({ enabled: true });
    const tree = AccountContinuationPage();
    expect(control(tree).props).toEqual({ enabled: false });
    expect(JSON.stringify(tree)).not.toContain("synthetic-private-later-config");
  });

  it("retains node/dynamic/no-revalidation and nonindexing metadata", () => {
    expect(runtime).toBe("nodejs");
    expect(dynamic).toBe("force-dynamic");
    expect(revalidate).toBe(0);
    expect(metadata).toEqual({
      title: "Continue account sign-in",
      robots: { index: false, follow: false, nocache: true },
    });
  });

  it("retains explicit fixed home/skip links and separate identity/onboarding explanations", () => {
    const tree = AccountContinuationPage();
    const all = nodes(tree);
    expect(all.filter((node) => node.type === "a" && node.props.href === "/")).toHaveLength(2);
    expect(all.find((node) => node.type === "a")?.props.href).toBe("#main");
    expect(all.find((node) => node.type === "main")?.props.id).toBe("main");
    expect(
      all.filter((node) => node.type === "section").map((node) => node.props["aria-labelledby"]),
    ).toEqual(["continue-title", "continuation-heading"]);
    const serialized = JSON.stringify(tree);
    expect(serialized).toContain(
      "Returning from a provider or confirmation email does not automatically sign you in.",
    );
    expect(serialized).toContain("Optional consent stays independent and default off.");
    expect(all.filter((node) => ["form", "input", "iframe"].includes(String(node.type)))).toEqual(
      [],
    );
  });
});

const source = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
describe("continuation page static server/client exclusion boundary", () => {
  it("contains no request/cookie/SDK/storage/redirect work and supplies only the boolean prop", () => {
    expect(source).not.toContain('"use client"');
    expect(source).toContain("<AccountContinuation enabled={enabled} />");
    expect(source).toContain("export default function AccountContinuationPage()");
    for (const forbidden of [
      "next/headers",
      "next/navigation",
      "@supabase",
      "cookies(",
      "headers(",
      "fetch(",
      "exchangeCodeForSession(",
      "getSession(",
      "getUser(",
      "localStorage",
      "sessionStorage",
      "window.location",
      "console.",
      "<form",
      "<input",
    ])
      expect(source).not.toContain(forbidden);
    // Static wiring only, not proof of transitive module behavior or RSC payload privacy.
  });
});
