import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  PostgreSQLUnavailable,
  assertPostgresEnvironment,
  describeFailure,
  endClient,
  isolatedChildEnvironment,
  parseArguments,
  preservingFailure,
  selectCampaign,
} from "./sql-harness.mjs";
import { parseOwnerCases, runOwnerCampaign } from "./sql-owner-campaign.mjs";
import { parseStaffCases, runStaffCampaign } from "./sql-staff-campaign.mjs";
import { parseNativeCases, runNativeCampaign } from "./sql-native-campaign.mjs";

const migration = path.resolve("harness-inputs", "migration.sql");
const cases = path.resolve("harness-inputs", "cases.sql");
const validArguments = ["--sql", migration, "--cases", cases];
const caseLabel = "commit rejects deferred-context";

// These test only harness control flow. No database, provider or SQL execution
// evidence is claimed by the fake clients and synthetic errors below.
describe("disposable SQL harness boundaries", () => {
  it("accepts explicit ordered local inputs without connection options", () => {
    const second = path.resolve("harness-inputs", "second.sql");
    const pgBin = path.resolve("harness-postgres-bin");
    expect(parseArguments([...validArguments, "--sql", second, "--pg-bin", pgBin])).toEqual({
      sql: [migration, second],
      cases,
      pgBin,
      campaign: "owner",
    });
  });

  it.each(["owner", "staff", "native"])("accepts an explicit fixed %s campaign", (campaign) => {
    expect(parseArguments([...validArguments, "--campaign", campaign])).toEqual({
      sql: [migration],
      cases,
      pgBin: undefined,
      campaign,
    });
  });

  it.each(["0007_staff_transactions.sql", "0010_native_transactions.sql"])(
    "never infers a campaign from %s",
    (filename) => {
      const namedCases = path.resolve("harness-inputs", filename);
      expect(parseArguments(["--sql", migration, "--cases", namedCases]).campaign).toBe("owner");
    },
  );

  it("selects only the exact fixed parser and runner pairs", () => {
    expect(selectCampaign("owner")).toEqual({ parse: parseOwnerCases, run: runOwnerCampaign });
    expect(selectCampaign("staff")).toEqual({ parse: parseStaffCases, run: runStaffCampaign });
    expect(selectCampaign("native")).toEqual({ parse: parseNativeCases, run: runNativeCampaign });
  });

  it.each([
    undefined,
    null,
    "",
    "STAFF",
    "NATIVE",
    "caller-sql",
    "postgresql://localhost/test",
    {},
    parseStaffCases,
    parseNativeCases,
  ])("rejects arbitrary campaign dispatch (%#)", (campaign) =>
    expect(() => selectCampaign(campaign)).toThrow("fixed owner, staff or native"),
  );

  it.each([
    [],
    ["--sql", migration],
    ["--cases", cases],
    ["--sql", "relative.sql", "--cases", cases],
    ["--sql", "postgresql://localhost/test", "--cases", cases],
    [...validArguments, "--host", "127.0.0.1"],
    [...validArguments, "--cases", cases],
    [...validArguments, "--sql", migration],
    ["--sql", cases, "--cases", cases],
    [...validArguments, "--pg-bin", path.resolve("bin"), "--pg-bin", path.resolve("other")],
    [...validArguments, "--sql"],
    ["--sql", `${migration}\0`, "--cases", cases],
    [...validArguments, "--campaign"],
    [...validArguments, "--campaign", ""],
    [...validArguments, "--campaign", "STAFF"],
    [...validArguments, "--campaign", "NATIVE"],
    [...validArguments, "--campaign", "caller-sql"],
    [...validArguments, "--campaign", "postgresql://localhost/test"],
    [...validArguments, "--campaign", "staff", "--campaign", "staff"],
    [...validArguments, "--campaign", "owner", "--campaign", "staff"],
    [...validArguments, "--campaign", "staff", "--campaign", "owner"],
    [...validArguments, "--campaign", "native", "--campaign", "native"],
    [...validArguments, "--campaign", "owner", "--campaign", "native"],
    [...validArguments, "--campaign", "native", "--campaign", "owner"],
    [...validArguments, "--campaign", "staff", "--campaign", "native"],
    [...validArguments, "--campaign", "native", "--campaign", "staff"],
  ])("rejects incomplete, duplicate or connection-shaped arguments (%#)", (args) => {
    expect(() => parseArguments(args)).toThrow();
  });

  it("bounds the number of ordered SQL inputs", () => {
    const inputs = Array.from({ length: 193 }, (_, index) => [
      "--sql",
      path.resolve("harness-inputs", `${index}.sql`),
    ]).flat();
    expect(() => parseArguments([...inputs, "--cases", cases])).toThrow("ordered --sql");
  });

  it("accepts the bounded full installation input count", () => {
    const inputs = Array.from({ length: 192 }, (_, index) => [
      "--sql",
      path.resolve("harness-inputs", `${index}.sql`),
    ]).flat();
    expect(parseArguments([...inputs, "--cases", cases]).sql).toHaveLength(192);
  });

  it.each([
    "PGHOST",
    "PGPORT",
    "PGPASSWORD",
    "PGSERVICEFILE",
    "PGOPTIONS",
    "pghost",
    "NODE_PG_FORCE_NATIVE",
  ])("rejects even an empty ambient %s without changing the source", (name) => {
    const environment = Object.freeze({ PATH: "local-tools", [name]: "" });
    expect(() => assertPostgresEnvironment(environment)).toThrow("Ambient PostgreSQL");
    expect(environment[name]).toBe("");
  });

  it("checks names and excludes PostgreSQL values without reading their getters", () => {
    const source = { PATH: "local-tools", SYSTEMROOT: "system" };
    Object.defineProperty(source, "PGPASSWORD", {
      enumerable: true,
      get() {
        throw new Error("A PostgreSQL value must not be read.");
      },
    });
    expect(() => assertPostgresEnvironment(source)).toThrow("Ambient PostgreSQL");
    expect(isolatedChildEnvironment(source)).toEqual({
      PATH: "local-tools",
      SYSTEMROOT: "system",
      LC_ALL: "C",
      LANG: "C",
    });
    expect(() =>
      assertPostgresEnvironment({ PATH: "local-tools", STRATUM_MODE: "test" }),
    ).not.toThrow();
  });
});

