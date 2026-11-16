import assert from "node:assert/strict";
import { setTimeout as pause } from "node:timers/promises";

// Fixed synthetic source only. NOT RUN; fake-client regressions are not SQL evidence.
const requiredSections = Object.freeze([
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
]);
const overlaps = Object.freeze(
  ["delete-user", "update-user"].flatMap((mutation) =>
    ["COMMIT", "ROLLBACK"].flatMap((decision) => [
      {
        first: "insert-reference",
        second: mutation,
        mutation,
        decision,
        label: `native ${mutation} waits for reference ${decision.toLowerCase()}`,
      },
      {
        first: mutation,
        second: "insert-reference",
        mutation,
        decision,
        label: `native reference waits for ${mutation} ${decision.toLowerCase()}`,
      },
    ]),
  ),
);
const installations = Object.freeze([
  { label: "native install commits with exact membership restored", decision: "COMMIT" },
  { label: "native install outer rollback restores table and membership", decision: "ROLLBACK" },
  { label: "native invalid existing row aborts install and membership", failure: "23503" },
  { label: "native unrestored inheritance aborts install transaction", failure: "P0001" },
]);
const labels = new Set([...overlaps, ...installations].map((item) => item.label));

export function isNativeCaseLabel(value) {
  return typeof value === "string" && labels.has(value);
}

export function parseNativeCases(text) {
  const sections = new Map();
  let active;
  for (const line of text.split(/\r?\n/)) {
    const marker = /^-- harness: ([a-z-]+)$/.exec(line);
    if (marker) {
      if (!requiredSections.includes(marker[1]) || sections.has(marker[1]))
        throw new Error("Unknown or duplicate fixed native SQL section.");
      active = marker[1];
      sections.set(active, "");
    } else if (active) {
      if (/^\s*\\/.test(line)) throw new Error("psql commands are not accepted by this harness.");
      sections.set(active, `${sections.get(active)}${line}\n`);
    } else if (line.trim() && !/^\s*--/.test(line)) {
      throw new Error("Campaign SQL must belong to a fixed section.");
    }
  }
  for (const name of requiredSections) {
    if (
      !sections
        .get(name)
        ?.replace(/^\s*--.*$/gm, "")
        .trim()
    )
      throw new Error("A required native SQL section is absent or empty.");
  }
  return sections;
}

const settled = (promise) =>
  promise.then(
    (value) => ({ value }),
    (error) => ({ error }),
  );

