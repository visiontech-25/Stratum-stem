"use client";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { invalidateGeneration } from "@/lib/invalidate-generation";
import { staffBoundedJson } from "@/lib/staff-browser-http";
import { z } from "zod";
import {
  mediaCommand,
  mediaDestination,
  mediaReadCommand,
  mediaReply,
  type MediaCommand,
  type MediaPortal,
  type MediaReadCommand,
  mediaRecord,
} from "@/lib/media-contract";
import { publicMediaUrl, videoMediaLink } from "@/lib/media-link-contract";

type Record = z.infer<typeof mediaRecord>;
type History = Extract<z.infer<typeof mediaReply>, { state: "history" }>;
const factorReply = z.strictObject({
  state: z.literal("factors"),
  factors: z.array(z.strictObject({ id: z.string().uuid() })).max(10),
});
const preparation = z.strictObject({
  state: z.literal("prepared"),
  csrf: z.string().regex(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/),
});

/** Explicit fixed media editor/history with own-TOTP content-only revert, never provider or HTML preview.
 * @param portal Exact provider/image portal; changing it clears private presentation.
 * @param enabled Configuration-only availability; each request independently checks native authority.
 * @param historyEnabled Separate genuine history/revert review, disabled by default.
 * @remarks No mount read/autosave/storage/retry. Hiding/expiry clears private content and codes;
 * interrupted attempted writes remain unknown and locked even after later reads. History grants no rights.
 */