describe("harness cleanup and sanitized results", () => {
  it("returns success only after cleanup resolves", async () => {
    const calls = [];
    await expect(
      preservingFailure(
        async () => {
          calls.push("action");
          return 7;
        },
        async () => {
          calls.push("cleanup");
        },
      ),
    ).resolves.toBe(7);
    expect(calls).toEqual(["action", "cleanup"]);
  });

  it("preserves the original action failure when cleanup succeeds", async () => {
    const failure = new Error("Original action failed.");
    const cleanup = vi.fn();
    await expect(
      preservingFailure(() => {
        throw failure;
      }, cleanup),
    ).rejects.toBe(failure);
    expect(cleanup).toHaveBeenCalledOnce();
    await expect(
      preservingFailure(() => {
        throw null;
      }, cleanup),
    ).rejects.toBeNull();
  });

  it("marks cleanup failure and retains the primary diagnostic", async () => {
    const primary = Object.assign(new Error("Never copy this message to the report."), {
      code: "23514",
      caseLabel,
    });
    let failure;
    try {
      await preservingFailure(
        () => {
          throw primary;
        },
        () => {
          throw new Error("Cleanup failed.");
        },
      );
    } catch (error) {
      failure = error;
    }
    expect(failure.cleanupFailed).toBe(true);
    expect(failure.cause).toBe(primary);
    expect(describeFailure(failure)).toEqual({
      status: "failed",
      failure: "SQLSTATE 23514",
      caseLabel,
    });
  });

  it("retains the case and SQLSTATE through nested cleanup failures", async () => {
    const primary = Object.assign(new Error("Private message"), { code: "42501", caseLabel });
    const rejectCleanup = () => {
      throw new Error("Cleanup failed.");
    };
    let failure;
    try {
      await preservingFailure(
        () =>
          preservingFailure(() => {
            throw primary;
          }, rejectCleanup),
        rejectCleanup,
      );
    } catch (error) {
      failure = error;
    }
    expect(describeFailure(failure)).toEqual({
      status: "failed",
      failure: "SQLSTATE 42501",
      caseLabel,
    });
  });

  it("retains a fixed staff label and SQLSTATE through nested cleanup failures", async () => {
    const staffLabel = "staff commit rejects unconsumed context";
    const primary = Object.assign(new Error("Private staff detail"), {
      code: "23514",
      caseLabel: staffLabel,
    });
    const cleanup = () => {
      throw new Error("Private cleanup detail");
    };
    let failure;
    try {
      await preservingFailure(
        () =>
          preservingFailure(() => {
            throw primary;
          }, cleanup),
        cleanup,
      );
    } catch (error) {
      failure = error;
    }
    expect(describeFailure(failure)).toEqual({
      status: "failed",
      failure: "SQLSTATE 23514",
      caseLabel: staffLabel,
    });
    expect(JSON.stringify(describeFailure(failure))).not.toContain("Private");
  });

  it("accepts fixed staff diagnostics but not staff-shaped arbitrary labels", () => {
    expect(
      describeFailure({ code: "42501", caseLabel: "staff issuance during wait is fenced" }),
    ).toEqual({
      status: "failed",
      failure: "SQLSTATE 42501",
      caseLabel: "staff issuance during wait is fenced",
    });
    expect(describeFailure({ code: "42501", caseLabel: "staff caller-supplied secret" })).toEqual({
      status: "failed",
      failure: "SQLSTATE 42501",
    });
  });

  it("retains a fixed native label and SQLSTATE through nested cleanup failures", async () => {
    const nativeLabel = "native invalid existing row aborts install and membership";
    const primary = Object.assign(new Error("Private native detail"), {
      code: "23503",
      caseLabel: nativeLabel,
    });
    const cleanup = () => {
      throw new Error("Private cleanup detail");
    };
    let failure;
    try {
      await preservingFailure(
        () =>
          preservingFailure(() => {
            throw primary;
          }, cleanup),
        cleanup,
      );
    } catch (error) {
      failure = error;
    }
    const result = describeFailure(failure);
    expect(result).toEqual({ status: "failed", failure: "SQLSTATE 23503", caseLabel: nativeLabel });
    expect(JSON.stringify(result)).not.toContain("Private");
  });

  it("accepts fixed native diagnostics but omits arbitrary native-shaped labels", () => {
    const nativeLabel = "native unrestored inheritance aborts install transaction";
    expect(describeFailure({ code: "P0001", caseLabel: nativeLabel })).toEqual({
      status: "failed",
      failure: "SQLSTATE P0001",
      caseLabel: nativeLabel,
    });
    for (const label of ["native caller-supplied secret", nativeLabel.toUpperCase()]) {
      expect(
        describeFailure({ code: "42501", caseLabel: label, message: "Private detail" }),
      ).toEqual({
        status: "failed",
        failure: "SQLSTATE 42501",
      });
    }
  });

  it("does not call unavailable prerequisites a success, and cleanup failure is failed", () => {
    const unavailable = new PostgreSQLUnavailable("Local tool absent.");
    expect(describeFailure(unavailable)).toEqual({
      status: "not-run",
      failure: "Harness/precondition/campaign failure",
    });
    expect(
      describeFailure(
        Object.assign(new Error("Cleanup failure"), {
          cleanupFailed: true,
          cause: unavailable,
        }),
      ).status,
    ).toBe("failed");
  });

  it("reports only fixed labels and SQLSTATE, never arbitrary diagnostic text", () => {
    const result = describeFailure({
      code: "private-value",
      caseLabel: "caller supplied",
      message: "secret",
    });
    expect(result).toEqual({ status: "failed", failure: "Harness/precondition/campaign failure" });
    expect(JSON.stringify(result)).not.toContain("secret");
    const cycle = Object.assign(new Error("Malformed failure"), { cleanupFailed: true });
    cycle.cause = cycle;
    expect(describeFailure(cycle).status).toBe("failed");
  });

  it("waits for client closure and clears its timer on both outcomes", async () => {
    const client = { end: vi.fn().mockResolvedValue(undefined) };
    await expect(endClient(client)).resolves.toBeUndefined();
    expect(client.end).toHaveBeenCalledOnce();
    const failure = new Error("Client close failed.");
    await expect(
      endClient({
        end() {
          throw failure;
        },
      }),
    ).rejects.toBe(failure);
  });

  it("bounds a hanging client close", async () => {
    vi.useFakeTimers();
    try {
      const promise = endClient({ end: () => new Promise(() => {}) }, 10);
      const rejected = expect(promise).rejects.toThrow("did not close");
      await vi.advanceTimersByTimeAsync(10);
      await rejected;
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
