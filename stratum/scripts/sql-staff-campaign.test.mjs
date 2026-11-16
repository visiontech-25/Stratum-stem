import { describe, expect, it, vi } from "vitest";
import { isStaffCaseLabel, parseStaffCases, runStaffCampaign } from "./sql-staff-campaign.mjs";

// Parser/control-flow regression source only. Fake clients are not PostgreSQL,
// actual COMMIT, concurrency, hosted Auth, signed MFA, TLS or isolation evidence.
const names = [
  "snapshot",
  "fixture-state",
  "backend",
  "transaction",
  "backend-state",
  "server-time",
  "receipt-after-wait",
  "blocked-by",
  "lock",
  "bind-list",
  "bind-other-list",
  "consume-list",
  "list",
  "require-context",
  "finish",
  "force-constraints",
  "prior-transaction-context",
  "bind-logout",
  "logout",
  "prepare-revoke",
  "bind-revoke",
  "revoke",
  "prepare-all",
  "bind-all",
  "revoke-all",
  "prepare-challenge",
  "record-step-up",
  "prepare-replacement-challenge",
  "record-replacement-step-up",
  "admit-first",
  "admit-second",
  "prepare-cap",
  "admit-cap-first",
  "admit-cap-second",
  "admission-count",
  "reject-list-audit",
  "reject-logout-audit",
  "reject-revoke-audit",
  "reject-all-audit",
  "reject-admit-audit",
  "reject-step-up-audit",
  "expire-auth",
  "invalidate-issuance",
  "expire-private",
  "idle-private",
  "invalidate-factor",
  "expire-grant",
  "expire-challenge",
  "expire-unadmitted-auth",
  "invalidate-unadmitted-issuance",
  "issue-during-wait",
  "require-unadmitted-auth",
  "require-issued-auth",
  "admit-issued",
  "fence-covers-unadmitted",
];
const source = names.map((name) => `-- harness: ${name}\nSELECT '${name}';\n`).join("");
const firstLabel = "staff commit rejects unconsumed context";
const secondLabel = "staff commit rejects unfinished consumed context";
const thirdLabel = "staff list commits with finished receipt";
const sqlstate = (code) =>
  Object.assign(new Error("Private server message must not escape."), { code });

function firstCaseClients(
  events,
  { setupError, commitError = sqlstate("23514"), mutate = false } = {},
) {
  const original = { sessions: [{ id: "synthetic" }], audit: null, staff_receipts: null };
  let snapshots = 0;
  const observer = {
    async query(sql) {
      events.push(`observer:${sql}`);
      if (sql === "SELECT 'snapshot';\n") {
        snapshots += 1;
        return {
          rows: [
            {
              state:
                mutate && snapshots > 1 ? { ...original, audit: [{ id: "unexpected" }] } : original,
            },
          ],
        };
      }
      return { rows: [] };
    },
  };
  const writer = {
    async query(sql) {
      events.push(`writer:${sql}`);
      if (sql === "BEGIN") return { command: "BEGIN" };
      if (sql === "ROLLBACK") return { command: "ROLLBACK" };
      if (sql === "SELECT 'transaction';\n") return { rows: [{ id: "1" }] };
      if (sql === "SELECT 'bind-list';\n" && setupError) throw setupError;
      if (sql === "COMMIT") {
        if (commitError) throw commitError;
        return { command: "COMMIT" };
      }
      return { rows: [] };
    },
  };
  let opened = 0;
  return async () => (++opened === 1 ? observer : writer);
}

async function rejection(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("Expected runner rejection.");
}

