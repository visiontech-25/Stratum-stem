import assert from "node:assert/strict";
import { setTimeout as pause } from "node:timers/promises";

const ownerA = "00000000-0000-4000-8000-000000000001";
const ownerB = "00000000-0000-4000-8000-000000000002";
const deferredCases = ["deferred-context", "deferred-profile", "deferred-registry"];
const rejectedCases = [
  "wrong-transaction",
  "wrong-backend",
  "direct-superuser",
  "direct-registry",
  "direct-closure",
];
const callerRoles = [
  "anon",
  "authenticated",
  "service_role",
  "stratum_admin",
  "stratum_ingest",
  "stratum_payment",
  "stratum_outbox",
  "stratum_demo",
  "stratum_bootstrap",
];
const labels = Object.freeze({
  auditFailure: "required audit failure rolls back real transaction",
  rollback: "outer rollback restores successful ceremony",
  postCeremony: "post-ceremony context causes commit rollback",
  recovery: "committed owner survives same-UUID credential recovery",
  freshness: "session freshness is measured after bootstrap lock wait",
});
const overlappingCases = [
  ["overlapping same identity commits exactly once", "establish-a", "COMMIT", ownerA],
  ["overlapping different identities commits exactly once", "establish-b", "COMMIT", ownerA],
  ["rollback releases bootstrap for waiting identity", "establish-b", "ROLLBACK", ownerB],
];
const ownerCaseLabels = new Set([
  ...deferredCases.map((name) => `commit rejects ${name}`),
  ...rejectedCases.map((name) => `open bootstrap rejects ${name}`),
  ...callerRoles.map((role) => `${role} cannot forge bootstrap context`),
  ...Object.values(labels),
  ...overlappingCases.map(([label]) => label),
]);

export function isOwnerCaseLabel(value) {
  return typeof value === "string" && ownerCaseLabels.has(value);
}

