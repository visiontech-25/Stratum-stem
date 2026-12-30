import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Authored, NOT RUN. Static wiring definitions do not render React or prove browser behavior.
const source = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");

describe("private factor selector source wiring", () => {
  it("requires an explicit selection with own-factor IDs and no provider label/secret", () => {
    const selector = source("./staff-factor-select.tsx");
    expect(selector).toContain('name="factor_id" required defaultValue=""');
    expect(selector).toContain('value="" disabled');
    expect(selector).toContain("value={factor.id}");
    expect(selector).not.toContain("friendly_name");
    expect(selector).not.toContain("dangerouslySetInnerHTML");
  });
  it("keeps selectors in the shared font, visible-focus and disabled-cursor rules", () => {
    const css = source("../app/globals.css");
    expect(css).toMatch(/button,\s*input,\s*select,\s*textarea\s*\{\s*font: inherit;/);
    expect(css).toMatch(
      /select:focus-visible,\s*textarea:focus-visible\s*\{\s*outline: 3px solid var\(--color-focus\);/,
    );
    expect(css).toMatch(/select:disabled,\s*textarea:disabled\s*\{\s*cursor: not-allowed;/);
    expect(css).toContain("fieldset:disabled select,");
    expect(css).toContain("fieldset select:disabled");
    // CSS source assertions are not computed-style, keyboard or assistive-technology evidence.
  });
  it("connects all explicit session action buttons to the live outcome status", () => {
    const sessions = source("./staff-sessions.tsx");
    expect(
      sessions.match(/type="button"\s+disabled=\{disabled\}\s+aria-describedby="session-status"/g),
    ).toHaveLength(3);
    expect(sessions).toMatch(
      /id="session-status"\s+className="auth-status"\s+role="status"\s+aria-live="polite"/,
    );
    expect(sessions).toContain("aria-busy={request.busy}");
  });
  it("loads only by an explicit handler and clears the visible code before admission", () => {
    const mfa = source("./staff-mfa.tsx");
    expect(mfa).toContain('request.submit("factors", {})');
    expect(mfa).not.toContain("useEffect");
    expect(mfa).toContain('const factorId = data.get("factor_id")');
    expect(mfa).toContain('request.submit("admit", { code, factor_id: factorId })');
    expect(mfa.indexOf("form.reset()")).toBeLessThan(mfa.indexOf('request.submit("admit"'));
    expect(mfa).toContain("!factors?.length");
  });
  it("forwards the selected factor for each revocation without changing logout requirements", () => {
    const sessions = source("./staff-sessions.tsx");
    expect(sessions).toContain('request.submit("logout", { kind: "logout" })');
    expect(sessions).toMatch(
      /request\.submit\("revoke",\s*\{\s*kind: "revoke",\s*session_id: sessionId,\s*code,\s*factor_id: factorId,?\s*\}\)/,
    );
    expect(sessions).toMatch(
      /request\.submit\("revoke_all",\s*\{\s*kind: "revoke_all",\s*code,\s*factor_id: factorId,?\s*\}\)/,
    );
    expect(sessions.indexOf("form.reset()")).toBeLessThan(
      sessions.indexOf('request.submit("revoke"'),
    );
    expect(sessions).toContain("disabled || !factors?.length");
  });
});
