import { describe, expect, it } from "vitest";
import { isNativeCaseLabel, parseNativeCases, runNativeCampaign } from "./sql-native-campaign.mjs";

// AUTHORED, NOT RUN. This deliberately controlled model tests runner decisions,
// not PostgreSQL locks, native referential integrity, managed Auth or grant behavior.
const names = [
  "guard",
  "snapshot",
  "memberships",
  "backend",
  "blocked-by",
  "seed",
  "target-state",
  "insert-reference",
  "delete-user",
  "update-user",
  "install-table",
  "install-invalid-table",
  "inherit-on",
  "inherit-off",
  "context-on",
  "context-off",
  "install-native-fk",
  "probe-state",
];
const fixedLabels = [
  "native delete-user waits for reference commit",
  "native reference waits for delete-user commit",
  "native delete-user waits for reference rollback",
  "native reference waits for delete-user rollback",
  "native update-user waits for reference commit",
  "native reference waits for update-user commit",
  "native update-user waits for reference rollback",
  "native reference waits for update-user rollback",
  "native install commits with exact membership restored",
  "native install outer rollback restores table and membership",
  "native invalid existing row aborts install and membership",
  "native unrestored inheritance aborts install transaction",
];
const source = (sections = names) =>
  sections.map((name) => `-- harness: ${name}\nSELECT '${name}';\n`).join("");
const sections = parseNativeCases(source());
const sqlNames = new Map([...sections].map(([name, sql]) => [sql, name]));
const memberships = [{ member: 20, grantor: 20, admin: true, set: true, inherit: false }];
const probe = {
  migrator_owned: true,
  native_validated: true,
  nondeferrable: true,
  delete_restrict: true,
  update_no_action: true,
  key_matches: true,
};
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const sqlError = (code) => Object.assign(new Error("Private synthetic upstream detail"), { code });
const state = (value) => ({ rows: [{ state: structuredClone(value) }] });
const caught = async (promise) => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("Expected runner rejection.");
};
const primary = (error) => (error.cleanupFailed ? error.cause : error);

