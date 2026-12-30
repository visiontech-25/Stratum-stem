import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { StaffPageNavigation } from "./staff-page-navigation";

// Authored, NOT RUN. Static wiring does not render React or prove browser/security behavior.
const source = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");

describe("staff entry-page navigation source wiring", () => {
  it("renders unique local workspace destinations including the project dashboard", () => {
    const navigation = renderToStaticMarkup(createElement(StaffPageNavigation));
    const destinations = [...navigation.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);
    expect(destinations).toEqual(
      expect.arrayContaining(["/", "/sessions", "/demonstrations/live", "/setup"]),
    );
    expect(new Set(destinations).size).toBe(destinations.length);
    expect(
      destinations.every((href) => /^\/(?:[a-z][a-z-]*(?:\/[a-z][a-z-]*)*)?$/.test(href)),
    ).toBe(true);
    expect(navigation).toContain("IoT projects");
  });
  it("provides a grouped landmark with a keyboard-operable drawer and ordinary links", () => {
    const markup = renderToStaticMarkup(createElement(StaffPageNavigation));
    expect(markup).toContain('aria-label="Staff access pages"');
    expect(markup).toContain('aria-controls="workspace-menu"');
    expect(markup).toContain('<dialog id="workspace-menu"');
    expect(markup).toContain("<summary>People</summary>");
    expect(source("./staff-page-navigation.tsx")).not.toContain("next/link");
  });
  it("opens the group containing the current page and marks exactly one link", () => {
    const rendered = renderToStaticMarkup(
      createElement(StaffPageNavigation, { current: "/setup" }),
    );
    expect(rendered.match(/aria-current="page"/g)).toHaveLength(1);
    expect(rendered).toContain('href="/setup" aria-current="page"');
  });
  it("keeps navigation server-rendered without authority, configuration or request/storage work", () => {
    const navigation = source("./staff-page-navigation.tsx");
    expect(navigation.match(/^import .+$/gm)).toEqual([
      'import { StaffDrawer } from "./staff-drawer";',
    ]);
    expect(navigation).not.toMatch(/["']use client["']/);
    expect(navigation).not.toMatch(
      /\b(?:useEffect|useState|useStaffRequest|navigateStaff|staffRuntimeAvailable|fetch|XMLHttpRequest|localStorage|sessionStorage|document|window|process|cookies|headers|StaffLogin|StaffMfa|StaffSessions)\b/,
    );
    expect(navigation).not.toMatch(
      /<form\b|<input\b|<button\b|\bon(?:Click|Submit|MouseEnter|Focus)=|dangerouslySetInnerHTML/,
    );
  });
  it.each([
    [
      "/login",
      "<StaffLogin enabled={available} captcha={siteKey ? { siteKey, nonce } : undefined} />",
    ],
    ["/mfa", "<StaffMfa />"],
  ])("withholds private navigation on %s while retaining its request gate", (current, control) => {
    const page = source(`../app${current}/page.tsx`);
    expect(page).not.toContain("StaffPageNavigation");
    if (current === "/mfa") {
      expect(page).toContain("let available = false;");
      expect(page).toMatch(
        /if \(config\.state === "enabled"\) \{[^}]*hasWorkspace = \(await cookies\(\)\)\.has\(staffCookieName\(config, "session"\)\);\s*available = true;/,
      );
      expect(page).toMatch(
        /\{hasWorkspace \? \([\s\S]*<StaffSignOut \/>[\s\S]*: available \? \(\s*<StaffMfa \/>/,
      );
    } else {
      expect(page).toContain("const available = staffRuntimeAvailable();");
      expect(page).toContain("{available ?");
    }
    expect(page).toContain(control);
    expect(page).toMatch(/<main\s+id="main"\s+tabIndex=\{-1\}/);
    expect(page).toMatch(/<a\s+className="skip-link"\s+href="#main">/);
    expect(page).toContain('export const runtime = "nodejs";');
    expect(page).toContain('export const dynamic = "force-dynamic";');
    if (current === "/mfa")
      expect(page).toContain("Verification is unavailable in this unconfigured preview.");
  });
  it.each(["", "/setup", "/sessions"])("guards %s before rendering private navigation", (path) => {
    const page = source(`../app${path}/page.tsx`);
    const guard =
      path === "/setup"
        ? /if\s*\(!\(await requireStaffPageAdmission\(\)\)\)\s*return <StaffPageUnavailable\s*\/>;/
        : /const self = await requireStaffPageAdmission\(\);\s*if \(!self\) return <StaffPageUnavailable\s*\/>;/;
    expect(page).toMatch(guard);
    expect(page.match(/<StaffPageNavigation\b/g)).toHaveLength(1);
    expect(page.search(guard)).toBeLessThan(page.indexOf("<StaffPageNavigation"));
    expect(page).toContain('export const dynamic = "force-dynamic";');
  });
  it("reserves sidebar space only on wide screens", () => {
    const css = source("../app/workspace.css");
    expect(css).toMatch(/min-width:\s*64rem/);
    expect(css).toContain("#workspace-menu:modal");
  });
});