export async function runNativeCampaign(sections, withCase, passed, { signal } = {}) {
  const active = () => signal?.throwIfAborted();
  const query = (client, section, values) => {
    active();
    return client.query(sections.get(section), values);
  };
  const observation = async (client, section) => (await query(client, section)).rows[0].state;
  const command = async (client, sql, expected = sql) => {
    active();
    assert.equal((await client.query(sql)).command, expected);
  };
  const campaignCase = async (label, task) => {
    active();
    const sanitize = (cause) => {
      let primary = cause;
      let cleanupFailed = false;
      const seen = new Set();
      while (primary?.cleanupFailed && !seen.has(primary)) {
        cleanupFailed = true;
        seen.add(primary);
        if (primary.cause === undefined) break;
        primary = primary.cause;
      }
      const error = new Error("Synthetic native SQL campaign case failed.");
      error.caseLabel = label;
      if (/^[A-Z0-9]{5}$/.test(primary?.code ?? "")) error.code = primary.code;
      if (!cleanupFailed) return error;
      return Object.assign(
        new Error("Synthetic native SQL cleanup did not finish.", {
          cause: error,
        }),
        { cleanupFailed: true },
      );
    };
    try {
      await withCase(label, async (open) => {
        active();
        const clients = [];
        const trackedOpen = async () => {
          active();
          const client = await open();
          clients.push(client);
          return client;
        };
        let observer;
        let edges;
        let failed = false;
        let failure;
        try {
          observer = await trackedOpen();
          await query(observer, "guard");
          edges = await observation(observer, "memberships");
          await task(trackedOpen, observer);
        } catch (cause) {
          failed = true;
          failure = sanitize(cause);
        }
        // Memberships are CLUSTER GLOBAL: dropping this database is not cleanup.
        // Roll back holder before waiter (opened in that order). Cancellation
        // must not skip cleanup; one failure must not skip the remaining attempts.
        let cleanupFailed = false;
        const attempt = async (cleanup) => {
          try {
            await cleanup();
          } catch {
            cleanupFailed = true;
          }
        };
        for (const client of clients) await attempt(() => client.query("ROLLBACK"));
        if (observer) {
          if (edges !== undefined)
            await attempt(async () => {
              assert.deepEqual(
                (await observer.query(sections.get("memberships"))).rows[0].state,
                edges,
              );
            });
          await attempt(() => observer.query(sections.get("guard")));
        }
        // Never repair a leaked grant to hide failure. Preserve the primary
        // sanitized SQLSTATE while reporting unsuccessful cleanup separately.
        if (cleanupFailed)
          throw Object.assign(
            new Error("Synthetic native SQL cleanup did not finish.", {
              cause: failed ? failure : undefined,
            }),
            { cleanupFailed: true },
          );
        if (failed) throw failure;
      });
      active();
      passed(label);
    } catch (cause) {
      throw sanitize(cause);
    }
  };
  const waitForBlock = async (observer, waiterPid, holderPid, pending) => {
    const deadline = Date.now() + 5_000;
    do {
      active();
      if (pending.done) assert.fail("Native contender settled before demonstrated blocking.");
      const row = (await query(observer, "blocked-by", [waiterPid, holderPid])).rows[0];
      active();
      // The contender can finish while the observation query is awaiting its reply.
      if (pending.done) assert.fail("Native contender settled during blocking observation.");
      if (row.blocked === true) return;
      await pause(20, undefined, { signal });
    } while (Date.now() < deadline);
    assert.fail("Native contender did not demonstrably wait on the holder's transaction lock.");
  };

  for (const item of overlaps) {
    await campaignCase(item.label, async (open, observer) => {
      const before = await observation(observer, "snapshot");
      await query(observer, "seed");
      const holder = await open();
      const waiter = await open();
      const holderPid = (await query(holder, "backend")).rows[0].pid;
      const waiterPid = (await query(waiter, "backend")).rows[0].pid;
      await command(holder, "BEGIN");
      await query(holder, item.first);
      await command(waiter, "BEGIN");
      const pending = { done: false };
      const result = settled(query(waiter, item.second)).then((outcome) => {
        pending.done = true;
        return outcome;
      });
      await waitForBlock(observer, waiterPid, holderPid, pending);
      assert.equal(pending.done, false);
      await command(holder, item.decision);
      const outcome = await result;
      if (item.decision === "COMMIT") {
        assert.equal(outcome.error?.code, "23503");
        // COMMIT of an aborted transaction must report ROLLBACK, not success.
        await command(waiter, "COMMIT", "ROLLBACK");
      } else {
        assert.equal(outcome.error, undefined);
        await command(waiter, "COMMIT");
      }
      const referenceWins =
        item.first === "insert-reference"
          ? item.decision === "COMMIT"
          : item.decision === "ROLLBACK";
      assert.deepEqual(await observation(observer, "target-state"), {
        old_user: referenceWins ? 1 : 0,
        new_user: !referenceWins && item.mutation === "update-user" ? 1 : 0,
        references: referenceWins ? 1 : 0,
      });
      assert.deepEqual(await observation(observer, "snapshot"), before);
    });
  }

  for (const item of installations) {
    await campaignCase(item.label, async (open, observer) => {
      const before = await observation(observer, "snapshot");
      const edges = await observation(observer, "memberships");
      assert.equal(await observation(observer, "probe-state"), null);
      const installer = await open();
      await command(installer, "BEGIN");
      await command(installer, "SET LOCAL ROLE stratum_migrator", "SET");
      await query(installer, item.failure === "23503" ? "install-invalid-table" : "install-table");
      await command(installer, "RESET ROLE", "RESET");
      await query(installer, "context-off");
      await query(installer, "inherit-on");
      await query(installer, "context-on");
      if (item.failure === "23503") {
        const outcome = await settled(query(installer, "install-native-fk"));
        assert.equal(outcome.error?.code, "23503");
        await command(installer, "COMMIT", "ROLLBACK");
      } else {
        await query(installer, "install-native-fk");
        if (item.failure) {
          const outcome = await settled(query(installer, "context-off"));
          assert.equal(outcome.error?.code, item.failure);
          await command(installer, "COMMIT", "ROLLBACK");
        } else {
          await query(installer, "inherit-off");
          await query(installer, "context-off");
          await command(installer, item.decision);
        }
      }
      assert.deepEqual(await observation(observer, "memberships"), edges);
      assert.deepEqual(await observation(observer, "snapshot"), before);
      assert.deepEqual(
        await observation(observer, "probe-state"),
        item.decision === "COMMIT"
          ? {
              migrator_owned: true,
              native_validated: true,
              nondeferrable: true,
              delete_restrict: true,
              update_no_action: true,
              key_matches: true,
            }
          : null,
      );
    });
  }
}
