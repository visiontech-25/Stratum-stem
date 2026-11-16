"use client";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { invalidateGeneration } from "@/lib/invalidate-generation";
import { z } from "zod";
import {
  faqCommand,
  faqReadCommand,
  faqRecord,
  faqReply,
  type FaqCommand,
  type FaqReadCommand,
} from "@/lib/faq-contract";
import { staffBoundedJson } from "@/lib/staff-browser-http";

type FaqRecord = z.infer<typeof faqRecord>;
type History = Extract<z.infer<typeof faqReply>, { state: "history" }>;
const preparation = z.strictObject({
  state: z.literal("prepared"),
  csrf: z.string().regex(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/),
});
const factorReply = z.strictObject({
  state: z.literal("factors"),
  factors: z.array(z.strictObject({ id: z.string().uuid() })).max(10),
});

/** Separate FAQ editor with exact versions, publication destination and fresh own TOTP.
 * @param enabled Configuration-only availability; every request independently checks native authority.
 * @param historyEnabled Separate genuine content-history/revert review; reverting never restores publication or approval.
 * @remarks No mount read/autosave/retry. Hiding/expiry clears private drafts and TOTP; interrupted attempted
 * changes remain locked as unknown. The escaped local preview is not a public draft-mode handoff.
 */
export function FaqPortalControl({
  enabled,
  historyEnabled = false,
}: {
  enabled: boolean;
  historyEnabled?: boolean;
}) {
  const [history, setHistory] = useState<History | null>(null),
    [sourceVersion, setSourceVersion] = useState<number | null>(null);
  const [records, setRecords] = useState<FaqRecord[]>([]),
    [selected, setSelected] = useState<FaqRecord | null>(null);
  const [editing, setEditing] = useState(false),
    [editorKey, setEditorKey] = useState(0);
  const [question, setQuestion] = useState(""),
    [answer, setAnswer] = useState("");
  const [factors, setFactors] = useState<{ id: string }[]>([]),
    [busy, setBusy] = useState(false),
    [locked, setLocked] = useState(false);
  const [message, setMessage] = useState("No private FAQ records requested.");
  const pending = useRef<AbortController | null>(null),
    reservation = useRef(false),
    generation = useRef(0);
  const uncertain = useRef(false),
    mutation = useRef(false),
    form = useRef<HTMLFormElement>(null);
  const factor = useRef<HTMLSelectElement>(null),
    code = useRef<HTMLInputElement>(null),
    revertReference = useRef<HTMLInputElement>(null);
  const privateRegion = useRef<HTMLDivElement>(null),
    expiry = useRef<ReturnType<typeof setTimeout> | null>(null),
    expiresAt = useRef(0);
  const clearCode = useCallback(() => {
    if (code.current) code.current.value = "";
  }, []);
  const clearPresentation = useCallback(() => {
    if (privateRegion.current) privateRegion.current.hidden = true;
    setRecords([]);
    setSelected(null);
    setHistory(null);
    setSourceVersion(null);
    setFactors([]);
    setEditing(false);
    setQuestion("");
    setAnswer("");
    form.current?.reset();
    clearCode();
    if (factor.current) factor.current.value = "";
    if (revertReference.current) revertReference.current.value = "";
    expiresAt.current = 0;
    if (expiry.current) clearTimeout(expiry.current);
    expiry.current = null;
  }, [clearCode]);
  useEffect(() => {
    const clear = () => {
      generation.current++;
      clearCode();
      if (pending.current && mutation.current) {
        uncertain.current = true;
        setLocked(true);
        setMessage("Interrupted FAQ change: outcome unknown. Do not repeat it.");
      }
      pending.current?.abort();
      pending.current = null;
      reservation.current = false;
      mutation.current = false;
      setBusy(false);
      clearPresentation();
    };
    const visibility = () => {
      if (document.visibilityState !== "visible") clear();
    };
    clear();
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", clear);
    window.addEventListener("pageshow", clear);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", clear);
      window.removeEventListener("pageshow", clear);
      invalidateGeneration(generation);
      pending.current?.abort();
      if (expiry.current) clearTimeout(expiry.current);
      clearCode();
    };
  }, [clearCode, clearPresentation, enabled, historyEnabled]);
  function armPresentation() {
    expiresAt.current = Date.now() + 300000;
    if (privateRegion.current) privateRegion.current.hidden = false;
    if (expiry.current) clearTimeout(expiry.current);
    expiry.current = setTimeout(() => {
      generation.current++;
      if (pending.current && mutation.current) {
        uncertain.current = true;
        setLocked(true);
      }
      pending.current?.abort();
      pending.current = null;
      reservation.current = false;
      mutation.current = false;
      setBusy(false);
      clearPresentation();
      setMessage(
        uncertain.current
          ? "FAQ outcome remains unknown. Do not repeat it."
          : "Five-minute private FAQ presentation expired. Read explicitly again.",
      );
    }, 300000);
  }
  function edit(record: FaqRecord | null) {
    if (
      !enabled ||
      reservation.current ||
      uncertain.current ||
      document.visibilityState !== "visible"
    )
      return;
    if (record && expiresAt.current <= Date.now()) {
      clearPresentation();
      setMessage("FAQ presentation expired. Read explicitly again.");
      return;
    }
    clearCode();
    setHistory(null);
    setSourceVersion(null);
    setFactors([]);
    if (revertReference.current) revertReference.current.value = "";
    if (!record) {
      clearPresentation();
      armPresentation();
    }
    setSelected(record);
    setQuestion(record?.fields.question ?? "");
    setAnswer(record?.fields.answer ?? "");
    setEditorKey((value) => value + 1);
    setEditing(true);
  }
  async function perform(
    action: "list" | "history" | "factors" | "change",
    command?: FaqCommand,
    read?: Extract<FaqReadCommand, { kind: "history" }>,
  ) {
    if (
      !enabled ||
      reservation.current ||
      document.visibilityState !== "visible" ||
      (action === "change" && uncertain.current)
    )
      return;
    if ((action === "history" || command?.kind === "revert") && !historyEnabled) return;
    if (action === "change" && expiresAt.current <= Date.now()) {
      clearPresentation();
      setMessage("FAQ presentation expired. Read explicitly again.");
      return;
    }
    if (action === "factors" && (uncertain.current || expiresAt.current <= Date.now())) {
      clearPresentation();
      setMessage("Read or start a FAQ draft explicitly before loading factors.");
      return;
    }
    if (
      action === "history" &&
      (!read ||
        (read.beforeVersion !== null &&
          (expiresAt.current <= Date.now() ||
            history?.record.id !== read.id ||
            history.nextVersion !== read.beforeVersion)))
    ) {
      clearCode();
      setMessage("Read the first history page explicitly again.");
      return;
    }
    const before = selected,
      priorHistory = history;
    const submittedCode = code.current?.value ?? "",
      submittedFactor = factor.current?.value ?? "";
    clearCode();
    if (
      command &&
      (!/^\d{6}$/.test(submittedCode) || !factors.some((item) => item.id === submittedFactor))
    ) {
      setMessage(
        "Load your own verified factors and enter fresh six-digit TOTP for this exact FAQ change.",
      );
      return;
    }
    if (
      command &&
      (command.kind === "save"
        ? command.version !== (before?.version ?? 0) ||
          (before !== null && command.id !== before.id)
        : !before || command.id !== before.id || command.version !== before.version)
    )
      return;
    if (
      command?.kind === "revert" &&
      (!before ||
        before.id !== command.id ||
        before.version !== command.version ||
        priorHistory?.record.id !== command.id ||
        priorHistory.record.version !== command.version ||
        !priorHistory.entries.some((row) => row.version === command.sourceVersion))
    )
      return;
    reservation.current = true;
    setBusy(true);
    mutation.current = false;
    if (action !== "factors") clearPresentation();
    else {
      setQuestion("");
      setAnswer("");
      form.current?.reset();
      setFactors([]);
      if (factor.current) factor.current.value = "";
      const reference = form.current?.elements.namedItem("reviewReference");
      if (reference instanceof HTMLInputElement) reference.value = "";
    }
    if (revertReference.current) revertReference.current.value = "";
    const current = ++generation.current,
      controller = new AbortController();
    pending.current = controller;
    const timer = setTimeout(() => controller.abort(), 45000);
    let attempted = false;
    setMessage("Request pending. No FAQ change or publication is confirmed.");
    try {
      const prepare = await staffBoundedJson(
        "/api/faqs",
        { method: "GET", headers: { Accept: "application/json" } },
        controller.signal,
      );
      if (prepare.status !== 200) throw new Error("Preparation denied.");
      const ready = preparation.parse(prepare.body);
      if (controller.signal.aborted || current !== generation.current)
        throw new Error("Interrupted.");
      const data = new URLSearchParams({ action, csrf: ready.csrf });
      if ((read && (command || action !== "history")) || (action === "change" && !command))
        throw new Error("Exact FAQ operation required.");
      if (read) data.set("read", JSON.stringify(faqReadCommand.parse(read)));
      if (command) {
        data.set("command", JSON.stringify(faqCommand.parse(command)));
        data.set("code", submittedCode);
        data.set("factor_id", submittedFactor);
      }
      mutation.current = action === "change";
      attempted = true;
      const response = await staffBoundedJson(
        "/api/faqs",
        {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
          },
          body: data,
        },
        controller.signal,
        4_000_000,
      );
      if (current !== generation.current) return;
      if (controller.signal.aborted || document.visibilityState !== "visible")
        throw new Error("Interrupted.");
      if (action === "factors" && response.status === 200) {
        const loaded = factorReply.parse(response.body).factors;
        if (
          new Set(loaded.map((row) => row.id)).size !== loaded.length ||
          expiresAt.current <= Date.now()
        )
          throw new Error("Invalid factors/expired presentation.");
        setFactors(loaded);
        setMessage("Own verified factors loaded. Each FAQ change requires a new TOTP.");
        return;
      }
      const reply = faqReply.parse(response.body);
      if (
        (["listed", "committed", "history", "reverted"].includes(reply.state) &&
          response.status !== 200) ||
        (reply.state === "unknown" && response.status !== 503)
      )
        throw new Error("Invalid evidence status.");
      if (reply.state === "history") {
        if (
          action !== "history" ||
          !read ||
          reply.record.id !== read.id ||
          reply.entries.some(
            (row) => read.beforeVersion !== null && row.version >= read.beforeVersion,
          )
        )
          throw new Error("Wrong FAQ history.");
        armPresentation();
        setHistory(reply);
        setSelected(reply.record);
        setRecords([reply.record]);
        setMessage(
          "Ten-entry same-record content history returned. Historical state is not current approval, publication or restore authority.",
        );
      } else if (reply.state === "reverted") {
        const revert = command?.kind === "revert" ? command : null;
        const source = revert
          ? priorHistory?.entries.find((row) => row.version === revert.sourceVersion)
          : undefined;
        if (
          action !== "change" ||
          !revert ||
          !source ||
          !before ||
          reply.record.id !== revert.id ||
          reply.record.version !== revert.version + 1 ||
          reply.sourceVersion !== revert.sourceVersion ||
          reply.record.published !== before.published ||
          JSON.stringify(reply.record.fields) !==
            JSON.stringify({ ...source.fields, reviewReference: revert.reviewReference })
        )
          throw new Error("Wrong FAQ revert receipt.");
        setMessage(
          "Content-only FAQ revert COMMIT acknowledged as a new draft. Prior public snapshot unchanged; reapproval/publication are separate. Read separately for current content.",
        );
      } else if (reply.state === "listed") {
        if (
          action !== "list" ||
          new Set(reply.records.map((record) => record.id)).size !== reply.records.length
        )
          throw new Error("Wrong FAQ catalogue.");
        armPresentation();
        setRecords(reply.records);
        setSelected(null);
        setEditing(false);
        setQuestion("");
        setAnswer("");
        form.current?.reset();
        setMessage(
          "Authorized FAQ catalogue loaded. Publication snapshots are separate from draft changes.",
        );
      } else if (reply.state === "committed") {
        const expected =
          command?.kind === "save"
            ? "draft"
            : command?.kind === "approve"
              ? "approved"
              : command?.kind === "publish"
                ? "published"
                : "withdrawn";
        if (
          action !== "change" ||
          !command ||
          command.kind === "revert" ||
          reply.record.id !== command.id ||
          reply.record.version !== command.version + 1 ||
          reply.record.state !== expected ||
          JSON.stringify(reply.record.fields) !==
            JSON.stringify(command.kind === "save" ? command.fields : before?.fields) ||
          reply.record.published !==
            (command.kind === "publish"
              ? true
              : command.kind === "withdraw"
                ? false
                : (before?.published ?? false))
        )
          throw new Error("Wrong FAQ receipt.");
        armPresentation();
        setRecords((old) => [
          ...old.filter((record) => record.id !== reply.record.id),
          reply.record,
        ]);
        setSelected(reply.record);
        setQuestion(reply.record.fields.question);
        setAnswer(reply.record.fields.answer);
        setEditorKey((value) => value + 1);
        setEditing(true);
        setMessage(
          `Committed FAQ version ${reply.record.version}: ${reply.record.state}. ${command.kind === "publish" ? "Exact approved FAQ published to its named destination." : command.kind === "withdraw" ? "Current public snapshot withdrawn; immutable history preserved." : "The prior public snapshot, if any, was not changed."}`,
        );
      } else if (reply.state === "unknown") {
        if (action !== "change") throw new Error("Unexpected mutation evidence.");
        uncertain.current = true;
        setLocked(true);
        clearPresentation();
        setMessage(
          "FAQ outcome unknown. Do not retry; controlled administrator reconciliation is required.",
        );
      } else if (reply.state === "denied") {
        clearPresentation();
        setMessage(
          "Request denied. Check current access, exact record version and destination. No change from this request is confirmed.",
        );
      } else throw new Error("Unexpected FAQ reply purpose.");
    } catch {
      if (current !== generation.current) return;
      clearPresentation();
      if (action === "change" && attempted) {
        uncertain.current = true;
        setLocked(true);
        setMessage("FAQ outcome unknown. Cancellation is not rollback; do not repeat it.");
      } else
        setMessage("FAQ request unavailable or interrupted; catalogue coverage is unconfirmed.");
    } finally {
      clearTimeout(timer);
      if (current === generation.current) {
        pending.current = null;
        reservation.current = false;
        mutation.current = false;
        setBusy(false);
      }
    }
  }
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (reservation.current || uncertain.current) return;
    try {
      const data = new FormData(event.currentTarget);
      const command = faqCommand.parse({
        kind: "save",
        id: selected?.id ?? crypto.randomUUID(),
        version: selected?.version ?? 0,
        fields: {
          destination: data.get("destination"),
          question,
          answer,
          position: Number(data.get("position")),
          reviewReference: data.get("reviewReference"),
        },
      });
      void perform("change", command);
    } catch {
      clearCode();
      setMessage(
        "Check bounded question/answer, exact destination, ordering and a genuine private review reference.",
      );
    }
  }
  function transition(kind: "approve" | "publish" | "withdraw") {
    if (!selected || reservation.current || uncertain.current) return;
    if (
      !window.confirm(
        `${kind} stored FAQ version ${selected.version} at ${selected.fields.destination}? Unsaved fields are not used. Withdrawal preserves history.`,
      )
    ) {
      clearCode();
      return;
    }
    void perform("change", faqCommand.parse({ kind, id: selected.id, version: selected.version }));
  }
  const selectSource = useCallback(
    (version: number) => {
      if (
        reservation.current ||
        uncertain.current ||
        !historyEnabled ||
        !history ||
        document.visibilityState !== "visible"
      )
        return;
      if (expiresAt.current <= Date.now()) {
        clearPresentation();
        return;
      }
      if (
        !history.entries.some((row) => row.version === version && version < history.record.version)
      )
        return;
      clearCode();
      setSourceVersion(version);
      if (revertReference.current) revertReference.current.value = "";
    },
    [clearCode, clearPresentation, history, historyEnabled],
  );
  function revert() {
    if (
      reservation.current ||
      uncertain.current ||
      !historyEnabled ||
      !history ||
      !selected ||
      sourceVersion === null
    )
      return;
    try {
      const source = history.entries.find((row) => row.version === sourceVersion);
      const parsed = faqCommand.parse({
        kind: "revert",
        id: selected.id,
        version: selected.version,
        sourceVersion,
        reviewReference: revertReference.current?.value ?? "",
      });
      if (parsed.kind !== "revert") throw new Error("Exact revert required.");
      const command = parsed;
      if (
        !source ||
        source.version >= selected.version ||
        history.record.id !== selected.id ||
        history.record.version !== selected.version ||
        source.fields.reviewReference === command.reviewReference ||
        selected.fields.reviewReference === command.reviewReference
      )
        throw new Error("New review required.");
      if (
        !window.confirm(
          `Copy only FAQ content from version ${sourceVersion} into a new draft after current version ${selected.version}? A genuine new review is required. Approval is not restored and the public snapshot is unchanged; withdraw first if the destination differs.`,
        )
      ) {
        clearCode();
        return;
      }
      void perform("change", command);
    } catch {
      clearCode();
      setMessage(
        "Select an exact earlier version and provide a genuinely new private review reference. Read again after expiry.",
      );
    }
  }
  const disabled = !enabled || busy || locked;
  return (
    <section aria-labelledby="faq-controls-title">
      <h2 id="faq-controls-title">FAQ records</h2>
      <p>
        Only real reviewed answers belong here. Draft changes never silently replace a public
        snapshot; withdraw before changing a published record&apos;s destination. No testimonials,
        private inquiry text, passwords or API keys.
      </p>
      {!enabled && (
        <p role="note">
          Requests unavailable: reviewed isolated FAQ runtime prerequisites are missing. Do not
          enter private evidence or authenticator codes.
        </p>
      )}
      <p role="status" aria-live="polite">
        {message}
      </p>
      <div className="staff-actions">
        <button type="button" disabled={!enabled || busy} onClick={() => void perform("list")}>
          Load authorized FAQs
        </button>
        <button
          type="button"
          disabled={disabled || (!editing && !selected)}
          onClick={() => void perform("factors")}
        >
          Load my verified factors (clears drafts)
        </button>
        <button type="button" disabled={disabled} onClick={() => edit(null)}>
          New FAQ
        </button>
      </div>
      <div ref={privateRegion} hidden={records.length === 0 && !editing && !history}>
        <ul>
          {records.map((record) => (
            <li key={record.id}>
              <button type="button" disabled={disabled} onClick={() => edit(record)}>
                {record.fields.question}
              </button>{" "}
              {record.fields.destination} · version {record.version} · {record.state}
              {record.published ? " · public snapshot exists" : ""}
              <button
                type="button"
                disabled={!enabled || busy || !historyEnabled}
                onClick={() =>
                  void perform("history", undefined, {
                    kind: "history",
                    id: record.id,
                    beforeVersion: null,
                  })
                }
              >
                Read content history
              </button>
            </li>
          ))}
        </ul>
        {history && (
          <section aria-labelledby="faq-history-title">
            <h3 id="faq-history-title">Retained FAQ content history</h3>
            <p>
              Current version {history.record.version}. This page shows at most ten earlier or
              current versions, not complete history. Historical approval/publication grants no
              current authority. Private review references stay here.
            </p>
            {history.entries.length === 0 && <p>No earlier versions in this requested page.</p>}
            <ol>
              {history.entries.map((entry) => (
                <li key={entry.version}>
                  <h4>
                    Version {entry.version} · historical {entry.state}
                  </h4>
                  <p>
                    {entry.fields.destination} · order {entry.fields.position}
                  </p>
                  <time dateTime={entry.recordedAt}>{entry.recordedAt}</time>
                  <p>{entry.fields.question}</p>
                  <p className="policy-notice-preview">{entry.fields.answer}</p>
                  <p>Private review reference: {entry.fields.reviewReference}</p>
                  <button
                    type="button"
                    disabled={disabled || entry.version >= history.record.version}
                    onClick={() => selectSource(entry.version)}
                  >
                    {sourceVersion === entry.version
                      ? "Selected exact source"
                      : "Select earlier content source"}
                  </button>
                </li>
              ))}
            </ol>
            {history.nextVersion !== null && (
              <button
                type="button"
                disabled={!enabled || busy || !historyEnabled}
                onClick={() =>
                  void perform("history", undefined, {
                    kind: "history",
                    id: history.record.id,
                    beforeVersion: history.nextVersion,
                  })
                }
              >
                Read next older page
              </button>
            )}
            <fieldset disabled={disabled || sourceVersion === null}>
              <legend>
                Content-only revert from exact version {sourceVersion ?? "not selected"}
              </legend>
              <p>
                A new draft copies the selected text, destination and order with a new real review
                reference. Public snapshot is unchanged. Load factors first: doing so clears draft
                inputs/reference, not the expiring selected source.
              </p>
              <label>
                New genuine private review reference{" "}
                <input ref={revertReference} maxLength={200} autoComplete="off" />
              </label>
              <button type="button" onClick={revert}>
                Confirm content-only revert with fresh own TOTP
              </button>
            </fieldset>
          </section>
        )}
        <fieldset disabled={disabled}>
          <legend>Fresh own TOTP for the next exact operation</legend>
          <label>
            Verified factor{" "}
            <select ref={factor} defaultValue="">
              <option value="">Choose own factor</option>
              {factors.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.id}
                </option>
              ))}
            </select>
          </label>
          <label>
            Authenticator code{" "}
            <input
              ref={code}
              type="password"
              inputMode="numeric"
              pattern="[0-9]{6}"
              maxLength={6}
              autoComplete="off"
            />
          </label>
        </fieldset>
        {editing && (
          <form ref={form} key={editorKey} onSubmit={save}>
            <fieldset disabled={disabled}>
              <legend>
                {selected ? `Edit stored version ${selected.version}` : "New FAQ draft"}
              </legend>
              <label>
                Exact public destination{" "}
                <select
                  name="destination"
                  defaultValue={selected?.fields.destination ?? "home.faq"}
                >
                  <option value="home.faq">Home · /#faq</option>
                  <option value="academy.faq">Academy · /academy#academy-faq</option>
                </select>
              </label>
              <label>
                Question{" "}
                <input
                  required
                  maxLength={300}
                  value={question}
                  onChange={(event) => setQuestion(event.target.value)}
                />
              </label>
              <label>
                Plain answer{" "}
                <textarea
                  required
                  maxLength={4000}
                  value={answer}
                  onChange={(event) => setAnswer(event.target.value)}
                />
              </label>
              <label>
                Order (0–999){" "}
                <input
                  name="position"
                  type="number"
                  required
                  min={0}
                  max={999}
                  step={1}
                  defaultValue={selected?.fields.position ?? 0}
                />
              </label>
              <label>
                Private genuine review reference{" "}
                <input
                  name="reviewReference"
                  required
                  maxLength={200}
                  defaultValue={selected?.fields.reviewReference ?? ""}
                  autoComplete="off"
                />
              </label>
              <button type="submit">Save new draft version</button>
            </fieldset>
          </form>
        )}
        {editing && (
          <section aria-labelledby="faq-preview-title">
            <h3 id="faq-preview-title">Local escaped draft preview — not published</h3>
            <h4>{question}</h4>
            <p className="policy-notice-preview">{answer}</p>
          </section>
        )}
        {selected && (
          <div className="staff-actions">
            <button
              type="button"
              disabled={disabled || selected.state !== "draft"}
              onClick={() => transition("approve")}
            >
              Approve exact stored draft
            </button>
            <button
              type="button"
              disabled={disabled || selected.state !== "approved"}
              onClick={() => transition("publish")}
            >
              Publish exact approved version
            </button>
            <button
              type="button"
              disabled={disabled || !selected.published}
              onClick={() => transition("withdraw")}
            >
              Withdraw public snapshot
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