describe("fixed synthetic staff campaign parser", () => {
  it("accepts all fifty-five fixed nonempty sections in source order", () => {
    const parsed = parseStaffCases(`-- Synthetic infrastructure only.\n${source}`);
    expect(parsed.size).toBe(55);
    expect([...parsed.keys()]).toEqual(names);
    expect(parsed.get("bind-list")).toBe("SELECT 'bind-list';\n");
  });

  it.each(names)("requires section %s", (name) => {
    expect(() =>
      parseStaffCases(source.replace(`-- harness: ${name}\nSELECT '${name}';\n`, "")),
    ).toThrow("absent or empty");
  });

  it.each([
    ["unknown", `${source}-- harness: caller-sql\nSELECT 1;\n`],
    ["duplicate", `${source}-- harness: snapshot\nSELECT 1;\n`],
    ["empty", source.replace("SELECT 'snapshot';", "-- no executable statement")],
    ["outside section", `SELECT 1;\n${source}`],
    ["psql before section", `\\connect arbitrary\n${source}`],
    ["psql inside section", `${source}\\include arbitrary.sql\n`],
    ["psql indented", `${source}  \\quit\n`],
  ])("rejects %s", (_name, input) => {
    expect(() => parseStaffCases(input)).toThrow();
  });

  it("accepts CRLF without changing the fixed section set", () => {
    expect([...parseStaffCases(source.replaceAll("\n", "\r\n")).keys()]).toEqual(names);
  });

  it("allows only predefined safe case labels", () => {
    for (const label of [
      firstLabel,
      secondLabel,
      thirdLabel,
      "staff cap admission contender after COMMIT",
      "staff issuance during wait is fenced",
      "staff freshness after observed wait invalidate-unadmitted-issuance",
    ])
      expect(isStaffCaseLabel(label)).toBe(true);
    for (const label of [
      undefined,
      null,
      1,
      "caller supplied",
      "staff arbitrary",
      `${firstLabel}\nsecret`,
    ])
      expect(isStaffCaseLabel(label)).toBe(false);
  });
});

