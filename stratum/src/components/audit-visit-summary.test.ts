import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { auditVisits } from "../lib/audit-contract";
import { AuditVisitSummary } from "./audit-visit-summary";

const empty = {
  state: "visits",
  recordedAt: "2026-11-15T12:00:00Z",
  timezone: "Africa/Nairobi",
  days: 7,
  retentionDays: 14,
  rows: [],
  definition: "consented_tab_activity_windows",
  classificationSource: "descriptive_only",
  coverage: "opt_in_only",
  uniquePeople: null,
};
const row = {
  day: "2026-11-15",
  route: "home",
  classification: "signed_in",
  pageViews: "1000",
  visitStarts: "500",
};
describe("consented visit presentation", () => {
  it("shows absent consented measurements without claiming zero traffic", () => {
    const html = renderToStaticMarkup(
      createElement(AuditVisitSummary, { snapshot: auditVisits.parse(empty) }),
    );
    expect(html).toContain("No retained consented measurements");
    expect(html).toContain("does not mean nobody visited");
    expect(html).toContain("Unique people and total site traffic are unavailable");
    expect(html).not.toContain("<table");
  });
  it("renders accessible coarse counts with the native timezone and retention cap", () => {
    const html = renderToStaticMarkup(
      createElement(AuditVisitSummary, {
        snapshot: auditVisits.parse({ ...empty, rows: [row] }),
      }),
    );
    expect(html).toContain("<caption>");
    expect(html).toContain('scope="col"');
    expect(html).toContain('scope="row"');
    expect(html).toContain("1,000");
    expect(html).toContain("signed in");
    expect(html).toContain("Africa/Nairobi");
    expect(html).toContain("14-day retention");
    expect(html).not.toContain("href=");
  });
  it("rejects duplicate, future, out-of-window or impossible measurements", () => {
    for (const rows of [
      [row, row],
      [{ ...row, day: "2026-11-16" }],
      [{ ...row, day: "2026-11-08" }],
      [{ ...row, visitStarts: "1001" }],
      [{ ...row, pageViews: "0", visitStarts: "0" }],
    ])
      expect(auditVisits.safeParse({ ...empty, rows }).success).toBe(false);
    expect(auditVisits.safeParse({ ...empty, uniquePeople: 10 }).success).toBe(false);
  });
});