function lab(options = {}) {
  const events = [];
  const models = [];
  const passed = [];
  const withCase = async (label, task) => {
    const model = {
      label,
      clients: [],
      users: new Set(),
      references: 0,
      pending: undefined,
      probe: null,
      leaked: false,
      pendingReady: deferred(),
    };
    models.push(model);
    const apply = (operation) => {
      if (operation === "insert-reference") model.references = 1;
      if (operation === "delete-user") model.users.delete("old");
      if (operation === "update-user") {
        model.users.delete("old");
        model.users.add("new");
      }
    };
    const release = (commit) => {
      if (!model.pending) return;
      const pending = model.pending;
      model.pending = undefined;
      if (commit) {
        pending.client.aborted = true;
        pending.result.reject(sqlError("23503"));
      } else pending.result.resolve({ rows: [], command: "INSERT" });
    };
    const open = async () => {
      const id = model.clients.length;
      events.push({ label, client: id, command: "open" });
      await options.onOpen?.({ label, id, model });
      const client = { id, operation: undefined, aborted: false, inherit: false, table: false };
      client.query = async (sql, values) => {
        const command = sqlNames.get(sql) ?? sql;
        const event = { label, client: id, command, values };
        events.push(event);
        const override = await options.onQuery?.({ ...event, model, release });
        if (override !== undefined) return override;
        if (command === "guard") return { rows: [] };
        if (command === "memberships")
          return state(
            model.leaked
              ? [
                  ...memberships,
                  { member: 99, grantor: 20, admin: false, set: true, inherit: true },
                ]
              : memberships,
          );
        if (command === "snapshot") return state({ unrelated: ["retained-fixture-history"] });
        if (command === "seed") {
          model.users.add("old");
          return { rows: [] };
        }
        if (command === "backend") return { rows: [{ pid: 100 + id }] };
        if (command === "blocked-by") {
          expect(values).toEqual([102, 101]);
          expect(model.pending?.client.id).toBe(2);
          return { rows: [{ blocked: true }] };
        }
        if (["insert-reference", "delete-user", "update-user"].includes(command)) {
          client.operation = command;
          if (id === 2) {
            const result = deferred();
            model.pending = { client, result };
            model.pendingReady.resolve();
            return result.promise;
          }
          return { rows: [] };
        }
        if (command === "target-state")
          return state({
            old_user: Number(model.users.has("old")),
            new_user: Number(model.users.has("new")),
            references: model.references,
          });
        if (command === "BEGIN") return { command: "BEGIN" };
        if (command === "SET LOCAL ROLE stratum_migrator") return { command: "SET" };
        if (command === "RESET ROLE") return { command: "RESET" };
        if (command === "install-table" || command === "install-invalid-table") {
          client.table = true;
          client.invalid = command === "install-invalid-table";
          return { rows: [] };
        }
        if (command === "inherit-on" || command === "inherit-off") {
          client.inherit = command === "inherit-on";
          return { rows: [] };
        }
        if (command === "context-on" || command === "context-off") {
          if (client.inherit !== (command === "context-on")) {
            client.aborted = true;
            throw sqlError("P0001");
          }
          return { rows: [] };
        }
        if (command === "install-native-fk") {
          if (client.invalid) {
            client.aborted = true;
            throw sqlError("23503");
          }
          client.native = true;
          return { rows: [] };
        }
        if (command === "probe-state") return state(model.probe);
        if (command === "COMMIT" || command === "ROLLBACK") {
          const commit = command === "COMMIT" && !client.aborted;
          if (commit && client.operation) apply(client.operation);
          if (commit && client.table) {
            model.probe = client.native ? probe : null;
            model.leaked = client.inherit;
          }
          if (id === 1 && client.operation) release(commit);
          client.operation = undefined;
          client.table = false;
          client.inherit = false;
          client.aborted = false;
          return { command: commit ? "COMMIT" : "ROLLBACK" };
        }
        throw new Error("Unexpected synthetic command.");
      };
      model.clients.push(client);
      return client;
    };
    try {
      return await task(open);
    } finally {
      // Synthetic outer disposal only: this is not client.end()/DROP evidence.
      release(false);
      events.push({ label, command: "dispose" });
      await options.onDispose?.(model);
    }
  };
  return {
    events,
    models,
    passed,
    run: () =>
      runNativeCampaign(
        sections,
        withCase,
        (label) => {
          events.push({ label, command: "passed" });
          passed.push(label);
        },
        { signal: options.signal },
      ),
  };
}

describe("fixed native campaign source boundaries", () => {
  it("requires exactly eighteen independently named sections", () => {
    expect([...parseNativeCases(`-- synthetic header\r\n${source()}`).keys()]).toEqual(names);
    expect(sections.size).toBe(18);
  });
  it.each(names)("rejects missing or line-comment-only %s", (name) => {
    expect(() => parseNativeCases(source(names.filter((item) => item !== name)))).toThrow(
      "absent or empty",
    );
    expect(() =>
      parseNativeCases(source().replace(`SELECT '${name}';`, "-- no statement")),
    ).toThrow("absent or empty");
  });
  it.each([
    `${source()}-- harness: unknown\nSELECT 1;`,
    `${source()}-- harness: guard\nSELECT 1;`,
    `SELECT 1;\n${source()}`,
    `\\connect elsewhere\n${source()}`,
    source().replace("SELECT 'guard';", "  \\include other.sql"),
  ])("rejects unknown, duplicate, outside-section and psql input (%#)", (text) => {
    expect(() => parseNativeCases(text)).toThrow();
  });
  it("accepts only the twelve fixed labels", () => {
    expect(fixedLabels).toHaveLength(12);
    for (const label of fixedLabels) expect(isNativeCaseLabel(label)).toBe(true);
    for (const label of [null, undefined, {}, "native caller-secret", fixedLabels[0].toUpperCase()])
      expect(isNativeCaseLabel(label)).toBe(false);
  });
});