describe("synthetic staff runner control flow", () => {
  it("requests actual outer COMMIT only after setup, then rollback and complete snapshot comparison", async () => {
    const events = [];
    const passed = vi.fn((label) => events.push(`pass:${label}`));
    const failure = await rejection(
      runStaffCampaign(
        parseStaffCases(source),
        async (label, task) => {
          if (label === thirdLabel) throw null; // Bound this fake to the two deferred cases.
          const open = firstCaseClients(events);
          await task(open);
          events.push(`cleanup:${label}`);
        },
        passed,
      ),
    );
    expect(failure.caseLabel).toBe(thirdLabel);
    expect(passed.mock.calls).toEqual([[firstLabel], [secondLabel]]);
    expect(events.filter((event) => event === "writer:COMMIT")).toHaveLength(2);
    expect(events.filter((event) => event === "writer:ROLLBACK")).toHaveLength(2);
    expect(events.filter((event) => event === "writer:SELECT 'consume-list';\n")).toHaveLength(1);
    for (const label of [firstLabel, secondLabel])
      expect(events.indexOf(`cleanup:${label}`)).toBeLessThan(events.indexOf(`pass:${label}`));
    expect(events.indexOf("writer:SELECT 'bind-list';\n")).toBeLessThan(
      events.indexOf("writer:COMMIT"),
    );
  });

  it("does not mistake a setup failure for deferred COMMIT evidence", async () => {
    const events = [];
    const passed = vi.fn();
    const failure = await rejection(
      runStaffCampaign(
        parseStaffCases(source),
        async (_label, task) => {
          await task(firstCaseClients(events, { setupError: sqlstate("23514") }));
        },
        passed,
      ),
    );
    expect(failure).toMatchObject({ caseLabel: firstLabel, code: "23514" });
    expect(events).not.toContain("writer:COMMIT");
    expect(passed).not.toHaveBeenCalled();
  });

  it.each(["42501", null])("rejects wrong-state or successful outer COMMIT (%s)", async (code) => {
    const passed = vi.fn();
    const failure = await rejection(
      runStaffCampaign(
        parseStaffCases(source),
        async (_label, task) => {
          await task(firstCaseClients([], { commitError: code ? sqlstate(code) : null }));
        },
        passed,
      ),
    );
    expect(failure.caseLabel).toBe(firstLabel);
    expect(passed).not.toHaveBeenCalled();
  });

  it("rejects incomplete state restoration even with the expected SQLSTATE", async () => {
    const passed = vi.fn();
    const failure = await rejection(
      runStaffCampaign(
        parseStaffCases(source),
        async (_label, task) => {
          await task(firstCaseClients([], { mutate: true }));
        },
        passed,
      ),
    );
    expect(failure.caseLabel).toBe(firstLabel);
    expect(passed).not.toHaveBeenCalled();
  });

  it("does not pass after cleanup failure even when the fake task succeeds", async () => {
    const passed = vi.fn();
    const failure = await rejection(
      runStaffCampaign(
        parseStaffCases(source),
        async (_label, task) => {
          await task(firstCaseClients([]));
          throw Object.assign(new Error("Private cleanup detail"), { cleanupFailed: true });
        },
        passed,
      ),
    );
    expect(failure.cleanupFailed).toBe(true);
    expect(failure.cause.caseLabel).toBe(firstLabel);
    expect(passed).not.toHaveBeenCalled();
    expect(String(failure)).not.toContain("Private cleanup detail");
  });

  it.each([null, undefined, "private rejection", { code: "private-value" }])(
    "sanitizes non-Error rejection (%#)",
    async (value) => {
      const passed = vi.fn();
      const failure = await rejection(
        runStaffCampaign(
          parseStaffCases(source),
          async () => {
            throw value;
          },
          passed,
        ),
      );
      expect(failure).toMatchObject({
        message: "Synthetic staff SQL campaign case failed.",
        caseLabel: firstLabel,
      });
      expect(failure.code).toBeUndefined();
      expect(passed).not.toHaveBeenCalled();
    },
  );

  it("preserves only a valid SQLSTATE through nested cleanup wrappers", async () => {
    const primary = sqlstate("42501");
    const inner = Object.assign(new Error("private inner"), {
      cleanupFailed: true,
      cause: primary,
    });
    const outer = Object.assign(new Error("private outer"), { cleanupFailed: true, cause: inner });
    const failure = await rejection(
      runStaffCampaign(
        parseStaffCases(source),
        async () => {
          throw outer;
        },
        vi.fn(),
      ),
    );
    expect(failure).toMatchObject({
      cleanupFailed: true,
      cause: { code: "42501", caseLabel: firstLabel },
    });
    expect(String(failure.cause)).not.toContain("Private server message");
  });

  it("bounds cyclic cleanup causes", async () => {
    const cycle = Object.assign(new Error("private cycle"), { cleanupFailed: true });
    cycle.cause = cycle;
    const failure = await rejection(
      runStaffCampaign(
        parseStaffCases(source),
        async () => {
          throw cycle;
        },
        vi.fn(),
      ),
    );
    expect(failure.cleanupFailed).toBe(true);
    expect(failure.cause.caseLabel).toBe(firstLabel);
  });

  it("checks cancellation before resource acquisition", async () => {
    const controller = new AbortController();
    controller.abort();
    const withCase = vi.fn();
    const passed = vi.fn();
    const failure = await rejection(
      runStaffCampaign(parseStaffCases(source), withCase, passed, { signal: controller.signal }),
    );
    expect(failure.caseLabel).toBe(firstLabel);
    expect(withCase).not.toHaveBeenCalled();
    expect(passed).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "checks cancellation before task or after cleanup (%s)",
    async (beforeTask) => {
      const controller = new AbortController();
      const open = vi.fn();
      const passed = vi.fn();
      const failure = await rejection(
        runStaffCampaign(
          parseStaffCases(source),
          async (_label, task) => {
            controller.abort();
            if (beforeTask) await task(open);
          },
          passed,
          { signal: controller.signal },
        ),
      );
      expect(failure.caseLabel).toBe(firstLabel);
      expect(open).not.toHaveBeenCalled();
      expect(passed).not.toHaveBeenCalled();
    },
  );
});
