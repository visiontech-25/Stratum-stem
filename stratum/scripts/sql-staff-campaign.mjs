import assert from "node:assert/strict";
import { setTimeout as pause } from "node:timers/promises";
import { expectSqlstate } from "./sql-owner-campaign.mjs";

// Operator-only synthetic infrastructure. No request-selected SQL or authority.
// Authored with regression source; execution is deferred to final verification.
const requiredSections = Object.freeze([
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
]);
const operations = Object.freeze([
  { name: "list", bind: "bind-list", action: "list", operation: "sessions.list" },
  { name: "logout", bind: "bind-logout", action: "logout", operation: "sessions.logout" },
  {
    name: "revoke",
    prepare: "prepare-revoke",
    bind: "bind-revoke",
    action: "revoke",
    operation: "sessions.revoke",
  },
  {
    name: "all",
    prepare: "prepare-all",
    bind: "bind-all",
    action: "revoke-all",
    operation: "sessions.revoke_all",
  },
]);
const admissionRaces = Object.freeze([
  { name: "tuple", first: "admit-first", second: "admit-second", code: "23505", count: 3 },
  {
    name: "cap",
    prepare: "prepare-cap",
    first: "admit-cap-first",
    second: "admit-cap-second",
    code: "54000",
    count: 10,
  },
]);
const freshnessCases = Object.freeze([
  ["expire-auth", "bind-list"],
  ["invalidate-issuance", "bind-list"],
  ["expire-private", "bind-list"],
  ["idle-private", "bind-list"],
  ["invalidate-factor", "bind-list"],
  ["expire-grant", "bind-revoke", "prepare-revoke"],
  ["expire-challenge", "record-step-up", "prepare-challenge"],
  ["expire-unadmitted-auth", "admit-first"],
  ["invalidate-unadmitted-issuance", "admit-first"],
]);
const staffCaseLabels = new Set([
  "staff commit rejects unconsumed context",
  "staff commit rejects unfinished consumed context",
  "staff backend replaces only its own spent receipt",
  "staff rollback restores prior receipt",
  "staff same transaction cannot rebind after finish",
  "staff early constraints retain spent receipt",
  "staff context cannot cross backend",
  "staff context cannot cross transaction",
  "staff prior transaction forgery cannot authorize",
  "staff receipts are sampled after observed wait",
  "staff audit failure restores admission",
  "staff audit failure restores step-up",
  "staff audit failure restores replacement grant",
  ...operations.flatMap(({ name }) => [
    `staff ${name} commits with finished receipt`,
    `staff ${name} outer rollback restores full state`,
    `staff ${name} audit failure restores full state`,
  ]),
  ...admissionRaces.flatMap(({ name }) => [
    `staff ${name} admission contender after COMMIT`,
    `staff ${name} admission contender after ROLLBACK`,
  ]),
  "staff challenge replay contender after COMMIT",
  "staff challenge replay contender after ROLLBACK",
  "staff grant consumption contender after COMMIT",
  "staff grant consumption contender after ROLLBACK",
  "staff logout precedes waiting authorization",
  "staff single revoke precedes waiting authorization",
  "staff all revoke precedes waiting admission",
  "staff all revoke precedes waiting authorization",
  "staff admission rolls back before waiting all revoke",
  "staff issuance during wait is fenced",
  ...freshnessCases.map(([mutation]) => `staff freshness after observed wait ${mutation}`),
]);

export function isStaffCaseLabel(value) {
  return typeof value === "string" && staffCaseLabels.has(value);
}