describe("controlled native runner interleavings and installation", () => {
  it("defines eight overlaps and four installs, passing only after outer disposal", async () => {
    const fixture = lab();
    await fixture.run();
    expect(fixture.passed).toEqual(fixedLabels);
    for (const label of fixedLabels) {
      const events = fixture.events.filter((event) => event.label === label);
      expect(events.at(-2).command).toBe("dispose");
      expect(events.at(-1).command).toBe("passed");
      if (label.includes("waits")) {
        const block = events.findIndex((event) => event.command === "blocked-by");
        const release = events.findIndex(
          (event) => event.client === 1 && ["COMMIT", "ROLLBACK"].includes(event.command),
        );
        expect(block).toBeGreaterThan(-1);
        expect(release).toBeGreaterThan(block);
        const waiterCommit = events.find(
          (event) => event.client === 2 && event.command === "COMMIT",
        );
        expect(waiterCommit).toBeDefined();
      }
    }
    // Regression: reference-first ROLLBACK lets the waiting update move the UUID.
    expect(fixture.models[6].users).toEqual(new Set(["new"]));
    expect(fixture.models[6].references).toBe(0);
    expect(fixture.models[8].probe).toEqual(probe);
    for (const model of fixture.models.slice(9)) expect(model.probe).toBeNull();
    expect(fixture.models.every((model) => !model.leaked)).toBe(true);
  });
  it("rejects a contender settling during observation before holder release", async () => {
    const fixture = lab({
      onQuery: async ({ command, model, release }) => {
        if (command === "blocked-by") {
          await model.pendingReady.promise;
          release(false);
          // Deliver the stale observation after the contender's promise chain has settled.
          await new Promise((resolve) => setImmediate(resolve));
          return { rows: [{ blocked: true }] };
        }
      },
    });
    const failure = await caught(fixture.run());
    expect(primary(failure).caseLabel).toBe(fixedLabels[0]);
    expect(fixture.passed).toEqual([]);
    expect(fixture.events.some((event) => event.client === 1 && event.command === "COMMIT")).toBe(
      false,
    );
  });
  it("does not replace required blocking observation with an unsettled promise", async () => {
    const controller = new AbortController();
    const fixture = lab({
      signal: controller.signal,
      onQuery: ({ command }) => {
        if (command === "blocked-by") {
          controller.abort(new Error("Private cancellation reason"));
          return { rows: [{ blocked: false }] };
        }
      },
    });
    await caught(fixture.run());
    expect(fixture.passed).toEqual([]);
    expect(
      fixture.events.filter((event) => event.command === "ROLLBACK").map((event) => event.client),
    ).toEqual([0, 1, 2]);
    expect(fixture.events.at(-1).command).toBe("dispose");
  });
  it.each(["holder", "aborted-waiter", "aborted-installer"])(
    "rejects wrong %s command acknowledgement",
    async (kind) => {
      const fixture = lab({
        onQuery: ({ label, client, command }) => {
          if (command !== "COMMIT") return;
          if (kind === "holder" && client === 1 && label === fixedLabels[0])
            return { command: "ROLLBACK" };
          if (kind === "aborted-waiter" && client === 2) return { command: "COMMIT" };
          if (kind === "aborted-installer" && client === 1 && label === fixedLabels[10])
            return { command: "COMMIT" };
        },
      });
      const failure = await caught(fixture.run());
      expect(primary(failure).caseLabel).toBe(
        kind === "aborted-installer" ? fixedLabels[10] : fixedLabels[0],
      );
      expect(fixture.passed).not.toContain(primary(failure).caseLabel);
    },
  );
  it("rejects changed unrelated fixture projections", async () => {
    let snapshots = 0;
    const fixture = lab({
      onQuery: ({ command }) => {
        if (command === "snapshot" && ++snapshots === 2) return state({ unrelated: ["changed"] });
      },
    });
    await caught(fixture.run());
    expect(fixture.passed).toEqual([]);
  });
});