const requiredSections = [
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

export function parseOwnerCases(text) {
  const sections = new Map();
  let active;
  for (const line of text.split(/\r?\n/)) {
    const marker = /^-- harness: ([a-z-]+)$/.exec(line);
    if (marker) {
      if (!requiredSections.includes(marker[1]) || sections.has(marker[1]))
        throw new Error("Unknown or duplicate fixed SQL campaign section.");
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
      throw new Error("A required SQL campaign section is absent or empty.");
  }
  return sections;
}

export async function expectSqlstate(action, expected) {
  let error;
  try {
    await action();
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, "Expected SQL rejection; operation unexpectedly succeeded.");
  assert.equal(error.code, expected, "Unexpected SQLSTATE.");
}

function settled(promise) {
  return promise.then(
    (value) => ({ value }),
    (error) => ({ error }),
  );
}

export async function runOwnerCampaign(sections, withCase, passed, { signal } = {}) {
  const assertActive = () => signal?.throwIfAborted();
  const query = (client, name, values) => {
    assertActive();
    return client.query(sections.get(name), values);
  };
  const snapshot = async (client) => (await query(client, "snapshot")).rows[0].state;
  const sameState = async (client, before) => assert.deepEqual(await snapshot(client), before);
  const ownerState = async (client, expected) => {
    const {
      rows: [state],
    } = await query(client, "owner-state");
    assert.equal(state.owner_id, expected);
    assert.equal(state.registry_count, 1);
    assert.equal(state.superuser_count, 1);
    assert.equal(state.owner_valid, true);
    assert.equal(state.closed, true);
    assert.equal(state.context_count, 0);
    assert.equal(state.bootstrap_audit_count, 1);
  };
  const campaignCase = async (label, task) => {
    try {
      assertActive();
      await withCase(label, async (open) => {
        assertActive();
        return task(open);
      });
      assertActive();
      passed(label);
    } catch (error) {
      const failure = new Error("Synthetic SQL campaign case failed.");
      failure.caseLabel = label;
      if (/^[A-Z0-9]{5}$/.test(error?.code ?? "")) failure.code = error.code;
      throw failure;
    }
  };

  for (const name of deferredCases) {
    await campaignCase(`commit rejects ${name}`, async (open) => {
      const writer = await open();
      const observer = await open();
      const before = await snapshot(observer);
      await writer.query("BEGIN");
      await query(writer, name); // Setup MUST succeed; only the outer COMMIT is expected to fail.
      await expectSqlstate(() => writer.query("COMMIT"), "23514");
      await writer.query("ROLLBACK");
      await sameState(observer, before);
    });
  }

  for (const name of rejectedCases) {
    await campaignCase(`open bootstrap rejects ${name}`, async (open) => {
      const client = await open();
      const before = await snapshot(client);
      await client.query("BEGIN");
      await expectSqlstate(() => query(client, name), "23514");
      await client.query("ROLLBACK");
      await sameState(client, before);
    });
  }

  for (const role of callerRoles) {
    await campaignCase(`${role} cannot forge bootstrap context`, async (open) => {
      const client = await open();
      const before = await snapshot(client);
      await client.query("BEGIN");
      // Role names come from this fixed test list, never from a request or SQL input.
      await client.query(`SET LOCAL ROLE ${role}`);
      await expectSqlstate(() => query(client, "spoof-context"), "42501");
      await client.query("ROLLBACK");
      assert.equal(
        (await client.query("SELECT current_user AS role")).rows[0].role,
        "stratum_test_operator",
      );
      await sameState(client, before);
    });
  }

  await campaignCase(labels.auditFailure, async (open) => {
    const client = await open();
    const observer = await open();
    const before = await snapshot(observer);
    await client.query("BEGIN");
    await query(client, "audit-failure");
    await expectSqlstate(() => query(client, "establish-a"), "23514");
    await client.query("ROLLBACK");
    await sameState(observer, before);
    assert.equal((await query(observer, "audit-constraint-absent")).rows[0].absent, true);
  });

  await campaignCase(labels.rollback, async (open) => {
    const client = await open();
    const observer = await open();
    const before = await snapshot(observer);
    await client.query("BEGIN");
    await query(client, "establish-a");
    await ownerState(client, ownerA);
    await sameState(observer, before);
    await client.query("ROLLBACK");
    await sameState(observer, before);
  });

  await campaignCase(labels.postCeremony, async (open) => {
    const client = await open();
    const observer = await open();
    const before = await snapshot(observer);
    await client.query("BEGIN");
    await query(client, "establish-a");
    await query(client, "deferred-context");
    await expectSqlstate(() => client.query("COMMIT"), "23514");
    await client.query("ROLLBACK");
    await sameState(observer, before);
  });

  await campaignCase(labels.recovery, async (open) => {
    const client = await open();
    const observer = await open();
    await client.query("BEGIN");
    // Exercise the actual installer under its separately granted operator capability.
    await client.query("SET LOCAL ROLE stratum_bootstrap");
    await query(client, "establish-a");
    assert.equal((await client.query("COMMIT")).command, "COMMIT");
    await ownerState(observer, ownerA);
    await client.query("BEGIN");
    await query(client, "recovery");
    assert.equal((await client.query("COMMIT")).command, "COMMIT");
    await ownerState(observer, ownerA);
  });

  const waitForBlock = async (holder, waiterPid, holderPid) => {
    const deadline = Date.now() + 5_000;
    do {
      if ((await query(holder, "blocked-by", [waiterPid, holderPid])).rows[0].blocked) return;
      await pause(20, undefined, { signal });
    } while (Date.now() < deadline);
    assert.fail("Contender did not demonstrably wait for the holder's advisory transaction lock.");
  };

  for (const [label, contender, decision, expected] of overlappingCases) {
    await campaignCase(label, async (open) => {
      const holder = await open();
      const waiter = await open();
      const holderPid = (await query(holder, "backend")).rows[0].pid;
      const waiterPid = (await query(waiter, "backend")).rows[0].pid;
      await holder.query("BEGIN");
      await query(holder, "establish-a");
      await waiter.query("BEGIN");
      const pending = settled(query(waiter, contender));
      await waitForBlock(holder, waiterPid, holderPid);
      assert.equal((await holder.query(decision)).command, decision);
      const outcome = await pending;
      if (decision === "COMMIT") {
        assert.equal(outcome.error?.code, "23514");
        await waiter.query("ROLLBACK");
      } else {
        assert.equal(outcome.error, undefined);
        assert.equal((await waiter.query("COMMIT")).command, "COMMIT");
      }
      await ownerState(holder, expected);
    });
  }

  await campaignCase(labels.freshness, async (open) => {
    const holder = await open();
    const waiter = await open();
    const before = await snapshot(holder);
    const holderPid = (await query(holder, "backend")).rows[0].pid;
    const waiterPid = (await query(waiter, "backend")).rows[0].pid;
    await holder.query("BEGIN");
    await query(holder, "lock");
    await waiter.query("BEGIN");
    const pending = settled(query(waiter, "establish-a"));
    await waitForBlock(holder, waiterPid, holderPid);
    // Set expiry AFTER the contender started, BEFORE releasing its lock. No timing sleep assumption.
    await query(holder, "expire-during-wait");
    assert.equal((await holder.query("COMMIT")).command, "COMMIT");
    const expiredState = await snapshot(holder);
    assert.notDeepEqual(expiredState.auth_sessions, before.auth_sessions);
    const outcome = await pending;
    assert.equal(outcome.error?.code, "42501");
    await waiter.query("ROLLBACK");
    await sameState(holder, expiredState);
  });
}
