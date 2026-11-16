"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { invalidateGeneration } from "@/lib/invalidate-generation";
import { z } from "zod";
import {
  supportReadCommand,
  supportChangeCommand,
  supportReply,
  type SupportReadCommand,
  type SupportChangeCommand,
} from "@/lib/support-contract";
import { staffBoundedJson } from "@/lib/staff-browser-http";
const preparation = z.strictObject({
  state: z.literal("prepared"),
  csrf: z.string().regex(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/),
});
const factorReply = z.strictObject({
  state: z.literal("factors"),
  factors: z.array(z.strictObject({ id: z.string().uuid() })).max(10),
});
type View = Extract<z.infer<typeof supportReply>, { state: "queue" | "thread" }>;

/** Explicit bounded support inbox and handling; no mount read, mail dispatch, private contact or rights fulfillment.
 * @param enabled Reviewed isolated runtime availability, not native staff purpose authority.
 * @remarks Private text/drafts clear synchronously on hiding, read/change dispatch and five-minute expiry.
 * Explicit factor loading retains only the current bounded thread; unknown writes stay locked.
 */
export function SupportControl({ enabled }: { enabled: boolean }) {
  const [view, setView] = useState<View | null>(null),
    [factors, setFactors] = useState<{ id: string }[]>([]);
  const [busy, setBusy] = useState(false),
    [locked, setLocked] = useState(false);
  const [message, setMessage] = useState(
    "No support records requested. Read a bounded status queue explicitly.",
  );
  const queueStatus = useRef<HTMLSelectElement>(null),
    newStatus = useRef<HTMLSelectElement>(null),
    assignee = useRef<HTMLInputElement>(null);
  const replyText = useRef<HTMLTextAreaElement>(null),
    code = useRef<HTMLInputElement>(null),
    factor = useRef<HTMLSelectElement>(null),
    confirm = useRef<HTMLInputElement>(null);
  const privateRegion = useRef<HTMLDivElement>(null),
    pending = useRef<AbortController | null>(null),
    generation = useRef(0);
  const mutating = useRef(false),
    uncertain = useRef(false),
    presentation = useRef<ReturnType<typeof setTimeout> | null>(null),
    expiresAt = useRef(0);
  const clearDraft = useCallback(() => {
    setFactors([]);
    for (const input of [assignee, replyText, code]) if (input.current) input.current.value = "";
    if (newStatus.current) newStatus.current.value = "";
    if (factor.current) factor.current.value = "";
    if (confirm.current) confirm.current.checked = false;
  }, []);
  const clear = useCallback(() => {
    if (privateRegion.current) privateRegion.current.hidden = true;
    setView(null);
    clearDraft();
    expiresAt.current = 0;
    if (presentation.current) clearTimeout(presentation.current);
    presentation.current = null;
  }, [clearDraft]);
  useEffect(() => {
    const hide = () => {
      generation.current++;
      if (pending.current && mutating.current) {
        uncertain.current = true;
        setLocked(true);
      }
      pending.current?.abort();
      pending.current = null;
      mutating.current = false;
      clear();
      setBusy(false);
      setMessage(
        uncertain.current
          ? "Interrupted support change: outcome unknown. Do not repeat it."
          : "Private support presentation and drafts cleared. Read explicitly again.",
      );
    };
    const visibility = () => {
      if (document.visibilityState !== "visible") hide();
    };
    const restore = () => hide();
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", restore);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", restore);
      invalidateGeneration(generation);
      pending.current?.abort();
      if (presentation.current) clearTimeout(presentation.current);
    };
  }, [clear]);
  function show(current: View) {
    setView(current);
    clearDraft();
    expiresAt.current = Date.now() + 300000;
    if (privateRegion.current) privateRegion.current.hidden = false;
    if (presentation.current) clearTimeout(presentation.current);
    presentation.current = setTimeout(() => {
      generation.current++;
      if (pending.current && mutating.current) {
        uncertain.current = true;
        setLocked(true);
      }
      pending.current?.abort();
      pending.current = null;
      mutating.current = false;
      clear();
      setBusy(false);
      setMessage(
        uncertain.current
          ? "Presentation expired during an unconfirmed change. Do not retry."
          : "Five-minute private support presentation expired. Read explicitly again.",
      );
    }, 300000);
  }
  async function perform(
    read: SupportReadCommand,
    action: "read" | "factors" | "change" = "read",
    command?: SupportChangeCommand,
  ) {
    if (
      !enabled ||
      pending.current ||
      document.visibilityState !== "visible" ||
      (action === "change" && uncertain.current)
    )
      return;
    if (action !== "read" && expiresAt.current <= Date.now()) {
      clear();
      setMessage("Private support presentation expired. Read explicitly again.");
      return;
    }
    const before = view,
      enteredCode = code.current?.value ?? "",
      selectedFactor = factor.current?.value ?? "";
    if (code.current) code.current.value = "";
    if (
      action !== "read" &&
      (before?.state !== "thread" ||
        before.redactedAt !== null ||
        read.kind !== "thread" ||
        read.id !== before.id)
    )
      return;
    if (action === "change") {
      if (
        !command ||
        before?.state !== "thread" ||
        command.id !== before.id ||
        command.version !== before.version ||
        confirm.current?.checked !== true ||
        !/^\d{6}$/.test(enteredCode) ||
        !factors.some((item) => item.id === selectedFactor)
      ) {
        setMessage(
          "Confirm the exact versioned decision, select a loaded own factor and enter fresh six-digit TOTP.",
        );
        return;
      }
      if (
        !window.confirm(
          `${command.kind} for support report ${before.id}, exact version ${before.version}? A reply becomes visible inside the owning customer's account. No mail, export or deletion is performed.`,
        )
      )
        return;
    }
    const controller = new AbortController(),
      currentGeneration = ++generation.current;
    pending.current = controller;
    mutating.current = false;
    setBusy(true);
    // Factors need the retained exact thread; all other requests replace prior private presentation.
    if (action === "factors") clearDraft();
    else clear();
    const timer = setTimeout(() => controller.abort(), 45000);
    let attempted = false;
    try {
      const ready = await staffBoundedJson("/api/support", { method: "GET" }, controller.signal);
      if (ready.status !== 200) throw new Error("Unavailable.");
      const csrf = preparation.parse(ready.body).csrf;
      if (
        currentGeneration !== generation.current ||
        controller.signal.aborted ||
        document.visibilityState !== "visible"
      )
        throw new Error("Interrupted.");
      const form = new URLSearchParams({
        action,
        csrf,
        read: JSON.stringify(supportReadCommand.parse(read)),
      });
      if (command) {
        form.set("command", JSON.stringify(command));
        form.set("code", enteredCode);
        form.set("factor_id", selectedFactor);
      }
      mutating.current = action === "change";
      attempted = true;
      const response = await staffBoundedJson(
        "/api/support",
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
          body: form,
        },
        controller.signal,
        1048576,
      );
      if (currentGeneration !== generation.current) return;
      if (controller.signal.aborted || document.visibilityState !== "visible")
        throw new Error("Interrupted.");
      if (action === "factors" && response.status === 200) {
        const loaded = factorReply.parse(response.body).factors;
        if (new Set(loaded.map((item) => item.id)).size !== loaded.length)
          throw new Error("Invalid factors.");
        if (view !== before || !presentation.current || expiresAt.current <= Date.now())
          throw new Error("Expired thread.");
        setFactors(loaded);
        setMessage(
          "Own verified factors loaded. Current purpose, assignment and exact version are still checked natively for every write.",
        );
        return;
      }
      const result = supportReply.parse(response.body);
      if (result.state === "denied" && response.status >= 400) {
        clear();
        setMessage(
          "Denied. Current authority, assignment, version or own factor may have changed. No change confirmed.",
        );
        return;
      }
      if (result.state === "unknown" && action === "change" && response.status === 503) {
        uncertain.current = true;
        setLocked(true);
        clear();
        setMessage(
          "Support outcome unknown. Do not repeat the change; controlled evidence reconciliation is required.",
        );
        return;
      }
      if (response.status !== 200) throw new Error("Invalid status.");
      if (
        action === "read" &&
        (read.kind === "queue"
          ? result.state === "queue" &&
            result.status === read.status &&
            !result.entries.some((row) => row.id === read.after)
          : result.state === "thread" &&
            result.id === read.id &&
            !result.entries.some((row) => row.id === read.after))
      ) {
        if (result.state !== "queue" && result.state !== "thread") throw new Error("Wrong view.");
        show(result);
        setMessage(
          uncertain.current
            ? "Support read returned. The earlier unknown change remains locked, not reconciled by reading."
            : "Bounded native support snapshot returned; no contact, mail or rights fulfillment authority.",
        );
        return;
      }
      if (
        action === "change" &&
        command &&
        before?.state === "thread" &&
        result.state === "committed" &&
        result.operation === command.kind &&
        result.record.id === before.id &&
        result.record.version === before.version + 1 &&
        result.record.category === before.category &&
        result.record.createdAt === before.createdAt &&
        Date.parse(result.record.updatedAt) >= Date.parse(before.updatedAt) &&
        result.event.kind === command.kind &&
        result.event.version === result.record.version &&
        result.event.status === result.record.status &&
        (command.kind === "reply"
          ? result.event.text === command.text &&
            result.record.status === before.status &&
            result.record.assignedTo === before.assignedTo
          : command.kind === "status"
            ? result.record.status === command.status &&
              result.record.assignedTo === before.assignedTo &&
              result.event.text === null
            : result.record.assignedTo === command.assignedTo &&
              result.record.status === before.status &&
              result.event.text === null)
      ) {
        setMessage(
          `Exact ${command.kind} COMMIT acknowledged with retained immutable handling evidence. Read the thread separately for a new snapshot. No email or data-rights fulfillment occurred.`,
        );
        return;
      }
      throw new Error("Wrong purpose receipt.");
    } catch {
      if (currentGeneration !== generation.current) return;
      clear();
      if (action === "change" && attempted) {
        uncertain.current = true;
        setLocked(true);
        setMessage("Support change unconfirmed. Mutation locked; cancellation is not rollback.");
      } else setMessage("Support read or own-factor request unavailable. No change confirmed.");
    } finally {
      clearTimeout(timer);
      if (currentGeneration === generation.current) {
        pending.current = null;
        mutating.current = false;
        setBusy(false);
      }
    }
  }
  function change(kind: SupportChangeCommand["kind"]) {
    if (view?.state !== "thread") return;
    const base = { kind, id: view.id, version: view.version };
    const parsed = supportChangeCommand.safeParse(
      kind === "reply"
        ? { ...base, text: replyText.current?.value }
        : kind === "status"
          ? { ...base, status: newStatus.current?.value }
          : { ...base, assignedTo: assignee.current?.value.trim() || null },
    );
    if (!parsed.success) {
      setMessage(
        "Enter exact bounded command fields. Assignment accepts an actual native staff UUID or empty for unassigned; replies are plain text, no secrets.",
      );
      return;
    }
    void perform({ kind: "thread", id: view.id, after: null }, "change", parsed.data);
  }
  return (
    <section className="staff-form" aria-label="Private customer support" aria-busy={busy}>
      <p role="status" aria-live="polite">
        {message}
      </p>
      {!enabled && (
        <p>
          Requests disabled pending native SQL, enforceable Free isolation, own-MFA and support
          handling/retention reviews.
        </p>
      )}
      <label>
        Queue status
        <select ref={queueStatus} disabled={!enabled || busy}>
          <option value="open">Open</option>
          <option value="in_progress">In progress</option>
          <option value="resolved">Resolved</option>
        </select>
      </label>
      <button
        type="button"
        disabled={!enabled || busy}
        onClick={() => {
          const parsed = supportReadCommand.safeParse({
            kind: "queue",
            status: queueStatus.current?.value,
            after: null,
          });
          if (parsed.success) void perform(parsed.data);
        }}
      >
        Read first support queue page
      </button>
      {view && (
        <div ref={privateRegion}>
          {view.state === "queue" ? (
            <>
              <h2>{view.status.replaceAll("_", " ")} support — one bounded page</h2>
              {view.entries.length === 0 ? (
                <p>No visible reports returned for this status and cursor.</p>
              ) : (
                <ul>
                  {view.entries.map((row) => (
                    <li key={row.id}>
                      <p>
                        {row.id} · {row.category} · Version {row.version} ·{" "}
                        {row.status.replaceAll("_", " ")} · Assigned{" "}
                        {row.assignedTo ?? "unassigned"}
                      </p>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void perform({ kind: "thread", id: row.id, after: null })}
                      >
                        Read exact report thread
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <button
                type="button"
                disabled={busy || !view.next}
                onClick={() => {
                  if (view.next)
                    void perform({ kind: "queue", status: view.status, after: view.next });
                }}
              >
                Read next queue page
              </button>
            </>
          ) : (
            <>
              <h2>
                Report {view.id} — version {view.version}
              </h2>
              <p>
                {view.category} · {view.status.replaceAll("_", " ")} · Assigned{" "}
                {view.assignedTo ?? "unassigned"}
              </p>
              <p>{view.message}</p>
              <ol>
                {view.entries.map((row) => (
                  <li key={row.id}>
                    <p>
                      Version {row.version} · {row.kind.replaceAll("_", " ")} · {row.status} ·{" "}
                      {row.createdAt}
                    </p>
                    {row.text && <p>{row.text}</p>}
                  </li>
                ))}
              </ol>
              <button
                type="button"
                disabled={busy || !view.next}
                onClick={() => {
                  if (view.next) void perform({ kind: "thread", id: view.id, after: view.next });
                }}
              >
                Read next thread page
              </button>
              {view.redactedAt && (
                <p>
                  Support text redacted after reviewed retention at {view.redactedAt}. This report
                  is frozen; retained history identifiers remain. This is not whole-account
                  deletion.
                </p>
              )}
              <fieldset disabled={busy || locked || view.redactedAt !== null}>
                <legend>Exact handling — native permission remains mandatory</legend>
                <label>
                  Replacement status
                  <select ref={newStatus} defaultValue="">
                    <option value="">Select distinct status</option>
                    <option value="open">Open</option>
                    <option value="in_progress">In progress</option>
                    <option value="resolved">Resolved</option>
                  </select>
                </label>
                <label>
                  Assignee’s exact native staff UUID (empty to unassign)
                  <input ref={assignee} maxLength={36} autoComplete="off" />
                </label>
                <p>
                  Cofounders may assign currently authorized staff. Other editors may claim only an
                  unassigned report to themselves, then handle their own assigned reports. A typed
                  UUID grants no permission.
                </p>
                <label>
                  Plain account-visible reply
                  <textarea ref={replyText} maxLength={4000} autoComplete="off" />
                </label>
                <p>
                  No secrets, child records, payment codes or raw diagnostics. Reply is stored
                  inside the owner’s account; it is not email delivery or proof they read it.
                </p>
                <label>
                  <input ref={confirm} type="checkbox" />I reviewed this exact version and decision
                  for the authorized service purpose.
                </label>
                <button
                  type="button"
                  onClick={() =>
                    void perform({ kind: "thread", id: view.id, after: null }, "factors")
                  }
                >
                  Load own verified TOTP factors
                </button>
                <label>
                  Own factor
                  <select ref={factor}>
                    <option value="">Select own factor</option>
                    {factors.map((row) => (
                      <option key={row.id} value={row.id}>
                        {row.id}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Fresh six-digit TOTP
                  <input ref={code} maxLength={6} inputMode="numeric" autoComplete="off" />
                </label>
                <button type="button" onClick={() => change("assign")}>
                  Change exact assignment — fresh own TOTP
                </button>
                <button type="button" onClick={() => change("status")}>
                  Change exact status — fresh own TOTP
                </button>
                <button
                  type="button"
                  disabled={view.status === "resolved"}
                  onClick={() => change("reply")}
                >
                  Publish exact account reply — fresh own TOTP
                </button>
              </fieldset>
            </>
          )}
        </div>
      )}
      <p>
        Five-minute private presentation only. Hiding, expiry or another read clears it. Reports and
        original evidence are retained; this screen performs no export, deletion, anonymity change
        or provider dispatch.
      </p>
    </section>
  );
}
