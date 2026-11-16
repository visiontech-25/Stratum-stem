"use client";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { z } from "zod";
import {
  inquiryReply,
  inquiryChangeCommand,
  type InquiryChangeCommand,
  type InquiryReadCommand,
  inquiryDetail,
  inquirySummary,
  inquiryExportPage,
  inquiryEvidenceReply,
  systemNotice,
} from "@/server/backend/contracts/inquiry";
import { staffBoundedJson } from "@/lib/staff-browser-http";
import { BookingNoticeComposer } from "@/components/booking-notice-composer";

type Detail = z.infer<typeof inquiryDetail>;
const preparation = z.strictObject({
  state: z.literal("prepared"),
  csrf: z.string().regex(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/),
});
const factorsReply = z.strictObject({
  state: z.literal("factors"),
  factors: z.array(z.strictObject({ id: z.string().uuid() })).max(10),
});
const deliveryReply = z.discriminatedUnion("state", [
  inquiryEvidenceReply,
  z.strictObject({ state: z.literal("unknown") }),
  z.strictObject({ state: z.literal("denied") }),
]);

/** Derives only the initial older-message cursor from the native latest-50 detail contract.
 * @param record Authorized inquiry detail; a truncated page must contain exactly 50 messages.
 * @returns Last displayed message ID when older records exist, otherwise null.
 * @throws {Error} If truncation lacks a full page and cursor; no follow-up read should be dispatched.
 */
function detailMessageCursor(record: Detail): string | null {
  if (!record.moreMessages) return null;
  const cursor = record.messages.at(-1)?.id;
  if (record.messages.length !== 50 || !cursor) throw new Error("Invalid message page.");
  return cursor;
}

/** Private inquiry inbox and actual notices; no mount reads, automatic sending or implicit handling.
 * @param noticesOnly Displays permission-filtered actionable records instead of correspondence.
 * @remarks One visible request at a time; five-minute expiry/hiding clears private text/factors and
 * cancels local waits, not server effects. Unknown writes remain locked. IDs never authorize access.
 */
