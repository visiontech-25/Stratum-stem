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
  it("labels the landmark and uses ordinary links without framework prefetch", () => {
    const navigation = source("./staff-page-navigation.tsx");
    expect(navigation).toContain(
      '<nav className="staff-actions staff-navigation" aria-label="Staff access pages">',
    );
    expect(navigation).toContain("destinations.map(({ href, label }) => (");
    expect(navigation).toMatch(/<a\s+key=\{href\}\s+className="text-link"\s+href=\{href\}/);
    expect(navigation).toContain("{label}");
  });
  it("derives the current-page union from fixed hrefs and marks only the matching destination", () => {
    const navigation = source("./staff-page-navigation.tsx");
    expect(navigation).toContain('type StaffPage = (typeof destinations)[number]["href"];');
    const rendered = renderToStaticMarkup(
      createElement(StaffPageNavigation, { current: "/setup" }),
    );
    expect(rendered.match(/aria-current="page"/g)).toHaveLength(1);
    expect(rendered).toContain('href="/setup" aria-current="page"');
  });
  it("keeps navigation server-rendered without authority, configuration or request/storage work", () => {
    const navigation = source("./staff-page-navigation.tsx");
    expect(navigation.match(/^import .+$/gm)).toBeNull();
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
    expect(page).toContain("const available = staffRuntimeAvailable();");
    expect(page).toContain(control);
    expect(page).toContain("{available ?");
    expect(page).toMatch(/<main\s+id="main"\s+tabIndex=\{-1\}/);
    expect(page).toMatch(/<a\s+className="skip-link"\s+href="#main">/);
    expect(page).toContain('export const runtime = "nodejs";');
    expect(page).toContain('export const dynamic = "force-dynamic";');
    if (current === "/mfa") expect(page).toContain("No Auth, MFA or sign-out request is available");
  });
  it.each(["", "/setup", "/sessions"])("guards %s before rendering private navigation", (path) => {
    const page = source(`../app${path}/page.tsx`);
    const guard =
      /if\s*\(!\s*\(?await requireStaffPageAdmission\(\)\)?\)\s*return <StaffPageUnavailable\s*\/>;/;
    expect(page).toMatch(guard);
    expect(page.match(/<StaffPageNavigation\b/g)).toHaveLength(1);
    expect(page.search(guard)).toBeLessThan(page.indexOf("<StaffPageNavigation"));
    expect(page).toContain('export const dynamic = "force-dynamic";');
  });
  it("reuses existing wrapping action links rather than adding another layout or asset", () => {
    const css = source("../app/globals.css");
    expect(css).toMatch(
      /\.staff-actions\s*\{\s*display: flex;\s*flex-wrap: wrap;\s*gap: 0\.75rem;/,
    );
    expect(source("./staff-page-navigation.tsx")).toContain(
      'className="staff-actions staff-navigation"',
    );
  });
});