describe("native failure capture and cleanup decisions", () => {
  it.each(["open", "guard", "memberships", "seed"])(
    "sanitizes initial %s failure and disposes without passing",
    async (stage) => {
      let injected = false;
      const fixture = lab({
        onOpen: ({ id }) => {
          if (stage === "open" && id === 0) throw sqlError("42501");
        },
        onQuery: ({ command }) => {
          if (!injected && command === stage) {
            injected = true;
            throw sqlError("42501");
          }
        },
      });
      const failure = await caught(fixture.run());
      expect(failure.cleanupFailed).not.toBe(true);
      expect(failure.code).toBe("42501");
      expect(failure.caseLabel).toBe(fixedLabels[0]);
      expect(failure.cause).toBeUndefined();
      expect(failure.message).not.toContain("Private");
      expect(fixture.passed).toEqual([]);
      expect(fixture.events.at(-1).command).toBe("dispose");
      if (stage !== "open")
        expect(fixture.events.filter((event) => event.command === "guard")).toHaveLength(2);
    },
  );
  it("retains primary SQLSTATE while attempting remaining cleanup after rejection", async () => {
    const fixture = lab({
      onQuery: ({ command, client }) => {
        if (command === "blocked-by") throw sqlError("42501");
        if (command === "ROLLBACK" && client === 1) throw sqlError("08006");
      },
    });
    const failure = await caught(fixture.run());
    expect(failure.cleanupFailed).toBe(true);
    expect(failure.cause.code).toBe("42501");
    expect(failure.cause.caseLabel).toBe(fixedLabels[0]);
    expect(failure.cause.cause).toBeUndefined();
    expect(
      fixture.events.filter((event) => event.command === "ROLLBACK").map((event) => event.client),
    ).toEqual([0, 1, 2]);
    expect(fixture.events.filter((event) => event.command === "memberships")).toHaveLength(2);
    expect(fixture.events.filter((event) => event.command === "guard")).toHaveLength(2);
    expect(fixture.passed).toEqual([]);
  });
  it("marks cleanup-only failure, without adopting its private diagnostics", async () => {
    const fixture = lab({
      onQuery: ({ command, client }) => {
        if (command === "ROLLBACK" && client === 0) throw sqlError("08006");
      },
    });
    const failure = await caught(fixture.run());
    expect(failure.cleanupFailed).toBe(true);
    expect(failure.cause.caseLabel).toBe(fixedLabels[0]);
    expect(failure.cause.code).toBeUndefined();
    expect(failure.cause.message).not.toContain("Private");
    expect(fixture.passed).toEqual([]);
  });
  it("detects exact membership leakage and never emits a repair grant", async () => {
    const fixture = lab({
      onQuery: ({ command, client, model }) => {
        if (command === "ROLLBACK" && client === 0) model.leaked = true;
      },
    });
    const failure = await caught(fixture.run());
    expect(failure.cleanupFailed).toBe(true);
    expect(fixture.models[0].leaked).toBe(true);
    expect(
      fixture.events.some((event) => ["inherit-on", "inherit-off"].includes(event.command)),
    ).toBe(false);
    expect(fixture.events.filter((event) => event.command === "guard")).toHaveLength(2);
    expect(fixture.passed).toEqual([]);
  });
  it("keeps a completed case unpassed while outer cleanup is pending or fails", async () => {
    const disposing = deferred();
    const entered = deferred();
    const fixture = lab({
      onDispose: async () => {
        entered.resolve();
        await disposing.promise;
      },
    });
    const failure = caught(fixture.run());
    await entered.promise;
    expect(fixture.passed).toEqual([]);
    disposing.reject(
      Object.assign(new Error("Private outer cleanup detail"), { cleanupFailed: true }),
    );
    const error = await failure;
    expect(error.cleanupFailed).toBe(true);
    expect(error.cause.caseLabel).toBe(fixedLabels[0]);
    expect(error.cause.message).not.toContain("Private");
    expect(fixture.passed).toEqual([]);
  });
  it("does not pass when cancelled after outer disposal", async () => {
    const controller = new AbortController();
    const fixture = lab({ signal: controller.signal, onDispose: () => controller.abort() });
    await caught(fixture.run());
    expect(fixture.passed).toEqual([]);
    expect(fixture.events.at(-1).command).toBe("dispose");
  });
});