export function InquiryPortalControl({
  enabled,
  sendingEnabled = false,
  privacyEnabled = false,
  noticesOnly = false,
}: {
  enabled: boolean;
  sendingEnabled?: boolean;
  privacyEnabled?: boolean;
  noticesOnly?: boolean;
}) {
  const [records, setRecords] = useState<z.infer<typeof inquirySummary>[]>([]),
    [selected, setSelected] = useState<Detail | null>(null);
  const [notices, setNotices] = useState<z.infer<typeof systemNotice>[]>([]),
    [moreNotices, setMoreNotices] = useState(false);
  const [cursor, setCursor] = useState<string | null>(null),
    [messageCursor, setMessageCursor] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<"new" | "in_progress" | "handled" | null>(null);
  const [factors, setFactors] = useState<{ id: string }[]>([]);
  const [message, setMessage] = useState("No private inquiry records requested."),
    [busy, setBusy] = useState(false),
    [locked, setLocked] = useState(false);
  const [text, setText] = useState(""),
    [reviewReference, setReviewReference] = useState(""),
    [retentionDue, setRetentionDue] = useState("");
  const [exportPage, setExportPage] = useState<z.infer<typeof inquiryExportPage> | null>(null);
  const code = useRef<HTMLInputElement>(null),
    factor = useRef<HTMLSelectElement>(null);
  const pending = useRef<AbortController | null>(null),
    generation = useRef(0),
    uncertain = useRef(false),
    mutation = useRef(false);
  const privateBoundary = useRef<HTMLDivElement>(null),
    expiresAt = useRef(0);
  const expiryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearPresentation = useCallback(() => {
    if (expiryTimer.current) clearTimeout(expiryTimer.current);
    expiryTimer.current = null;
    expiresAt.current = 0;
    if (privateBoundary.current) {
      privateBoundary.current.hidden = true;
      privateBoundary.current
        .querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
          "input, textarea, select",
        )
        .forEach((field) => {
          field.value = "";
          if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)
            field.defaultValue = "";
        });
    }
    if (code.current) code.current.value = "";
    if (factor.current) factor.current.value = "";
    setRecords([]);
    setSelected(null);
    setNotices([]);
    setMoreNotices(false);
    setCursor(null);
    setMessageCursor(null);
    setFactors([]);
    setText("");
    setReviewReference("");
    setRetentionDue("");
    setExportPage(null);
  }, []);
  useEffect(() => {
    const clear = () => {
      generation.current++;
      if (pending.current && mutation.current) {
        uncertain.current = true;
        setLocked(true);
        setMessage("Interrupted change: outcome unknown. Do not repeat it.");
      }
      if (!uncertain.current)
        setMessage(
          "Private presentation cleared. Refresh explicitly; current records are unconfirmed.",
        );
      pending.current?.abort();
      pending.current = null;
      mutation.current = false;
      clearPresentation();
      setBusy(false);
    };
    const hide = () => {
      if (document.visibilityState !== "visible") clear();
    };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", clear);
    window.addEventListener("pageshow", clear);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", clear);
      window.removeEventListener("pageshow", clear);
      clear();
    };
  }, [clearPresentation]);
  const armExpiry = useCallback(
    (deadline: number) => {
      if (expiryTimer.current) clearTimeout(expiryTimer.current);
      expiresAt.current = deadline;
      expiryTimer.current = setTimeout(
        () => {
          generation.current++;
          if (pending.current && mutation.current) {
            uncertain.current = true;
            setLocked(true);
          }
          pending.current?.abort();
          pending.current = null;
          mutation.current = false;
          clearPresentation();
          setBusy(false);
          setMessage(
            uncertain.current
              ? "Private presentation expired; interrupted change remains unknown. Do not repeat."
              : "Private presentation expired. Read explicitly again; no records were refreshed automatically.",
          );
        },
        Math.max(0, deadline - Date.now()),
      );
    },
    [clearPresentation],
  );
  const perform = useCallback(
    async (
      action: "read" | "factors" | "change",
      command?: InquiryReadCommand | InquiryChangeCommand,
    ) => {
      if (
        !enabled ||
        pending.current ||
        document.visibilityState !== "visible" ||
        (action === "change" && uncertain.current)
      )
        return;
      if (
        action === "change" &&
        command &&
        ["retention", "hold", "anonymize", "export"].includes(command.kind) &&
        !privacyEnabled
      )
        return;
      const capturedExpiry = expiresAt.current;
      if (
        (action === "change" ||
          command?.kind === "messages" ||
          (command?.kind === "list" && command.cursor !== null)) &&
        capturedExpiry <= Date.now()
      ) {
        clearPresentation();
        setMessage("Read a current record/page before continuing.");
        return;
      }
      if (
        action === "change" &&
        (!command ||
          !("version" in command) ||
          !selected ||
          selected.id !== command.id ||
          selected.version !== command.version)
      )
        return;
      const enteredCode = code.current?.value ?? "",
        enteredFactor = factor.current?.value ?? "";
      if (code.current) code.current.value = "";
      if (
        action === "change" &&
        (!/^\d{6}$/.test(enteredCode) || !factors.some((item) => item.id === enteredFactor))
      ) {
        setMessage(
          "Load own verified factors and enter fresh six-digit TOTP for this exact change.",
        );
        return;
      }
      const controller = new AbortController(),
        current = ++generation.current;
      pending.current = controller;
      mutation.current = false;
      setBusy(true);
      const timer = setTimeout(() => controller.abort(), 45000);
      let attempted = false;
      try {
        const ready = await staffBoundedJson(
          "/api/inquiries",
          { method: "GET" },
          controller.signal,
        );
        if (ready.status !== 200) throw new Error("Unavailable.");
        const csrf = preparation.parse(ready.body).csrf;
        if (
          controller.signal.aborted ||
          current !== generation.current ||
          document.visibilityState !== "visible" ||
          ((action === "change" ||
            command?.kind === "messages" ||
            (command?.kind === "list" && command.cursor !== null)) &&
            capturedExpiry <= Date.now())
        )
          throw new Error("Interrupted or expired.");
        const form = new URLSearchParams({ action, csrf });
        if (command) form.set("command", JSON.stringify(command));
        if (action === "change") {
          form.set("code", enteredCode);
          form.set("factor_id", enteredFactor);
        }
        mutation.current = action === "change";
        attempted = true;
        const response = await staffBoundedJson(
          "/api/inquiries",
          {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
            body: form,
          },
          controller.signal,
          command?.kind === "export" ? 2_097_152 : 1_048_576,
        );
        if (
          current !== generation.current ||
          controller.signal.aborted ||
          document.visibilityState !== "visible"
        )
          throw new Error("Interrupted receipt.");
        if (action === "factors" && response.status === 200) {
          const received = factorsReply.parse(response.body).factors;
          if (
            new Set(received.map((item) => item.id)).size !== received.length ||
            (capturedExpiry > 0 && capturedExpiry <= Date.now())
          )
            throw new Error("Duplicate or expired factor evidence.");
          setFactors(received);
          armExpiry(capturedExpiry > 0 ? capturedExpiry : Date.now() + 300000);
          if (privateBoundary.current) privateBoundary.current.hidden = false;
          setMessage(
            "Own verified factors loaded. Each change needs fresh TOTP; loading factors does not renew the record lifetime.",
          );
          return;
        }
        const { delivery: rawDelivery, ...raw } = response.body;
        const reply = inquiryReply.parse(raw);
        if (
          (!["denied", "unknown"].includes(reply.state) && response.status !== 200) ||
          (reply.state === "unknown" && response.status !== 503) ||
          (reply.state === "denied" &&
            ![400, 401, 403, 408, 409, 413, 415, 429, 503].includes(response.status))
        )
          throw new Error("Invalid evidence.");
        if (
          Object.hasOwn(response.body, "delivery") &&
          !(action === "change" && command?.kind === "send" && reply.state === "committed")
        )
          throw new Error("Unexpected delivery evidence.");
        if ((reply.state === "detail" && command?.kind === "detail") || reply.state === "listed") {
          setExportPage(null);
          setReviewReference("");
          setRetentionDue("");
        }
        if (reply.state === "listed" && action === "read" && command?.kind === "list") {
          if (
            new Set(reply.records.map((record) => record.id)).size !== reply.records.length ||
            (command.status !== null &&
              reply.records.some((record) => record.status !== command.status)) ||
            (reply.nextCursor !== null &&
              (reply.records.length !== 25 ||
                reply.nextCursor !== reply.records.at(-1)?.id ||
                reply.nextCursor === command.cursor))
          )
            throw new Error("Invalid inquiry page.");
          setRecords(reply.records);
          setCursor(reply.nextCursor);
          setSelected(null);
          setMessageCursor(null);
          setText("");
          setMessage("Authorized page loaded. Opening a record does not mark it handled.");
        } else if (
          reply.state === "detail" &&
          action === "read" &&
          command?.kind === "detail" &&
          reply.record.id === command.id
        ) {
          const nextCursor = detailMessageCursor(reply.record);
          setSelected(reply.record);
          setMessageCursor(nextCursor);
          setText("");
          setMessage("Private inquiry loaded; delivery states are not inbox guarantees.");
        } else if (
          reply.state === "messages" &&
          action === "read" &&
          command?.kind === "messages" &&
          reply.inquiryId === command.id &&
          selected?.id === reply.inquiryId
        ) {
          if (
            reply.nextCursor !== null &&
            (reply.messages.length !== 50 ||
              reply.nextCursor !== reply.messages.at(-1)?.id ||
              reply.nextCursor === command.cursor)
          )
            throw new Error("Invalid message cursor.");
          setSelected({
            ...selected,
            messages: reply.messages,
            moreMessages: reply.nextCursor !== null,
          });
          setMessageCursor(reply.nextCursor);
          setMessage(
            "Authorized message page loaded. Latest inquiry version is unchanged by reading.",
          );
        } else if (reply.state === "notices" && action === "read" && command?.kind === "notices") {
          setNotices(reply.notices);
          setMoreNotices(reply.moreAvailable);
          setMessage(
            "Current actionable records loaded. Refresh explicitly to check again; no background heartbeat.",
          );
        } else if (
          reply.state === "committed" &&
          action === "change" &&
          command &&
          "version" in command &&
          reply.record.id === command.id &&
          reply.record.version === command.version + 1
        ) {
          if (command.kind === "send") {
            if (reply.messageId !== command.messageId) throw new Error("Wrong send receipt.");
          } else if (command.kind === "reply" || command.kind === "request_verification") {
            if (
              reply.messageId === null ||
              reply.messageId === command.id ||
              selected?.messages.some((item) => item.id === reply.messageId)
            )
              throw new Error("Wrong new-message receipt.");
          } else if (reply.messageId !== null) throw new Error("Unexpected message receipt.");
          if (command.kind === "export") {
            if (
              !reply.export ||
              reply.export.inquiryId !== command.id ||
              (reply.export.nextCursor !== null &&
                (reply.export.messages.length !== 50 ||
                  reply.export.nextCursor !== reply.export.messages.at(-1)?.id ||
                  reply.export.nextCursor === command.cursor))
            )
              throw new Error("Wrong export page.");
          } else if (reply.export !== undefined) throw new Error("Unexpected export.");
          const nextCursor = detailMessageCursor(reply.record);
          const delivery = command.kind === "send" ? deliveryReply.parse(rawDelivery) : null;
          if (
            delivery?.state === "evidence_recorded" &&
            (command.kind !== "send" ||
              delivery.id !== command.messageId ||
              ![
                "provider_accepted",
                "provider_delivered",
                "failed",
                "bounced",
                "complained",
              ].includes(delivery.delivery))
          )
            throw new Error("Wrong delivery receipt.");
          setSelected(reply.record);
          setMessageCursor(nextCursor);
          setText("");
          setReviewReference("");
          setRetentionDue("");
          setExportPage(reply.export ?? null);
          setMessage(
            command.kind === "export"
              ? "Authorized export page prepared in this private screen only. No file or email was created."
              : command.kind === "anonymize"
                ? "Inquiry contact, original text and stored command/reply text redacted. Retained operation/delivery evidence is not a deletion claim."
                : `Stored version ${reply.record.version} committed. No inbox delivery is implied.`,
          );
          if (delivery?.state === "evidence_recorded") {
            setSelected({
              ...reply.record,
              messages: reply.record.messages.map((item) =>
                item.id === delivery.id ? { ...item, delivery: delivery.delivery } : item,
              ),
            });
            setMessage(
              delivery.delivery === "provider_accepted"
                ? "Provider accepted this message. Inbox arrival is not confirmed."
                : delivery.delivery === "provider_delivered"
                  ? "Provider reports destination-server delivery; inbox placement and reading are not confirmed."
                  : "Provider recorded failed, bounced or complained delivery. Contact sending is suppressed; refresh the native evidence.",
            );
          } else if (delivery?.state === "unknown") {
            uncertain.current = true;
            setLocked(true);
            setMessage(
              "Delivery unknown. Do not send again or cancel an attempted message; native uncertainty remains actionable.",
            );
          } else if (delivery?.state === "denied")
            setMessage(
              "Send authorization stored, but delivery was denied. Nothing is confirmed sent; refresh the native state before further action.",
            );
        } else if (reply.state === "unknown" && action === "change") {
          uncertain.current = true;
          setLocked(true);
          setMessage("Change unknown. Do not repeat; explicit reconciliation is required.");
        } else if (reply.state === "denied") {
          clearPresentation();
          setMessage(
            "Request denied. Current access/version may have changed; no change is confirmed.",
          );
        } else throw new Error("Wrong purpose.");
        if (reply.state !== "denied" && reply.state !== "unknown") {
          if (privateBoundary.current) privateBoundary.current.hidden = false;
          armExpiry(reply.state === "messages" ? capturedExpiry : Date.now() + 300000);
        } else if (reply.state === "unknown") clearPresentation();
      } catch {
        if (current !== generation.current) return;
        if (action === "change" && attempted) {
          uncertain.current = true;
          setLocked(true);
          clearPresentation();
          setMessage("Change or delivery unknown. Cancellation is not rollback; do not repeat.");
        } else {
          clearPresentation();
          setMessage("Unavailable or stale: current record coverage is unconfirmed.");
        }
      } finally {
        clearTimeout(timer);
        if (current === generation.current) {
          pending.current = null;
          mutation.current = false;
          setBusy(false);
        }
      }
    },
    [armExpiry, clearPresentation, enabled, factors, privacyEnabled, selected],
  );
  function change(command: InquiryChangeCommand) {
    try {
      if (!selected || selected.anonymizedAt !== null) return;
      const parsed = inquiryChangeCommand.parse(command);
      if (
        parsed.kind === "anonymize" &&
        !window.confirm(
          "Permanently redact this inquiry's private contact and correspondence under the reviewed retention decision? This cannot be undone.",
        )
      ) {
        if (code.current) code.current.value = "";
        return;
      }
      void perform("change", parsed);
    } catch {
      if (code.current) code.current.value = "";
      setMessage("Invalid bounded command.");
    }
  }
  function reply(event: FormEvent) {
    event.preventDefault();
    if (selected) change({ kind: "reply", id: selected.id, version: selected.version, text });
  }
  const privacyLocked = busy || locked || selected?.anonymizedAt !== null;
  return (
    <section aria-label={noticesOnly ? "Actionable system notices" : "Private inquiry inbox"}>
      {!enabled && (
        <p>
          Inquiry workflow unavailable: required privacy, authority, isolation and provider reviews
          are not configured.
        </p>
      )}
      <p role="status" aria-live="polite">
        {message}
      </p>
      <div className="staff-actions">
        {!noticesOnly && (
          <label>
            Handling status
            <select
              value={statusFilter ?? "all"}
              disabled={!enabled || busy}
              onChange={(event) => {
                const value = event.target.value;
                if (
                  value !== "all" &&
                  value !== "new" &&
                  value !== "in_progress" &&
                  value !== "handled"
                )
                  return;
                clearPresentation();
                setStatusFilter(value === "all" ? null : value);
                setMessage("Status filter changed. Load explicitly; no records requested.");
              }}
            >
              <option value="all">All inquiries</option>
              <option value="new">New requests</option>
              <option value="in_progress">In progress</option>
              <option value="handled">Handled</option>
            </select>
          </label>
        )}
        <button
          type="button"
          disabled={!enabled || busy}
          onClick={() =>
            void perform(
              "read",
              noticesOnly
                ? { kind: "notices" }
                : { kind: "list", cursor: null, status: statusFilter },
            )
          }
        >
          {noticesOnly ? "Refresh actual notices" : "Load latest inquiries"}
        </button>
        {!noticesOnly && cursor && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void perform("read", { kind: "list", cursor, status: statusFilter })}
          >
            Next inquiry page
          </button>
        )}
      </div>
      <div ref={privateBoundary}>
        {noticesOnly ? (
          <>
            <ul>
              {notices.map((notice) => (
                <li key={notice.inquiryId}>
                  <strong>
                    {notice.type === "inquiry_delivery_attention"
                      ? "Delivery needs attention"
                      : notice.type === "inquiry_retention_attention"
                        ? "Reviewed retention is due"
                        : "New or unhandled inquiry"}
                  </strong>{" "}
                  — <a href="/inquiries">Open inquiry inbox</a> <span>{notice.inquiryId}</span>
                </li>
              ))}
            </ul>
            {moreNotices && (
              <p>Additional actionable records exist. Use the paginated inquiry inbox.</p>
            )}
          </>
        ) : (
          <>
            <ul>
              {records.map((record) => (
                <li key={record.id}>
                  <strong>
                    {record.status === "new"
                      ? "NEW — needs attention"
                      : record.status.replaceAll("_", " ")}
                  </strong>{" "}
                  — {record.createdAt} — {record.interest}{" "}
                  <button
                    disabled={busy}
                    type="button"
                    onClick={() => void perform("read", { kind: "detail", id: record.id })}
                  >
                    Read inquiry {record.id}
                  </button>
                </li>
              ))}
            </ul>
            {selected && (
              <article>
                <h2>
                  {selected.anonymizedAt
                    ? "Redacted inquiry"
                    : `Inquiry from ${selected.name || "anonymous visitor"}`}
                </h2>
                {selected.anonymizedAt ? (
                  <p>
                    Redacted at {selected.anonymizedAt}. Retained IDs/digests and delivery/MFA
                    evidence remain private; no further sending or confirmation is allowed.
                  </p>
                ) : (
                  <p>
                    Reply address: {selected.email} —{" "}
                    {selected.contactVerified ? "confirmed for this inquiry" : "unverified"}
                  </p>
                )}
                <p className="inquiry-plain-text">{selected.message}</p>
                <h3>Reply and handling</h3>
                <button
                  type="button"
                  disabled={busy || selected.anonymizedAt !== null}
                  onClick={() => void perform("factors")}
                >
                  Load own verified TOTP factors
                </button>
                <label>
                  Own factor
                  <select ref={factor} disabled={busy}>
                    <option value="">Select a factor</option>
                    {factors.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.id}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Fresh six-digit TOTP
                  <input
                    ref={code}
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={6}
                    disabled={privacyLocked}
                  />
                </label>
                <div className="staff-actions">
                  {(["new", "in_progress", "handled"] as const).map((status) => (
                    <button
                      key={status}
                      disabled={privacyLocked}
                      type="button"
                      onClick={() =>
                        change({
                          kind: "status",
                          id: selected.id,
                          version: selected.version,
                          status,
                        })
                      }
                    >
                      Mark {status.replaceAll("_", " ")}
                    </button>
                  ))}
                  {!selected.contactVerified && (
                    <button
                      type="button"
                      disabled={privacyLocked}
                      onClick={() =>
                        change({
                          kind: "request_verification",
                          id: selected.id,
                          version: selected.version,
                        })
                      }
                    >
                      Queue fixed address confirmation
                    </button>
                  )}
                </div>
                <BookingNoticeComposer
                  key={`${selected.id}:${selected.version}`}
                  disabled={privacyLocked}
                  onDraft={setText}
                />
                <form onSubmit={reply}>
                  <label>
                    Plain-text reply (no automatic quotation)
                    <textarea
                      required
                      maxLength={4000}
                      value={text}
                      onChange={(event) => setText(event.target.value)}
                      disabled={privacyLocked}
                    />
                  </label>
                  <button disabled={privacyLocked} type="submit">
                    Store reply — not send
                  </button>
                </form>
                <h3>Privacy and retention</h3>
                <p>
                  Due: {selected.retentionDueAt ?? "No reviewed schedule recorded"}. Legal hold:{" "}
                  {selected.legalHold ? "active" : "not active"}. A typed reference does not replace
                  legal review. Only current cofounders may perform these sensitive operations.
                </p>
                {!privacyEnabled && (
                  <p>
                    Privacy operations unavailable pending reviewed retention, hold and export
                    decisions.
                  </p>
                )}
                {selected.anonymizedAt === null && (
                  <fieldset disabled={busy || locked || !privacyEnabled}>
                    <legend>Reviewed same-inquiry privacy decision</legend>
                    <label>
                      Private genuine review reference
                      <input
                        maxLength={200}
                        value={reviewReference}
                        onChange={(event) => setReviewReference(event.target.value)}
                        autoComplete="off"
                      />
                    </label>
                    <label>
                      Reviewed retention due (ISO 8601 with timezone)
                      <input
                        maxLength={64}
                        placeholder="YYYY-MM-DDTHH:mm:ssZ"
                        value={retentionDue}
                        onChange={(event) => setRetentionDue(event.target.value)}
                        autoComplete="off"
                      />
                    </label>
                    <div className="staff-actions">
                      <button
                        type="button"
                        onClick={() =>
                          change({
                            kind: "retention",
                            id: selected.id,
                            version: selected.version,
                            dueAt: retentionDue,
                            reviewReference,
                          })
                        }
                      >
                        Record reviewed retention date
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          change({
                            kind: "hold",
                            id: selected.id,
                            version: selected.version,
                            held: !selected.legalHold,
                            reviewReference,
                          })
                        }
                      >
                        {selected.legalHold ? "Release reviewed hold" : "Place reviewed legal hold"}
                      </button>
                      <button
                        type="button"
                        disabled={
                          selected.legalHold ||
                          selected.status !== "handled" ||
                          !selected.retentionDueAt
                        }
                        onClick={() =>
                          change({
                            kind: "anonymize",
                            id: selected.id,
                            version: selected.version,
                            reviewReference,
                          })
                        }
                      >
                        Permanently redact due inquiry
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          change({
                            kind: "export",
                            id: selected.id,
                            version: selected.version,
                            cursor: null,
                          })
                        }
                      >
                        Prepare authorized first export page
                      </button>
                    </div>
                    <p>
                      Each operation requires fresh own TOTP. Native due/hold/unresolved-attempt
                      checks control redaction; no automatic sweep, delete, download or email
                      export.
                    </p>
                  </fieldset>
                )}
                {exportPage && exportPage.inquiryId === selected.id && (
                  <section aria-label="Authorized inquiry export page">
                    <h4>Authorized correspondence page</h4>
                    <p>
                      Original contact/message is above. This bounded page remains private; no
                      subject ownership is inferred from matching email.
                    </p>
                    <ul>
                      {exportPage.messages.map((item) => (
                        <li key={item.id}>
                          {item.id} — {item.createdAt} — {item.delivery}
                          <p className="inquiry-plain-text">{item.text}</p>
                        </li>
                      ))}
                    </ul>
                    {exportPage.nextCursor && (
                      <button
                        type="button"
                        disabled={busy || locked || !privacyEnabled}
                        onClick={() =>
                          change({
                            kind: "export",
                            id: selected.id,
                            version: selected.version,
                            cursor: exportPage.nextCursor,
                          })
                        }
                      >
                        Prepare next authorized export page — fresh TOTP
                      </button>
                    )}
                  </section>
                )}
                <h3>Stored messages</h3>
                {!sendingEnabled && (
                  <p>
                    Sending disabled: organisation sender/domain, Free quota, delivery isolation and
                    fixed dispatch are not reviewed/configured. Stored replies are not sent.
                  </p>
                )}
                <p>
                  Queued replies need a confirmed address and a separate fresh-TOTP send.
                  Attempted/unknown messages cannot be retried or cancelled.
                </p>
                <ul>
                  {selected.messages.map((item) => (
                    <li key={item.id}>
                      <strong>
                        {item.kind} — {item.delivery.replaceAll("_", " ")}
                      </strong>
                      <p className="inquiry-plain-text">
                        {item.text || "Fixed address-confirmation message"}
                      </p>
                      {(["queued", "blocked_verification"] as string[]).includes(item.delivery) && (
                        <>
                          <button
                            type="button"
                            disabled={
                              privacyLocked ||
                              !sendingEnabled ||
                              item.sendAuthorized ||
                              (item.kind === "reply" && !selected.contactVerified)
                            }
                            onClick={() =>
                              change({
                                kind: "send",
                                id: selected.id,
                                version: selected.version,
                                messageId: item.id,
                              })
                            }
                          >
                            Authorize and send this message
                          </button>
                          <button
                            type="button"
                            disabled={privacyLocked}
                            onClick={() =>
                              change({
                                kind: "cancel_message",
                                id: selected.id,
                                version: selected.version,
                                messageId: item.id,
                              })
                            }
                          >
                            Cancel unattempted message
                          </button>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
                {messageCursor && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void perform("read", {
                        kind: "messages",
                        id: selected.id,
                        cursor: messageCursor,
                      })
                    }
                  >
                    Read older message page
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void perform("read", { kind: "detail", id: selected.id })}
                >
                  Refresh inquiry and latest messages
                </button>
              </article>
            )}
          </>
        )}
      </div>
    </section>
  );
}
