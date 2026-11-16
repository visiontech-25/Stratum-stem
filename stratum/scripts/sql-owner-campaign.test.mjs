import { describe, expect, it, vi } from "vitest";
import {
  expectSqlstate,
  isOwnerCaseLabel,
  parseOwnerCases,
  runOwnerCampaign,
} from "./sql-owner-campaign.mjs";

const sections = [
  "snapshot",
  "owner-state",
  "backend",
  "blocked-by",
  "lock",
  "establish-a",
  "establish-b",
  "deferred-context",
  "deferred-profile",
  "deferred-registry",
  "wrong-transaction",
  "wrong-backend",
  "direct-superuser",
  "direct-registry",
  "direct-closure",
  "spoof-context",
  "audit-failure",
  "audit-constraint-absent",
  "expire-during-wait",
  "recovery",
];
const source = sections.map((name) => `-- harness: ${name}\nSELECT '${name}';`).join("\n");
const firstLabel = "commit rejects deferred-context";

// Runner-only regression tests; fake callbacks are not PostgreSQL evidence.
describe("fixed owner campaign input", () => {
  it("requires the complete known section set", () => {
    const parsed = parseOwnerCases(`-- Synthetic test input\n${source}`);
    expect([...parsed.keys()]).toEqual(sections);
    expect(parsed.get("snapshot").trim()).toBe("SELECT 'snapshot';");
  });

  it.each([
    `${source}\n-- harness: unexpected\nSELECT 1;`,
    `${source}\n-- harness: snapshot\nSELECT 1;`,
    source.replace("-- harness: snapshot\nSELECT 'snapshot';\n", ""),
    source.replace("SELECT 'snapshot';", "-- Empty section"),
    `SELECT 1;\n${source}`,
    source.replace("SELECT 'snapshot';", "\\connect remote"),
  ])("rejects unknown, duplicate, empty or unsafe sections (%#)", (text) => {
    expect(() => parseOwnerCases(text)).toThrow();
  });

  it("accepts only known case labels for report output", () => {
    expect(isOwnerCaseLabel(firstLabel)).toBe(true);
    expect(isOwnerCaseLabel("stratum_bootstrap cannot forge bootstrap context")).toBe(true);
    expect(isOwnerCaseLabel("overlapping different identities commits exactly once")).toBe(true);
    for (const value of [null, {}, "", `${firstLabel}\nprivate text`, "arbitrary label"])
      expect(isOwnerCaseLabel(value)).toBe(false);
  });
});

describe("owner campaign failure and cancellation", () => {
  it("requires the expected SQLSTATE, not merely any rejection", async () => {
    await expect(
      expectSqlstate(() => Promise.reject({ code: "23514" }), "23514"),
    ).resolves.toBeUndefined();
    await expect(expectSqlstate(() => Promise.reject({ code: "42501" }), "23514")).rejects.toThrow(
      "Unexpected SQLSTATE",
    );
    await expect(expectSqlstate(() => Promise.resolve(), "23514")).rejects.toThrow(
      "unexpectedly succeeded",
    );
  });

  it("does not report a case as passed when its resource cleanup fails", async () => {
    const passed = vi.fn();
    const failure = Object.assign(new Error("Private server message"), { code: "23514" });
    const run = runOwnerCampaign(
      parseOwnerCases(source),
      async () => {
        throw failure;
      },
      passed,
    );
    await expect(run).rejects.toMatchObject({
      message: "Synthetic SQL campaign case failed.",
      code: "23514",
      caseLabel: firstLabel,
    });
    expect(passed).not.toHaveBeenCalled();
  });

  it("handles a non-Error rejection without losing its fixed label", async () => {
    await expect(
      runOwnerCampaign(
        parseOwnerCases(source),
        async () => {
          throw null;
        },
        vi.fn(),
      ),
    ).rejects.toMatchObject({ caseLabel: firstLabel });
  });

  it("stops a cancelled campaign before opening resources", async () => {
    const controller = new AbortController();
    controller.abort();
    const withCase = vi.fn();
    const passed = vi.fn();
    await expect(
      runOwnerCampaign(parseOwnerCases(source), withCase, passed, { signal: controller.signal }),
    ).rejects.toMatchObject({ caseLabel: firstLabel });
    expect(withCase).not.toHaveBeenCalled();
    expect(passed).not.toHaveBeenCalled();
  });

  it("checks cancellation before a case task and after resource cleanup", async () => {
    for (const beforeTask of [true, false]) {
      const controller = new AbortController();
      const passed = vi.fn();
      const open = vi.fn();
      const withCase = async (_label, task) => {
        controller.abort();
        if (beforeTask) await task(open);
      };
      await expect(
        runOwnerCampaign(parseOwnerCases(source), withCase, passed, { signal: controller.signal }),
      ).rejects.toMatchObject({ caseLabel: firstLabel });
      expect(open).not.toHaveBeenCalled();
      expect(passed).not.toHaveBeenCalled();
    }
  });
});
