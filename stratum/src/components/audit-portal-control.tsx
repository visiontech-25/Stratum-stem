"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { invalidateGeneration } from "@/lib/invalidate-generation";
import { AuditVisitSummary } from "./audit-visit-summary";
import {
  auditPurpose,
  auditPreparation,
  auditRequest,
  auditReply,
  type AuditReadCommand,
  type AuditRequest,
  type AuditReply,
} from "@/lib/audit-contract";
import { staffBoundedJson } from "@/lib/staff-browser-http";

type Page = Exclude<AuditReply, { state: "denied" }>;
/** Explicit audit, consented visits, customer/storage or health snapshots with five-minute/hidden/navigation cleanup; never auto-reads, probes or exports.
 * @param enabled Server configuration availability only, not cofounder authority.
 * @remarks Every read rechecks native admission. Cancellation stops presentation, not database execution.
 */
export function AuditPortalControl({ enabled }: { enabled: boolean }) {
  const [purpose, setPurpose] = useState<AuditReadCommand["purpose"]>("all");
  const [visitDays, setVisitDays] = useState(7);
  const [page, setPage] = useState<Page | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(
    "Explicitly read a redacted page. No audit records are loaded on page entry.",
  );
  const region = useRef<HTMLDivElement>(null);
  const pending = useRef<AbortController | null>(null);
  const generation = useRef(0),
    expiresAt = useRef(0);
  const expiry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearPresentation = useCallback(() => {
    if (region.current) region.current.hidden = true;
    if (expiry.current) clearTimeout(expiry.current);
    expiry.current = null;
    expiresAt.current = 0;
    setPage(null);
  }, []);
  const clear = useCallback(() => {
    generation.current++;
    pending.current?.abort();
    pending.current = null;
    clearPresentation();
    setBusy(false);
    setMessage("Private audit presentation cleared. Read explicitly again.");
  }, [clearPresentation]);
  useEffect(() => {
    const element = region.current;
    const hidden = () => {
      if (document.visibilityState !== "visible") clear();
    };
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) clear();
    };
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", clear);
    window.addEventListener("pageshow", restored);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", clear);
      window.removeEventListener("pageshow", restored);
      invalidateGeneration(generation);
      pending.current?.abort();
      if (element) element.hidden = true;
      if (expiry.current) clearTimeout(expiry.current);
    };
  }, [clear]);
  async function read(command: AuditRequest) {
    if (!enabled || pending.current || document.visibilityState !== "visible") return;
    if (
      "before" in command &&
      command.before &&
      (!page ||
        page.state !== "listed" ||
        page.purpose !== command.purpose ||
        expiresAt.current <= Date.now() ||
        JSON.stringify(command.before) !== JSON.stringify(page.next))
    ) {
      clear();
      return;
    }
    const parsed = auditRequest.parse(command);
    clearPresentation();
    const ownGeneration = ++generation.current;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    const timeout = setTimeout(() => controller.abort(), 30000);
    const current = () =>
      generation.current === ownGeneration &&
      pending.current === controller &&
      !controller.signal.aborted &&
      document.visibilityState === "visible";
    try {
      const prepared = await staffBoundedJson("/api/audit", { method: "GET" }, controller.signal);
      if (!current() || prepared.status !== 200) throw new Error("Preparation unavailable.");
      const ready = auditPreparation.parse(prepared.body);
      const form = new URLSearchParams({ csrf: ready.csrf, command: JSON.stringify(parsed) });
      const response = await staffBoundedJson(
        "/api/audit",
        { method: "POST", body: form },
        controller.signal,
      );
      if (!current()) return;
      const reply = auditReply.parse(response.body);
      if (response.status !== 200 || reply.state === "denied")
        throw new Error("Audit read unavailable.");
      if ("kind" in parsed) {
        if (reply.state !== parsed.kind) throw new Error("Read selection mismatch.");
        if (
          parsed.kind === "visits" &&
          reply.state === "visits" &&
          reply.days !== Math.min(parsed.days, reply.retentionDays)
        )
          throw new Error("Visit window mismatch.");
      } else if (
        reply.state !== "listed" ||
        reply.purpose !== parsed.purpose ||
        (parsed.before &&
          reply.events.some(
            (row) =>
              row.recordedAt > parsed.before!.recordedAt ||
              (row.recordedAt === parsed.before!.recordedAt && row.id >= parsed.before!.id),
          ))
      )
        throw new Error("Audit page unavailable.");
      expiresAt.current = Date.now() + 300000;
      setPage(reply);
      if (region.current) region.current.hidden = false;
      expiry.current = setTimeout(clear, 300000);
      setMessage(
        reply.state === "overview"
          ? "Customer and PostgreSQL storage snapshot read. This does not measure visits, account activity or service health."
          : reply.state === "health"
            ? "Latest received health evidence read. Missing or stale measurements do not establish availability."
            : reply.state === "visits"
              ? "Consented visit aggregates read. People who did not opt in are absent; these counts do not measure unique people."
              : "Redacted audit page read. Earlier pages are replaced, not retained. Authority is checked again on every request.",
      );
    } catch {
      if (generation.current === ownGeneration) {
        clearPresentation();
        setMessage(
          "The selected private snapshot could not be accepted. No records or absence are inferred.",
        );
      }
    } finally {
      clearTimeout(timeout);
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <section className="staff-panel" aria-label="Private audit and account overview reader">
      {!enabled && (
        <p>Reviewed audit configuration is unavailable. No audit request can be made.</p>
      )}
      <label>
        Audit purpose{" "}
        <select
          value={purpose}
          disabled={busy}
          onChange={(event) => {
            clear();
            setPurpose(auditPurpose.parse(event.target.value));
          }}
        >
          {auditPurpose.options.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      </label>
      <label>
        Visit window{" "}
        <select
          value={visitDays}
          disabled={busy}
          onChange={(event) => {
            clear();
            setVisitDays(Number(event.target.value));
          }}
        >
          {[1, 7, 14, 31].map((days) => (
            <option key={days} value={days}>
              {days} {days === 1 ? "day" : "days"}
            </option>
          ))}
        </select>
      </label>
      <div className="staff-actions">
        <button
          type="button"
          disabled={!enabled || busy}
          onClick={() => void read({ purpose, before: null })}
        >
          Read latest redacted page
        </button>
        <button
          type="button"
          disabled={!enabled || busy || page?.state !== "listed" || !page.next}
          onClick={() =>
            page?.state === "listed" &&
            page.next &&
            void read({ purpose: page.purpose, before: page.next })
          }
        >
          Read earlier page
        </button>
        <button
          type="button"
          disabled={!enabled || busy}
          onClick={() => void read({ kind: "overview" })}
        >
          Read customer and database overview
        </button>
        <button
          type="button"
          disabled={!enabled || busy}
          onClick={() => void read({ kind: "health" })}
        >
          Read recorded health alerts
        </button>
        <button type="button" onClick={clear}>
          Clear private presentation
        </button>
        <button
          type="button"
          disabled={!enabled || busy}
          onClick={() => void read({ kind: "visits", days: visitDays })}
        >
          Read consented visit aggregates
        </button>
      </div>
      <p role="status">{message}</p>
      <div ref={region} hidden={!page}>
        {page?.state === "visits" && <AuditVisitSummary snapshot={page} />}
        {page?.state === "health" && (
          <>
            <h3>Recorded health checks</h3>
            <p>
              Snapshot at <time dateTime={page.recordedAt}>{page.recordedAt}</time>. Source: the
              reviewed operator probe. This read does not run a probe.
            </p>
            {page.batch && page.receivedAt ? (
              <>
                <p>
                  Latest received batch: {page.batch.batchId} · Received{" "}
                  <time dateTime={page.receivedAt}>{page.receivedAt}</time>.
                </p>
                {page.batch.samples.some(
                  (sample) =>
                    sample.state !== "passed" ||
                    Date.parse(page.recordedAt) - Date.parse(sample.observedAt) >=
                      page.staleAfterSeconds * 1000,
                ) && (
                  <p role="alert">
                    Health evidence needs attention: a check reported a problem or warning, or its
                    measurement was stale at this snapshot. Use the operator incident procedure.
                  </p>
                )}
                <ul>
                  {page.batch.samples.map((sample) => (
                    <li key={sample.correlationId}>
                      <p>
                        {sample.service} · {sample.check.replaceAll("_", " ")} · {sample.state} ·{" "}
                        {sample.category.replaceAll("_", " ")}.
                      </p>
                      <p>
                        Observed <time dateTime={sample.observedAt}>{sample.observedAt}</time> ·
                        Duration {sample.durationMs} ms · Correlation {sample.correlationId} · No
                        retry.
                      </p>
                      <p>
                        {Date.parse(page.recordedAt) - Date.parse(sample.observedAt) >=
                        page.staleAfterSeconds * 1000
                          ? "Stale at this snapshot; current availability is unknown."
                          : "Within the 15-minute evidence window at this snapshot."}
                      </p>
                      {sample.certificateExpiresAt && (
                        <p>
                          Certificate expiry{" "}
                          <time dateTime={sample.certificateExpiresAt}>
                            {sample.certificateExpiresAt}
                          </time>{" "}
                          · Warning window 14 days.
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p role="status">
                No recorded probe batch is available. Service availability is unknown.
              </p>
            )}
            <p>
              Unmeasured: {page.unavailable.map((value) => value.replaceAll("_", " ")).join(", ")}.
              HTTP or TLS success does not prove these workflows or payments work.
            </p>
          </>
        )}
        {page?.state === "overview" && (
          <>
            <h3>Customer accounts and database storage</h3>
            <p>
              Recorded at <time dateTime={page.recordedAt}>{page.recordedAt}</time> (UTC). Refresh
              explicitly for another snapshot.
            </p>
            <dl>
              <dt>Retained non-test customer accounts</dt>
              <dd>{page.customerCount.toLocaleString("en-KE")}</dd>
              <dt>Separately marked test customer records</dt>
              <dd>{page.testCustomerCount.toLocaleString("en-KE")}</dd>
              <dt>Total retained customer records</dt>
              <dd>{page.totalCustomerCount.toLocaleString("en-KE")}</dd>
              <dt>PostgreSQL database size</dt>
              <dd>{BigInt(page.databaseBytes).toLocaleString("en-KE")} bytes</dd>
              <dt>Customer table including its indexes and associated storage</dt>
              <dd>{BigInt(page.customerTableBytes).toLocaleString("en-KE")} bytes</dd>
            </dl>
            <p>
              Counts come from successfully onboarded records retained in the customer table.
              Incomplete onboarding and staff-only Auth identities are excluded. A staff member with
              a separately onboarded customer account is counted once. Test separation uses the
              stored native test flag.
            </p>
            {page.lifecycle ? (
              <>
                <dl>
                  <dt>Active customer service accounts (non-test)</dt>
                  <dd>{page.lifecycle.activeCustomers.toLocaleString("en-KE")}</dd>
                  <dt>Closed customer service accounts (non-test)</dt>
                  <dd>{page.lifecycle.closedCustomers.toLocaleString("en-KE")}</dd>
                  <dt>Active test service accounts</dt>
                  <dd>{page.lifecycle.activeTests.toLocaleString("en-KE")}</dd>
                  <dt>Closed test service accounts</dt>
                  <dd>{page.lifecycle.closedTests.toLocaleString("en-KE")}</dd>
                </dl>
                <p>
                  Active means onboarded without a recorded customer service closure. Closed means
                  services were closed while retained records remain. These counts do not measure
                  recent activity, paying customers or unique people.
                </p>
              </>
            ) : (
              <p>
                Customer service lifecycle counts are unavailable in this snapshot. Retained totals
                do not establish active or closed accounts.
              </p>
            )}
            <p>No visit analytics or account identities are included.</p>
            <p>
              Disk sizes are sampled PostgreSQL readings, including space that may be reusable; they
              are not Supabase quota, Storage object, backup or bandwidth measurements. Customer
              table size is part of the database size. These readings do not prove service health or
              available Free-plan capacity.
            </p>
          </>
        )}
        {page?.state === "listed" && (
          <>
            <p>
              Purpose: {page.purpose}. Event identities and timestamps are audit evidence, not
              customer or staff identities.
            </p>
            {page.events.length ? (
              <ul className="public-list">
                {page.events.map((event) => (
                  <li key={event.id}>
                    <time dateTime={event.recordedAt}>{event.recordedAt}</time> · {event.purpose} ·{" "}
                    {event.operation.replaceAll("_", " ")} · {event.outcome}
                    <p>Event: {event.id}</p>
                  </li>
                ))}
              </ul>
            ) : (
              <p>
                This bounded current page has no matching events. It does not establish system
                health or a complete historical export.
              </p>
            )}
            <p>
              {page.next
                ? "Earlier events may be read explicitly."
                : "No earlier page candidate was returned."}
            </p>
          </>
        )}
      </div>
    </section>
  );
}