export function parseStaffCases(text) {
  const sections = new Map();
  let active;
  for (const line of text.split(/\r?\n/)) {
    const marker = /^-- harness: ([a-z-]+)$/.exec(line);
    if (marker) {
      if (!requiredSections.includes(marker[1]) || sections.has(marker[1]))
        throw new Error("Unknown or duplicate fixed staff SQL campaign section.");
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
    const sql = sections.get(name);
    if (!sql || !sql.replace(/^\s*--.*$/gm, "").trim())
      throw new Error("A required staff SQL campaign section is absent or empty.");
  }
  return sections;
}

function settled(promise) {
  // Attach rejection handling immediately, before observing/releasing a lock.
  return promise.then(
    (value) => ({ value }),
    (error) => ({ error, rejected: true }),
  );
}

function caseFailure(error, label) {
  const seen = new Set();
  let primary = error;
  let cleanupFailed = false;
  while (primary?.cleanupFailed) {
    cleanupFailed = true;
    if (primary.cause === undefined || seen.has(primary)) break;
    seen.add(primary);
    primary = primary.cause;
  }
  const failure = new Error("Synthetic staff SQL campaign case failed.");
  failure.caseLabel = label;
  if (/^[A-Z0-9]{5}$/.test(primary?.code ?? "")) failure.code = primary.code;
  if (!cleanupFailed) return failure;
  const cleanup = new Error("Synthetic staff SQL campaign cleanup failed.", { cause: failure });
  cleanup.cleanupFailed = true;
  return cleanup;
}

const rows = (state, key) => state[key] ?? [];
function onlyChanges(before, after, allowed) {
  assert.deepEqual(
    Object.keys(after).sort(),
    Object.keys(before).sort(),
    "Snapshot shape changed.",
  );
  for (const key of Object.keys(before)) {
    if (!allowed.includes(key))
      assert.deepEqual(after[key], before[key], `Unexpected change in ${key}.`);
  }
}
function auditAdded(before, after, operation) {
  const previous = rows(before, "audit");
  const current = rows(after, "audit");
  assert.equal(
    current.length,
    previous.length + 1,
    "Exactly one required audit event must commit.",
  );
  for (const event of previous)
    assert.deepEqual(
      current.find((candidate) => candidate.id === event.id),
      event,
      "Existing audit changed.",
    );
  const added = current.filter((event) => !previous.some((candidate) => candidate.id === event.id));
  assert.equal(added.length, 1);
  assert.equal(added[0].operation, operation);
}
function fixture(state, name) {
  const result = rows(state, "staff_fixture_sessions").find((row) => row.fixture_name === name);
  assert.ok(result, "Required synthetic session mapping is absent.");
  return result;
}
function finished(state, transaction) {
  assert.equal(state.context_count, 0);
  assert.equal(state.context, null);
  assert.equal(
    state.finished_valid,
    true,
    "A finite, ordered, consumed and finished receipt is required.",
  );
  assert.equal(String(state.receipt.transaction_id), transaction);
}
function admittedOnce(before, after) {
  onlyChanges(before, after, ["sessions", "audit"]);
  const old = rows(before, "sessions");
  const current = rows(after, "sessions");
  assert.equal(current.length, old.length + 1);
  for (const session of old)
    assert.deepEqual(
      current.find((candidate) => candidate.id === session.id),
      session,
    );
  auditAdded(before, after, "sessions.admit");
}
function recordedOnce(before, after) {
  onlyChanges(before, after, ["step_up", "staff_mfa", "audit"]);
  assert.equal(rows(after, "staff_mfa").length, rows(before, "staff_mfa").length + 1);
  auditAdded(before, after, "sessions.step_up");
}
function operationCommitted(before, after, config) {
  onlyChanges(before, after, [
    "sessions",
    "step_up",
    "staff_receipts",
    "audit",
    "staff_auth_denials",
    "staff_identity_denials",
  ]);
  assert.equal(rows(after, "operation_contexts").length, 0);
  auditAdded(before, after, config.operation);
  const actor = fixture(before, "owner-current");
  const target = fixture(before, "owner-other");
  for (const previous of rows(before, "sessions")) {
    const current = rows(after, "sessions").find((row) => row.id === previous.id);
    assert.ok(current, "Session history must not be deleted.");
    const revoked =
      config.name === "all"
        ? previous.user_id === actor.user_id
        : config.name === "logout"
          ? previous.id === actor.session_id
          : config.name === "revoke" && previous.id === target.session_id;
    const expected = { ...previous };
    if (previous.id === actor.session_id) expected.last_seen_at = current.last_seen_at;
    if (revoked) {
      assert.ok(current.revoked_at, "Target session must have a durable revocation.");
      expected.revoked_at = current.revoked_at;
    }
    assert.deepEqual(current, expected, "Unexpected session mutation.");
  }
  if (config.name === "list") {
    assert.deepEqual(after.step_up, before.step_up);
    assert.deepEqual(after.staff_auth_denials, before.staff_auth_denials);
    assert.deepEqual(after.staff_identity_denials, before.staff_identity_denials);
    return;
  }
  const deniedTuples =
    config.name === "all"
      ? rows(before, "sessions").filter((row) => row.user_id === actor.user_id)
      : [
          rows(before, "sessions").find(
            (row) => row.id === (config.name === "logout" ? actor.session_id : target.session_id),
          ),
        ];
  assert.equal(
    rows(after, "staff_auth_denials").length,
    rows(before, "staff_auth_denials").length +
      new Set(deniedTuples.map((row) => row.auth_session_id)).size,
  );
  for (const session of deniedTuples) {
    const denial = rows(after, "staff_auth_denials").find(
      (row) => row.user_id === actor.user_id && row.auth_session_id === session.auth_session_id,
    );
    assert.ok(denial?.revoked_at);
    assert.equal(
      denial.reason,
      config.name === "all"
        ? "all_sessions"
        : config.name === "logout"
          ? "logout"
          : "single_session",
    );
  }
  for (const grant of rows(before, "step_up")) {
    const current = rows(after, "step_up").find(
      (row) =>
        row.session_digest === grant.session_digest &&
        row.operation === grant.operation &&
        row.target_key === grant.target_key,
    );
    assert.ok(current, "Revocation must retain grant/replay history.");
    const expected = { ...grant };
    if (
      grant.session_digest === actor.handle_digest &&
      config.prepare &&
      grant.operation === config.operation &&
      grant.target_key === (config.name === "all" ? actor.user_id : target.session_id)
    ) {
      assert.ok(current.consumed_at);
      expected.consumed_at = current.consumed_at;
    }
    if (deniedTuples.some((session) => session.handle_digest === grant.session_digest)) {
      assert.ok(current.revoked_at);
      expected.revoked_at = current.revoked_at;
    }
    assert.deepEqual(current, expected);
  }
  if (config.name !== "all")
    assert.deepEqual(after.staff_identity_denials, before.staff_identity_denials);
  else {
    const fence = rows(after, "staff_identity_denials");
    assert.equal(fence.length, 1);
    assert.equal(fence[0].user_id, actor.user_id);
    assert.equal(String(fence[0].generation), "1");
    assert.equal(fence[0].reason, "all_sessions");
    assert.ok(fence[0].auth_sessions_issued_through);
  }
}

export async function runStaffCampaign(sections, withCase, passed, { signal } = {}) {
  const active = () => signal?.throwIfAborted();
  const query = (client, name, values) => {
    active();
    assert.ok(
      requiredSections.includes(name) && sections.has(name),
      "A fixed staff SQL section is required.",
    );
    return client.query(sections.get(name), values);
  };
  const snapshot = async (client) => (await query(client, "snapshot")).rows[0].state;
  const sameState = async (client, before) =>
    assert.deepEqual(await snapshot(client), before, "Complete staff state must be restored.");
  const backend = async (client) => (await query(client, "backend")).rows[0].pid;
  const backendState = async (client, pid) => (await query(client, "backend-state", [pid])).rows[0];
  const begin = async (client) => {
    const result = await client.query("BEGIN");
    assert.equal(result.command, "BEGIN");
    return (await query(client, "transaction")).rows[0].id;
  };
  const end = async (client, command) => {
    assert.ok(command === "COMMIT" || command === "ROLLBACK");
    assert.equal((await client.query(command)).command, command);
  };
  const run = async (label, task) => {
    assert.ok(isStaffCaseLabel(label), "A fixed staff case label is required.");
    try {
      active();
      await withCase(label, async (open) => {
        active();
        const observer = await open();
        await query(observer, "fixture-state");
        await task(open, observer);
      });
      active();
      passed(label); // withCase has awaited connection/database cleanup.
    } catch (error) {
      throw caseFailure(error, label);
    }
  };
  const waitForBlock = async (observer, waiterPid, holderPid) => {
    const deadline = Date.now() + 5_000;
    do {
      active();
      if ((await query(observer, "blocked-by", [waiterPid, holderPid])).rows[0].blocked === true)
        return;
      await pause(20, undefined, { signal });
    } while (Date.now() < deadline);
    assert.fail("Contender did not demonstrably wait for the exact authority lock.");
  };
  const rejected = async (pending, expected) => {
    const result = await pending;
    assert.equal(result.rejected, true, "Waiting operation unexpectedly succeeded.");
    await expectSqlstate(() => Promise.reject(result.error), expected);
  };
  const succeeded = async (pending) => {
    const result = await pending;
    if (result.rejected) throw result.error;
    return result.value;
  };
  const prepared = async (client, section) => {
    if (section) await query(client, section);
  };
  const completeList = async (writer) => {
    const transaction = await begin(writer);
    await query(writer, "bind-list");
    await query(writer, "list");
    await end(writer, "COMMIT");
    return transaction;
  };

  for (const consumed of [false, true]) {
    await run(
      consumed
        ? "staff commit rejects unfinished consumed context"
        : "staff commit rejects unconsumed context",
      async (open, observer) => {
        const writer = await open();
        const before = await snapshot(observer);
        await begin(writer);
        await query(writer, "bind-list");
        if (consumed) await query(writer, "consume-list");
        await expectSqlstate(() => writer.query("COMMIT"), "23514");
        await writer.query("ROLLBACK");
        await sameState(observer, before);
      },
    );
  }

  for (const config of operations) {
    for (const commit of [true, false]) {
      await run(
        commit
          ? `staff ${config.name} commits with finished receipt`
          : `staff ${config.name} outer rollback restores full state`,
        async (open, observer) => {
          await prepared(observer, config.prepare);
          const writer = await open();
          const pid = await backend(writer);
          const before = await snapshot(observer);
          const transaction = await begin(writer);
          await query(writer, config.bind);
          await query(writer, config.action);
          finished(await backendState(writer, pid), transaction);
          await end(writer, commit ? "COMMIT" : "ROLLBACK");
          if (!commit) await sameState(observer, before);
          else {
            finished(await backendState(observer, pid), transaction);
            operationCommitted(before, await snapshot(observer), config);
          }
        },
      );
    }
    await run(`staff ${config.name} audit failure restores full state`, async (open, observer) => {
      await prepared(observer, config.prepare);
      await query(observer, `reject-${config.name}-audit`);
      const writer = await open();
      const before = await snapshot(observer);
      await begin(writer);
      await query(writer, config.bind); // Bind MUST succeed before injected audit failure.
      await expectSqlstate(() => query(writer, config.action), "23514");
      await end(writer, "ROLLBACK");
      await sameState(observer, before);
    });
  }

  await run("staff backend replaces only its own spent receipt", async (open, observer) => {
    const writer = await open();
    const other = await open();
    const pid = await backend(writer);
    const otherPid = await backend(other);
    const first = await completeList(writer);
    await completeList(other);
    const preserved = await backendState(observer, otherPid);
    const prior = await backendState(observer, pid);
    finished(prior, first);
    const second = await completeList(writer);
    assert.notEqual(second, first);
    finished(await backendState(observer, pid), second);
    assert.deepEqual(await backendState(observer, otherPid), preserved);
    assert.equal(rows(await snapshot(observer), "staff_receipts").length, 2);
  });

  await run("staff rollback restores prior receipt", async (open, observer) => {
    const writer = await open();
    await completeList(writer);
    const before = await snapshot(observer);
    await begin(writer);
    await query(writer, "bind-list");
    await query(writer, "list");
    await end(writer, "ROLLBACK");
    await sameState(observer, before);
  });

  for (const early of [false, true]) {
    await run(
      early
        ? "staff early constraints retain spent receipt"
        : "staff same transaction cannot rebind after finish",
      async (open, observer) => {
        const writer = await open();
        const pid = await backend(writer);
        const before = await snapshot(observer);
        const transaction = await begin(writer);
        await query(writer, "bind-list");
        await query(writer, "list");
        if (early) await query(writer, "force-constraints");
        finished(await backendState(writer, pid), transaction);
        await expectSqlstate(() => query(writer, "bind-list"), "42501");
        await end(writer, "ROLLBACK");
        await sameState(observer, before);
      },
    );
  }

  await run("staff context cannot cross backend", async (open, observer) => {
    const writer = await open();
    const stranger = await open();
    const before = await snapshot(observer);
    await begin(writer);
    await query(writer, "bind-list");
    await begin(stranger);
    await expectSqlstate(() => query(stranger, "require-context"), "42501");
    await end(stranger, "ROLLBACK");
    await end(writer, "ROLLBACK");
    await sameState(observer, before);
  });

  await run("staff context cannot cross transaction", async (open, observer) => {
    const writer = await open();
    await completeList(writer);
    const before = await snapshot(observer);
    await begin(writer);
    await expectSqlstate(() => query(writer, "require-context"), "42501");
    await end(writer, "ROLLBACK");
    await sameState(observer, before);
  });

  await run("staff prior transaction forgery cannot authorize", async (open, observer) => {
    const writer = await open();
    await completeList(writer);
    const before = await snapshot(observer);
    await begin(writer);
    await query(writer, "prior-transaction-context"); // FK-valid setup MUST succeed.
    await expectSqlstate(() => query(writer, "require-context"), "42501");
    await end(writer, "ROLLBACK");
    await sameState(observer, before);
  });

  for (const config of [
    {
      label: "staff audit failure restores admission",
      fault: "reject-admit-audit",
      action: "admit-first",
    },
    {
      label: "staff audit failure restores step-up",
      prepare: "prepare-challenge",
      fault: "reject-step-up-audit",
      action: "record-step-up",
    },
    {
      label: "staff audit failure restores replacement grant",
      prepare: "prepare-revoke",
      replacement: "prepare-replacement-challenge",
      fault: "reject-step-up-audit",
      action: "record-replacement-step-up",
    },
  ]) {
    await run(config.label, async (open, observer) => {
      await prepared(observer, config.prepare);
      await prepared(observer, config.replacement);
      await query(observer, config.fault);
      const before = await snapshot(observer);
      const writer = await open();
      await begin(writer);
      await expectSqlstate(() => query(writer, config.action), "23514");
      await end(writer, "ROLLBACK");
      await sameState(observer, before);
    });
  }

  for (const config of admissionRaces) {
    for (const command of ["COMMIT", "ROLLBACK"]) {
      await run(
        `staff ${config.name} admission contender after ${command}`,
        async (open, observer) => {
          await prepared(observer, config.prepare);
          const holder = await open();
          const waiter = await open();
          const holderPid = await backend(holder);
          const waiterPid = await backend(waiter);
          const before = await snapshot(observer);
          await begin(holder);
          await query(holder, config.first);
          await begin(waiter);
          const pending = settled(query(waiter, config.second));
          await waitForBlock(observer, waiterPid, holderPid);
          await end(holder, command);
          if (command === "COMMIT") {
            const winner = await snapshot(observer);
            admittedOnce(before, winner);
            await rejected(pending, config.code);
            await end(waiter, "ROLLBACK");
            await sameState(observer, winner);
          } else {
            await succeeded(pending);
            await end(waiter, "COMMIT");
            admittedOnce(before, await snapshot(observer));
          }
          assert.equal((await query(observer, "admission-count")).rows[0].admitted, config.count);
        },
      );
    }
  }

  for (const command of ["COMMIT", "ROLLBACK"]) {
    await run(`staff challenge replay contender after ${command}`, async (open, observer) => {
      await query(observer, "prepare-challenge");
      const before = await snapshot(observer);
      const holder = await open();
      const waiter = await open();
      const holderPid = await backend(holder);
      const waiterPid = await backend(waiter);
      await begin(holder);
      await query(holder, "record-step-up");
      await begin(waiter);
      const pending = settled(query(waiter, "record-step-up"));
      await waitForBlock(observer, waiterPid, holderPid);
      await end(holder, command);
      if (command === "COMMIT") {
        const winner = await snapshot(observer);
        recordedOnce(before, winner);
        await rejected(pending, "23505");
        await end(waiter, "ROLLBACK");
        await sameState(observer, winner);
      } else {
        await succeeded(pending);
        await end(waiter, "COMMIT");
        recordedOnce(before, await snapshot(observer));
      }
    });

    await run(`staff grant consumption contender after ${command}`, async (open, observer) => {
      await query(observer, "prepare-revoke");
      const before = await snapshot(observer);
      const holder = await open();
      const waiter = await open();
      const holderPid = await backend(holder);
      const waiterPid = await backend(waiter);
      await begin(holder);
      await query(holder, "bind-revoke");
      await query(holder, "revoke");
      await begin(waiter);
      const transaction = (await query(waiter, "transaction")).rows[0].id;
      const pending = settled(query(waiter, "bind-revoke"));
      await waitForBlock(observer, waiterPid, holderPid);
      await end(holder, command);
      if (command === "COMMIT") {
        const winner = await snapshot(observer);
        operationCommitted(before, winner, operations[2]);
        await rejected(pending, "42501");
        await end(waiter, "ROLLBACK");
        await sameState(observer, winner);
      } else {
        await succeeded(pending);
        await query(waiter, "revoke");
        await end(waiter, "COMMIT");
        finished(await backendState(observer, waiterPid), transaction);
        operationCommitted(before, await snapshot(observer), operations[2]);
      }
    });
  }

  for (const config of [
    {
      label: "staff logout precedes waiting authorization",
      operation: operations[1],
      waiting: "bind-list",
    },
    {
      label: "staff single revoke precedes waiting authorization",
      operation: operations[2],
      waiting: "bind-other-list",
    },
    {
      label: "staff all revoke precedes waiting admission",
      operation: operations[3],
      waiting: "admit-first",
    },
    {
      label: "staff all revoke precedes waiting authorization",
      operation: operations[3],
      waiting: "bind-other-list",
    },
  ]) {
    await run(config.label, async (open, observer) => {
      await prepared(observer, config.operation.prepare);
      const before = await snapshot(observer);
      const holder = await open();
      const waiter = await open();
      const holderPid = await backend(holder);
      const waiterPid = await backend(waiter);
      await begin(holder);
      await query(holder, config.operation.bind);
      await query(holder, config.operation.action);
      await begin(waiter);
      const pending = settled(query(waiter, config.waiting));
      await waitForBlock(observer, waiterPid, holderPid);
      await end(holder, "COMMIT");
      const winner = await snapshot(observer);
      operationCommitted(before, winner, config.operation);
      await rejected(pending, "42501");
      await end(waiter, "ROLLBACK");
      await sameState(observer, winner);
    });
  }

  await run("staff admission rolls back before waiting all revoke", async (open, observer) => {
    await query(observer, "prepare-all");
    const before = await snapshot(observer);
    const holder = await open();
    const waiter = await open();
    const holderPid = await backend(holder);
    const waiterPid = await backend(waiter);
    await begin(holder);
    await query(holder, "admit-first");
    const transaction = await begin(waiter);
    const pending = settled(query(waiter, "bind-all"));
    await waitForBlock(observer, waiterPid, holderPid);
    await end(holder, "ROLLBACK");
    await succeeded(pending);
    await query(waiter, "revoke-all");
    await end(waiter, "COMMIT");
    finished(await backendState(observer, waiterPid), transaction);
    operationCommitted(before, await snapshot(observer), operations[3]);
  });

  for (const [mutation, action, preparation] of freshnessCases) {
    await run(`staff freshness after observed wait ${mutation}`, async (open, observer) => {
      await prepared(observer, preparation);
      const holder = await open();
      const waiter = await open();
      const holderPid = await backend(holder);
      const waiterPid = await backend(waiter);
      await begin(holder);
      await query(holder, "lock");
      await begin(waiter);
      const pending = settled(query(waiter, action));
      await waitForBlock(observer, waiterPid, holderPid);
      await query(holder, mutation); // No mutation until exact lock wait is observed.
      await end(holder, "COMMIT");
      const changed = await snapshot(observer);
      await rejected(pending, "42501");
      await end(waiter, "ROLLBACK");
      await sameState(observer, changed);
    });
  }

  await run("staff receipts are sampled after observed wait", async (open, observer) => {
    const holder = await open();
    const waiter = await open();
    const holderPid = await backend(holder);
    const waiterPid = await backend(waiter);
    await begin(holder);
    await query(holder, "lock");
    const transaction = await begin(waiter);
    const pending = settled(query(waiter, "bind-list"));
    await waitForBlock(observer, waiterPid, holderPid);
    const time = (await query(holder, "server-time")).rows[0].observed_at;
    await end(holder, "COMMIT");
    await succeeded(pending);
    await query(waiter, "list");
    await end(waiter, "COMMIT");
    finished(await backendState(observer, waiterPid), transaction);
    assert.equal(
      (await query(observer, "receipt-after-wait", [waiterPid, time])).rows[0].sampled_after_wait,
      true,
    );
  });

  await run("staff issuance during wait is fenced", async (open, observer) => {
    await query(observer, "prepare-all");
    const holder = await open();
    const waiter = await open();
    const holderPid = await backend(holder);
    const waiterPid = await backend(waiter);
    await begin(holder);
    await query(holder, "lock");
    const transaction = await begin(waiter);
    const pending = settled(query(waiter, "bind-all"));
    await waitForBlock(observer, waiterPid, holderPid);
    await query(holder, "issue-during-wait");
    await end(holder, "COMMIT");
    const before = await snapshot(observer);
    await succeeded(pending);
    await query(waiter, "revoke-all");
    await end(waiter, "COMMIT");
    finished(await backendState(observer, waiterPid), transaction);
    operationCommitted(before, await snapshot(observer), operations[3]);
    const fence = (await query(observer, "fence-covers-unadmitted")).rows[0];
    for (const key of [
      "fence_valid",
      "covers_unadmitted",
      "no_invented_session_denial",
      "no_invented_handle",
    ])
      assert.equal(
        fence[key],
        true,
        "Original issuance must be fenced without invented handles or denials.",
      );
    const committed = await snapshot(observer);
    for (const section of [
      "require-unadmitted-auth",
      "require-issued-auth",
      "admit-first",
      "admit-issued",
    ]) {
      await begin(waiter);
      await expectSqlstate(() => query(waiter, section), "42501");
      await end(waiter, "ROLLBACK");
      await sameState(observer, committed);
    }
  });
}