export function MediaPortalControl({
  portal,
  enabled,
  historyEnabled = false,
}: {
  portal: MediaPortal;
  enabled: boolean;
  historyEnabled?: boolean;
}) {
  const [records, setRecords] = useState<Record[]>([]),
    [selected, setSelected] = useState<Record | null>(null);
  const [history, setHistory] = useState<History | null>(null),
    [sourceVersion, setSourceVersion] = useState<number | null>(null);
  const [destination, setDestination] = useState<z.infer<typeof mediaDestination>>("home.showcase");
  const [editing, setEditing] = useState(false),
    [editorKey, setEditorKey] = useState(0);
  const [factors, setFactors] = useState<{ id: string }[]>([]),
    [message, setMessage] = useState("No private records have been requested.");
  const [busy, setBusy] = useState(false),
    [locked, setLocked] = useState(false);
  const form = useRef<HTMLFormElement>(null),
    pending = useRef<AbortController | null>(null),
    region = useRef<HTMLDivElement>(null);
  const reservation = useRef(false),
    uncertain = useRef(false),
    mutation = useRef(false),
    generation = useRef(0);
  const factor = useRef<HTMLSelectElement>(null),
    code = useRef<HTMLInputElement>(null),
    reference = useRef<HTMLInputElement>(null);
  const expiresAt = useRef(0),
    expiry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearCode = useCallback(() => {
    if (code.current) code.current.value = "";
  }, []);
  const clearDraft = useCallback(() => {
    form.current?.reset();
    for (const name of ["title", "description", "alt", "url", "reviewReference"]) {
      const field = form.current?.elements.namedItem(name);
      if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)
        field.value = "";
    }
    if (reference.current) reference.current.value = "";
    clearCode();
  }, [clearCode]);
  const clearPresentation = useCallback(() => {
    if (region.current) region.current.hidden = true;
    clearDraft();
    if (factor.current) factor.current.value = "";
    setRecords([]);
    setSelected(null);
    setHistory(null);
    setSourceVersion(null);
    setFactors([]);
    setEditing(false);
    expiresAt.current = 0;
    if (expiry.current) clearTimeout(expiry.current);
    expiry.current = null;
  }, [clearDraft]);
  useEffect(() => {
    const withdraw = () => {
      generation.current++;
      if (pending.current && mutation.current) {
        uncertain.current = true;
        setLocked(true);
        setMessage("Interrupted change: outcome unknown. Do not repeat it.");
      }
      pending.current?.abort();
      pending.current = null;
      reservation.current = false;
      mutation.current = false;
      setBusy(false);
      clearPresentation();
    };
    const visibility = () => {
      if (document.visibilityState !== "visible") withdraw();
    };
    withdraw();
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", withdraw);
    window.addEventListener("pageshow", withdraw);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", withdraw);
      window.removeEventListener("pageshow", withdraw);
      invalidateGeneration(generation);
      pending.current?.abort();
      if (expiry.current) clearTimeout(expiry.current);
      clearDraft();
    };
  }, [clearDraft, clearPresentation, portal, enabled, historyEnabled]);
  function armPresentation() {
    expiresAt.current = Date.now() + 300000;
    if (region.current) region.current.hidden = false;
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
          ? "Media outcome remains unknown. Do not repeat it."
          : "Five-minute private presentation expired. Read explicitly again.",
      );
    }, 300000);
  }
  function edit(record: Record | null) {
    if (
      !enabled ||
      reservation.current ||
      uncertain.current ||
      document.visibilityState !== "visible"
    )
      return;
    if (
      record &&
      (expiresAt.current <= Date.now() ||
        record.portal !== portal ||
        record.record.destination !== destination)
    ) {
      clearPresentation();
      return;
    }
    clearDraft();
    setFactors([]);
    if (factor.current) factor.current.value = "";
    setHistory(null);
    setSourceVersion(null);
    if (!record) {
      clearPresentation();
      armPresentation();
    }
    setSelected(record);
    setEditorKey((value) => value + 1);
    setEditing(true);
  }
  async function perform(
    action: "list" | "history" | "factors" | "change",
    command?: MediaCommand,
    read?: Extract<MediaReadCommand, { kind: "history" }>,
  ) {
    if (
      !enabled ||
      reservation.current ||
      document.visibilityState !== "visible" ||
      (action === "change" && uncertain.current)
    )
      return;
    if ((read || command?.kind === "revert") && !historyEnabled) return;
    if ((action === "change" || action === "factors") && expiresAt.current <= Date.now()) {
      clearPresentation();
      setMessage("Read or start a draft explicitly again.");
      return;
    }
    if (action === "factors" && uncertain.current) return;
    if (
      action === "history" &&
      (!read ||
        read.portal !== portal ||
        read.destination !== destination ||
        (read.beforeVersion !== null &&
          (expiresAt.current <= Date.now() ||
            history?.record.id !== read.id ||
            history.nextVersion !== read.beforeVersion)))
    )
      return;
    const before = selected,
      priorHistory = history,
      feed = destination;
    const submittedCode = code.current?.value ?? "",
      submittedFactor = factor.current?.value ?? "";
    clearCode();
    if (
      command &&
      (!/^\d{6}$/.test(submittedCode) || !factors.some((item) => item.id === submittedFactor))
    ) {
      setMessage(
        "Load own verified factors and enter a fresh six-digit TOTP for this exact change.",
      );
      return;
    }
    if (
      command &&
      (command.portal !== portal ||
        (command.kind === "save"
          ? command.version !== (before?.version ?? 0) ||
            (before !== null && command.id !== before.id) ||
            command.record.destination !== feed
          : !before || command.id !== before.id || command.version !== before.version))
    )
      return;
    if (
      command?.kind === "revert" &&
      (priorHistory?.record.id !== command.id ||
        priorHistory.record.version !== command.version ||
        !priorHistory.entries.some((row) => row.version === command.sourceVersion))
    )
      return;
    reservation.current = true;
    setBusy(true);
    mutation.current = false;
    if (action !== "factors") clearPresentation();
    else {
      clearDraft();
      setFactors([]);
      if (factor.current) factor.current.value = "";
    }
    const current = ++generation.current,
      controller = new AbortController();
    pending.current = controller;
    const timer = setTimeout(() => controller.abort(), 45000);
    let attempted = false;
    setMessage("Request pending. No saved or published outcome is confirmed.");
    try {
      const endpoint = `/api/media/${portal}`;
      const prepare = await staffBoundedJson(
        endpoint,
        { method: "GET", headers: { Accept: "application/json" } },
        controller.signal,
      );
      if (prepare.status !== 200) throw new Error("Preparation denied.");
      const ready = preparation.parse(prepare.body);
      if (
        controller.signal.aborted ||
        current !== generation.current ||
        document.visibilityState !== "visible"
      )
        throw new Error("Interrupted.");
      const data = new URLSearchParams({ csrf: ready.csrf, action, destination: feed });
      if (read) data.set("read", JSON.stringify(mediaReadCommand.parse(read)));
      if (command) {
        data.set("command", JSON.stringify(mediaCommand.parse(command)));
        data.set("code", submittedCode);
        data.set("factor_id", submittedFactor);
      }
      mutation.current = action === "change";
      attempted = true;
      const response = await staffBoundedJson(
        endpoint,
        {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
          },
          body: data,
        },
        controller.signal,
        1_048_576,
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
          throw new Error("Invalid factors/expiry.");
        setFactors(loaded);
        setMessage(
          "Own factors loaded. Draft/reference inputs cleared; each exact change needs fresh TOTP.",
        );
        return;
      }
      const reply = mediaReply.parse(response.body);
      if (
        (["listed", "history", "committed", "reverted"].includes(reply.state) &&
          response.status !== 200) ||
        (reply.state === "unknown" && response.status !== 503)
      )
        throw new Error("Invalid evidence status.");
      if (reply.state === "listed") {
        if (
          action !== "list" ||
          new Set(reply.records.map((row) => row.id)).size !== reply.records.length ||
          reply.records.some((row) => row.portal !== portal || row.record.destination !== feed)
        )
          throw new Error("Wrong feed.");
        armPresentation();
        setRecords(reply.records);
        setMessage(
          reply.records.length
            ? "Current records loaded for this portal/destination."
            : "No records in this requested feed. Nothing uploaded or published.",
        );
      } else if (reply.state === "history") {
        if (
          action !== "history" ||
          !read ||
          reply.record.id !== read.id ||
          reply.record.portal !== portal ||
          reply.record.record.destination !== feed ||
          reply.entries.some(
            (row) => read.beforeVersion !== null && row.version >= read.beforeVersion,
          )
        )
          throw new Error("Wrong history.");
        armPresentation();
        setHistory(reply);
        setSelected(reply.record);
        setRecords([reply.record]);
        setMessage(
          "At most ten same-record versions returned. Historical rights/approval/publication are not current authority; no provider loaded.",
        );
      } else if (reply.state === "committed" || reply.state === "reverted") {
        if (action !== "change" || !command) throw new Error("Wrong receipt purpose.");
        const revertCommand = command.kind === "revert" ? command : null;
        const source = revertCommand
          ? priorHistory?.entries.find((row) => row.version === revertCommand.sourceVersion)
          : undefined;
        const fields =
          command.kind === "save"
            ? command.record
            : revertCommand && source
              ? { ...source.record, reviewReference: revertCommand.reviewReference }
              : before?.record;
        const state =
          command.kind === "save" || command.kind === "revert"
            ? "draft"
            : command.kind === "approve"
              ? "approved"
              : command.kind === "publish"
                ? "published"
                : "withdrawn";
        const publication =
          command.kind === "publish"
            ? { version: command.version + 1, destination: fields?.destination }
            : command.kind === "withdraw"
              ? null
              : (before?.publication ?? null);
        if (
          reply.record.id !== command.id ||
          (before && reply.record.publicId !== before.publicId) ||
          reply.record.portal !== portal ||
          reply.record.version !== command.version + 1 ||
          reply.record.state !== state ||
          JSON.stringify(reply.record.record) !== JSON.stringify(fields) ||
          JSON.stringify(reply.record.publication) !== JSON.stringify(publication) ||
          reply.record.published !==
            (command.kind === "publish"
              ? true
              : command.kind === "withdraw"
                ? false
                : (before?.published ?? false)) ||
          (revertCommand
            ? !source ||
              reply.state !== "reverted" ||
              reply.sourceVersion !== revertCommand.sourceVersion
            : reply.state !== "committed")
        )
          throw new Error("Wrong exact content receipt.");
        setMessage(
          `Media version ${reply.record.version} COMMIT acknowledged as ${reply.record.state}. ${command.kind === "publish" ? "Exact approved public snapshot published." : command.kind === "withdraw" ? "Public snapshot withdrawn; history retained." : "Public snapshot unchanged; approval/publication are separate."} Read separately for current content.`,
        );
      } else if (reply.state === "unknown") {
        if (action !== "change") throw new Error("Unexpected mutation evidence.");
        uncertain.current = true;
        setLocked(true);
        clearPresentation();
        setMessage(
          "Media outcome unknown. Do not repeat it; controlled administrator reconciliation is required.",
        );
      } else if (reply.state === "denied") {
        clearPresentation();
        setMessage(
          "Request denied. Current permissions, versions, destination and reviewed links are required. No change confirmed.",
        );
      } else throw new Error("Unexpected media reply.");
    } catch {
      if (current !== generation.current) return;
      clearPresentation();
      if (action === "change" && attempted) {
        uncertain.current = true;
        setLocked(true);
        setMessage("Media outcome unknown. Cancellation is not rollback; do not retry.");
      } else setMessage("Media request unavailable or interrupted; coverage is unconfirmed.");
    } finally {
      clearTimeout(timer);
      clearCode();
      if (current === generation.current) {
        pending.current = null;
        reservation.current = false;
        mutation.current = false;
        setBusy(false);
      }
    }
  }
  function transition(kind: "approve" | "publish" | "withdraw") {
    if (!selected || reservation.current || uncertain.current) return;
    if (
      !window.confirm(
        `${kind} exact stored media version ${selected.version} at ${selected.record.destination}? Unsaved fields are not used; withdrawal preserves history.`,
      )
    ) {
      clearCode();
      return;
    }
    void perform("change", { kind, portal, id: selected.id, version: selected.version });
  }
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (reservation.current || uncertain.current) return;
    try {
      const values = new FormData(event.currentTarget),
        inputUrl = String(values.get("url") ?? "");
      const url =
        portal === "images" ? publicMediaUrl(inputUrl).href : videoMediaLink(portal, inputUrl).url;
      const command = mediaCommand.parse({
        kind: "save",
        portal,
        id: selected?.id ?? crypto.randomUUID(),
        version: selected?.version ?? 0,
        record: {
          destination,
          title: values.get("title"),
          description: values.get("description"),
          alt: values.get("alt"),
          url,
          position: Number(values.get("position")),
          reviewReference: values.get("reviewReference"),
        },
      });
      void perform("change", command);
    } catch {
      clearCode();
      setMessage(
        "Correct bounded text, canonical public URL, order and genuine review reference. No provider was fetched.",
      );
    }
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
      if (reference.current) reference.current.value = "";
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
      const parsed = mediaCommand.parse({
        kind: "revert",
        portal,
        id: selected.id,
        version: selected.version,
        sourceVersion,
        reviewReference: reference.current?.value ?? "",
      });
      if (parsed.kind !== "revert") throw new Error("Exact revert required.");
      const source = history.entries.find((row) => row.version === sourceVersion);
      if (
        !source ||
        history.record.id !== selected.id ||
        history.record.version !== selected.version ||
        source.record.reviewReference === parsed.reviewReference ||
        selected.record.reviewReference === parsed.reviewReference
      )
        throw new Error("New review required.");
      if (
        !window.confirm(
          `Copy only media content from exact version ${sourceVersion} into a new draft after version ${selected.version}? Genuine renewed rights/child-image review is required where applicable. Public snapshot is unchanged; approval is not restored. Withdraw first if destination differs.`,
        )
      ) {
        clearCode();
        return;
      }
      void perform("change", parsed);
    } catch {
      clearCode();
      setMessage(
        "Select an exact earlier version and genuinely new rights/consent review reference; no prior permission is restored.",
      );
    }
  }
  if (!enabled)
    return (
      <p role="status">
        This portal is unavailable. SQL, publication, MFA, credential isolation and durable budget
        reviews are required. No records or provider content loaded.
      </p>
    );
  const disabled = busy || locked;
  return (
    <section aria-label={`${portal} record editor`}>
      <p role="status" aria-live="polite">
        {message}
      </p>
      <label>
        Current public destination{" "}
        <select
          value={destination}
          disabled={busy}
          onChange={(event) => {
            clearPresentation();
            setDestination(mediaDestination.parse(event.target.value));
          }}
        >
          {mediaDestination.options.map((value) => (
            <option key={value}>{value}</option>
          ))}
        </select>
      </label>
      <div className="staff-actions">
        <button type="button" disabled={busy} onClick={() => void perform("list")}>
          Load this portal’s records
        </button>
        <button
          type="button"
          disabled={disabled || (!editing && !selected)}
          onClick={() => void perform("factors")}
        >
          Load my verified factors (clears drafts)
        </button>
        <button type="button" disabled={disabled} onClick={() => edit(null)}>
          New record
        </button>
      </div>
      <div ref={region} hidden={records.length === 0 && !editing && !history}>
        <ul>
          {records.map((record) => (
            <li key={record.id}>
              <button type="button" disabled={disabled} onClick={() => edit(record)}>
                {record.record.title} · {record.state} · version {record.version} ·{" "}
                {record.published ? "public snapshot exists" : "not published"}
              </button>
              <p>
                {record.publication
                  ? `Published snapshot at ${record.publication.destination}: ${record.publicId}@${record.publication.version}`
                  : "No published snapshot to reference."}{" "}
                A current draft/version is not the published snapshot; no private ID belongs in
                public content.
              </p>
              <button
                type="button"
                disabled={busy || !historyEnabled}
                onClick={() =>
                  void perform("history", undefined, {
                    kind: "history",
                    portal,
                    destination,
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
          <section aria-labelledby="media-history-title">
            <h2 id="media-history-title">Retained media content history</h2>
            <p>
              Current version {history.record.version}; at most ten versions per page, not complete
              history. Historical review/state is not current permission. URLs below are plain text,
              never embedded, fetched or made into external links.
            </p>
            {history.entries.length === 0 && <p>No earlier versions in this requested page.</p>}
            <ol>
              {history.entries.map((entry) => (
                <li key={entry.version}>
                  <h3>
                    Version {entry.version} · historical {entry.state}
                  </h3>
                  <time dateTime={entry.recordedAt}>{entry.recordedAt}</time>
                  <p>
                    {entry.record.destination} · order {entry.record.position} ·{" "}
                    {entry.record.title}
                  </p>
                  <p>{entry.record.description}</p>
                  <p>Alternative text: {entry.record.alt}</p>
                  <p>{entry.record.url}</p>
                  <p>Private review reference: {entry.record.reviewReference}</p>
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
                disabled={busy || !historyEnabled}
                onClick={() =>
                  void perform("history", undefined, {
                    kind: "history",
                    portal,
                    destination,
                    id: history.record.id,
                    beforeVersion: history.nextVersion,
                  })
                }
              >
                Read next older page
              </button>
            )}
            <fieldset disabled={disabled || sourceVersion === null}>
              <legend>Content-only revert from version {sourceVersion ?? "not selected"}</legend>
              <p>
                Load factors first: draft/reference inputs clear, selected expiring source remains.
                A new real rights/consent review is required, including renewed child-image
                permission when applicable; historical review is not permission.
              </p>
              <label>
                New genuine rights/consent review reference{" "}
                <input ref={reference} maxLength={200} autoComplete="off" />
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
            Own verified factor{" "}
            <select ref={factor} defaultValue="">
              <option value="">Select loaded own factor</option>
              {factors.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.id}
                </option>
              ))}
            </select>
          </label>
          <label>
            Fresh authenticator code{" "}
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
          <form
            ref={form}
            key={`${editorKey}:${selected?.id ?? "new"}:${selected?.version ?? 0}:${destination}`}
            onSubmit={save}
          >
            <fieldset disabled={disabled}>
              <legend>{selected ? "Edit selected stored version" : "New draft"}</legend>
              <label>
                Title{" "}
                <input
                  name="title"
                  maxLength={160}
                  required
                  defaultValue={selected?.record.title ?? ""}
                />
              </label>
              <label>
                Public description{" "}
                <textarea
                  name="description"
                  maxLength={1000}
                  defaultValue={selected?.record.description ?? ""}
                />
              </label>
              <label>
                {portal === "images" ? "Direct raster image URL" : `Full ${portal} video URL`}{" "}
                <input
                  name="url"
                  type="url"
                  maxLength={2048}
                  required
                  defaultValue={selected?.record.url ?? ""}
                />
              </label>
              <label>
                Image alternative text{" "}
                <input
                  name="alt"
                  maxLength={300}
                  required={portal === "images"}
                  defaultValue={selected?.record.alt ?? ""}
                />
              </label>
              <label>
                Order (0–999){" "}
                <input
                  name="position"
                  type="number"
                  min={0}
                  max={999}
                  required
                  defaultValue={selected?.record.position ?? 0}
                />
              </label>
              <label>
                Private genuine rights/consent review reference{" "}
                <input
                  name="reviewReference"
                  maxLength={200}
                  required
                  defaultValue={selected?.record.reviewReference ?? ""}
                  autoComplete="off"
                />
              </label>
              <button type="submit">Save draft only</button>
            </fieldset>
          </form>
        )}
        {selected && (
          <div className="staff-actions">
            <button
              type="button"
              disabled={disabled || selected.state !== "draft"}
              onClick={() => transition("approve")}
            >
              Approve exact stored version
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
      <p>
        Plain text only. No passwords, keys, iframe code or private evidence. Reviewed direct image
        links only, no Storage upload. Meta providers retain external-only playback. No cross-site
        private preview or durable cache refresh is claimed.
      </p>
    </section>
  );
}
