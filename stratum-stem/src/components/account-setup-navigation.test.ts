import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Authored, NOT RUN. Static wiring does not render React or prove browser/security behavior.
const source = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");

describe("customer setup navigation source wiring", () => {
  it("connects home, login, registration and the customer account", () => {
    const navigation = source("./account-setup-navigation.tsx");
    expect(navigation.match(/\{ href: "[^"]+", label: "[^"]+" \}/g)).toEqual([
      '{ href: "/", label: "Home" }',
      '{ href: "/login", label: "Sign in" }',
      '{ href: "/register", label: "Create account" }',
      '{ href: "/account", label: "Customer account" }',
    ]);
    expect(navigation).toContain("] as const;");
  });
  it("labels the landmark and uses ordinary links without automatic prefetch", () => {
    const navigation = source("./account-setup-navigation.tsx");
    expect(navigation).toContain(
      '<nav className="account-setup-navigation" aria-label="Customer setup pages">',
    );
    expect(navigation).toContain("destinations.map(({ href, label }) => (");
    expect(navigation).toMatch(/<a\s+key=\{href\}\s+className="text-link"\s+href=\{href\}/);
    expect(navigation).toContain("{label}");
  });
  it("accepts only fixed setup pages and marks only the matching destination", () => {
    const navigation = source("./account-setup-navigation.tsx");
    expect(navigation).toContain(
      'type AccountSetupPage = "/login" | "/register" | "/account" | "/auth/continue";',
    );
    expect(navigation).toContain("{ current }: { current: AccountSetupPage }");
    expect(navigation).toContain('aria-current={href === current ? "page" : undefined}');
  });
  it("keeps navigation server-rendered with no Auth, configuration or request/storage work", () => {
    const navigation = source("./account-setup-navigation.tsx");
    expect(navigation.match(/^import .+$/gm)).toBeNull();
    expect(navigation).not.toMatch(/["']use client["']/);
    expect(navigation).not.toMatch(
      /\b(?:useEffect|useState|useAccountRequest|fetch|XMLHttpRequest|localStorage|sessionStorage|document|window|process|cookies|headers|readAccountRuntimeConfiguration|AccountInitiationControl|AccountLogoutControl)\b/,
    );
    expect(navigation).not.toMatch(
      /<form\b|<input\b|<button\b|\bon(?:Click|Submit|MouseEnter|Focus)=|dangerouslySetInnerHTML/,
    );
  });
  it("integrates one navigation and explicit skip target on each existing setup page", () => {
    for (const current of ["/login", "/register", "/account"]) {
      const page = source(`../app${current}/page.tsx`);
      expect(page).toContain(
        'import { AccountSetupNavigation } from "@/components/account-setup-navigation";',
      );
      expect(page.match(/<AccountSetupNavigation\b/g)).toHaveLength(1);
      expect(page).toContain(`<AccountSetupNavigation current="${current}" />`);
      expect(page).toMatch(/<main\s+id="main"[^>]*tabIndex=\{-1\}/);
      expect(page).toMatch(/<a\s+className="skip-link"\s+href="#main"\s*>/);
    }
  });
  it("passes reviewed initiation access and retains the confirmation/legal boundary", () => {
    const login = source("../app/login/page.tsx").replace(/\s+/g, " ");
    expect(login).toContain("<AccountInitiationControl access={access} />");
    expect(login).toMatch(/<section\s+id="email-confirmation"[^>]*tabIndex=\{-1\}/);
    expect(login).toContain("Follow the link in your confirmation email.");
    expect(login).toContain('<AccountDocumentLink href="/register">');
    expect(login).toContain('href="/terms" prefetch={false}');
    expect(login).toContain('href="/privacy" prefetch={false}');
    expect(login).not.toMatch(/<(?:OwnedPaymentControl|InquiryForm|CustomerAccountPanel)\b/);
  });
  it("renders separately configured explicit operations without reading identity or customer data", () => {
    const account = source("../app/account/page.tsx").replace(/\s+/g, " ");
    expect(account).toContain("let sessionOperationsEnabled = false;");
    expect(account).toContain(
      "const account = readAccountRuntimeConfiguration(runtimeEnvironment());",
    );
    expect(account).toContain("<AccountWorkspace sessionEnabled={sessionOperationsEnabled}");
    expect(account).toContain('export const dynamic = "force-dynamic";');
    expect(account).toContain("export const revalidate = 0;");
    expect(account).toContain(
      "Opening or restoring this page does not check your identity or load customer records.",
    );
    expect(account).toContain(
      "Privacy notice acknowledgment and contractual acceptance are distinct.",
    );
    expect(account).not.toMatch(
      /\b(?:cookies|createServerClient|readAccountLiveIdentity|fetch|useEffect)\s*\(/,
    );
  });
  it("connects the landing page to login and the separate registration document", () => {
    const landing = source("../app/page.tsx");
    expect(landing).toMatch(
      /<DocumentLink[^>]*href="\/account">\s*Customer account\s*<\/DocumentLink>/,
    );
    expect(landing).toMatch(
      /<AccountDocumentLink[^>]*href="\/login">\s*Login\s*<\/AccountDocumentLink>/,
    );
    expect(landing).toMatch(
      /<AccountDocumentLink[^>]*href="\/register">\s*Get started\s*<\/AccountDocumentLink>/,
    );
  });
  it("uses wrapping navigation and the existing visible-focus outline", () => {
    const css = source("../app/globals.css");
    expect(css).toMatch(
      /\.account-setup-navigation\s*\{\s*display: flex;\s*flex-wrap: wrap;\s*gap: 0\.75rem 1rem;/,
    );
    expect(css).toMatch(
      /a:focus-visible,\s*button:focus-visible,\s*input:focus-visible,\s*select:focus-visible,\s*textarea:focus-visible\s*\{\s*outline: 3px solid var\(--color-focus\);\s*outline-offset: 4px;/,
    );
  });
});
