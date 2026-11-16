"use client";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { z } from "zod";
import {
  contentCommand,
  contentReadCommand,
  contentReply,
  type ContentCommand,
  type ContentReadCommand,
  type ContentRecord,
  contentHistoryEntry,
} from "@/lib/content-contract";
import type { ContentPortal } from "@/lib/content-public-contract";
import { staffBoundedJson } from "@/lib/staff-browser-http";
import { ContentPreview } from "./content-preview";
import { LiveDashboardFields, readLiveDashboardForm } from "./live-dashboard-fields";
import { IotProjectControl } from "./iot-project-control";

const preparation = z.strictObject({
  state: z.literal("prepared"),
  csrf: z.string().regex(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/),
});
const factorReply = z.strictObject({
  state: z.literal("factors"),
  factors: z.array(z.strictObject({ id: z.string().uuid() })).max(10),
});
type HistoryEntry = z.infer<typeof contentHistoryEntry>;

/** Explicit finite portal editor; native section permissions remain authoritative.
 * @param portal Fixed page-selected category, not an arbitrary table or publication destination.
 * @param enabled Configuration-only availability; no mount-time data/provider request.
 * @param iotEnabled Availability of the separate private connection runtime for saved project dashboards.
 * @remarks Private drafts/history/code clear on dispatch/hiding/expiry. Unknown writes remain locked across reads.
 * Service/course/portfolio drafts may include one reviewed external simulation. Each portfolio project may instead
 * include a public bucket/widget layout; all edits retain existing staff authority, version, review and publication checks.
 */
export function ContentPortalControl({
  portal,
  enabled,
  iotEnabled = false,
}: {
  portal: ContentPortal;
  enabled: boolean;
  iotEnabled?: boolean;
}) {
  const [records, setRecords] = useState<ContentRecord[]>([]),
    [record, setRecord] = useState<ContentRecord | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null),
    [nextId, setNextId] = useState<string | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]),
    [nextVersion, setNextVersion] = useState<number | null>(null);
  const [source, setSource] = useState<HistoryEntry | null>(null),
    [preview, setPreview] = useState(false);
  const [factors, setFactors] = useState<{ id: string }[]>([]),
    [busy, setBusy] = useState(false),
    [locked, setLocked] = useState(false);
  const [editorKey, setEditorKey] = useState(0),
    [message, setMessage] = useState("No private catalogue requested.");
  const [presented, setPresented] = useState(false);
  const form = useRef<HTMLFormElement>(null),
    factor = useRef<HTMLSelectElement>(null),
    code = useRef<HTMLInputElement>(null),
    revertReference = useRef<HTMLInputElement>(null);
  const region = useRef<HTMLDivElement>(null),
    pending = useRef<AbortController | null>(null),
    reservation = useRef(false);
  const generation = useRef(0),
    uncertain = useRef(false),
    mutation = useRef(false),
    expiresAt = useRef(0);
  const expiry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearDraftInputs = useCallback(() => {
    for (const element of Array.from(form.current?.elements ?? [])) {
      if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
        element.value = "";
        element.defaultValue = "";
      } else if (element instanceof HTMLSelectElement) {
        for (const option of element.options) option.defaultSelected = false;
        element.value = "";
      }
    }
    if (code.current) code.current.value = "";
    if (factor.current) factor.current.value = "";
    if (revertReference.current) revertReference.current.value = "";
  }, []);
  const clearDraft = useCallback(() => {
    clearDraftInputs();
    setPreview(false);
  }, [clearDraftInputs]);
  const clearPresentation = useCallback(() => {
    if (region.current) region.current.hidden = true;
    setPresented(false);
    clearDraft();
    setRecords([]);
    setRecord(null);
    setSelectedId(null);
    setNextId(null);
    setHistory([]);
    setNextVersion(null);
    setSource(null);
    setFactors([]);
    expiresAt.current = 0;
    if (expiry.current) clearTimeout(expiry.current);
    expiry.current = null;
  }, [clearDraft]);
  const clear = useCallback(() => {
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
        ? "Earlier content change remains unknown. Do not repeat it."
        : "Private presentation cleared. Read explicitly again.",
    );
  }, [clearPresentation]);
  useEffect(() => {
    const presentation = region.current,
      requestGeneration = generation,
      request = pending,
      changing = mutation;
    const presentationDeadline = expiresAt,
      presentationTimer = expiry;
    let active = true;
    const initialGeneration = requestGeneration.current;
    // Hide and erase retained DOM immediately; React state clearing follows outside effect setup.
    if (presentation) presentation.hidden = true;
    clearDraftInputs();
    queueMicrotask(() => {
      if (active && requestGeneration.current === initialGeneration) clear();
    });
    const visibility = () => {
      if (document.visibilityState !== "visible") clear();
    };
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) clear();
    };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", clear);
    window.addEventListener("pageshow", restore);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", clear);
      window.removeEventListener("pageshow", restore);
      active = false;
      if (request.current && changing.current) {
        uncertain.current = true;
        setLocked(true);
      }
      requestGeneration.current++;
      request.current?.abort();
      request.current = null;
      reservation.current = false;
      changing.current = false;
      if (presentation) presentation.hidden = true;
      if (presentationTimer.current) clearTimeout(presentationTimer.current);
      presentationTimer.current = null;
      presentationDeadline.current = 0;
      clearDraftInputs();
    };
  }, [clear, clearDraftInputs, enabled, portal]);
  function armPresentation() {
    expiresAt.current = Date.now() + 300000;
    if (region.current) region.current.hidden = false;
    setPresented(true);
    if (expiry.current) clearTimeout(expiry.current);
    expiry.current = setTimeout(clear, 300000);
  }
  async function perform(
    action: "read" | "factors" | "change",
    read?: ContentReadCommand,
    command?: ContentCommand,
  ) {
    if (
      !enabled ||
      reservation.current ||
      document.visibilityState !== "visible" ||
      (action !== "read" && uncertain.current)
    )
      return;
    if (action !== "read" && (!selectedId || expiresAt.current <= Date.now())) {
      clear();
      return;
    }
    const before = record,
      selected = selectedId,
      retainedSource = source,
      lifetime = expiresAt.current;
    const submittedCode = code.current?.value ?? "",
      submittedFactor = factor.current?.value ?? "";
    if (code.current) code.current.value = "";
    if (
      command &&
      (command.id !== selected ||
        command.portal !== portal ||
        command.version !== (before?.version ?? 0) ||
        !/^\d{6}$/.test(submittedCode) ||
        !factors.some((row) => row.id === submittedFactor))
    ) {
      setMessage("Use the exact stored version and previously loaded own factor with fresh TOTP.");
      return;
    }
    reservation.current = true;
    setBusy(true);
    mutation.current = false;
    if (action === "factors") {
      clearDraft();
      setFactors([]);
    } else clearPresentation();
    const current = ++generation.current,
      controller = new AbortController();
    pending.current = controller;
    const timer = setTimeout(() => controller.abort(), 45000);
    let attempted = false;
    setMessage("Request pending; no content change or publication is confirmed.");
    try {
      const prepared = await staffBoundedJson(
        "/api/content",
        { method: "GET", headers: { Accept: "application/json" } },
        controller.signal,
      );
      if (prepared.status !== 200) throw new Error("Preparation denied.");
      const ready = preparation.parse(prepared.body);
      if (
        controller.signal.aborted ||
        current !== generation.current ||
        document.visibilityState !== "visible" ||
        (action !== "read" && lifetime <= Date.now())
      )
        throw new Error("Interrupted or expired before dispatch.");
      const data = new URLSearchParams({ action, csrf: ready.csrf });
      if (command) {
        data.set("command", JSON.stringify(contentCommand.parse(command)));
        data.set("code", submittedCode);
        data.set("factor_id", submittedFactor);
      } else
        data.set(
          "read",
          JSON.stringify(
            contentReadCommand.parse(read ?? { kind: "record", portal, id: selected }),
          ),
        );
      mutation.current = action === "change";
      attempted = true;
      const response = await staffBoundedJson(
        "/api/content",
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
          expiresAt.current <= Date.now() ||
          new Set(loaded.map((row) => row.id)).size !== loaded.length
        )
          throw new Error("Factors expired.");
        setFactors(loaded);
        setMessage(
          "Own factors loaded; unsaved inputs cleared. Stored version/source remains within its original expiry.",
        );
        return;
      }
      const reply = contentReply.parse(response.body);
      if (
        (reply.state === "unknown" && response.status !== 503) ||
        (reply.state === "denied" &&
          ![400, 401, 403, 409, 413, 415, 429, 503].includes(response.status)) ||
        (!["denied", "unknown"].includes(reply.state) && response.status !== 200)
      )
        throw new Error("Evidence status mismatch.");
      if (reply.state === "committed") {
        const expectedFields =
          command?.kind === "save"
            ? command.fields
            : command?.kind === "revert" && retainedSource
              ? { content: retainedSource.fields.content, reviewReference: command.reviewReference }
              : before?.fields;
        const state =
          command?.kind === "save" || command?.kind === "revert"
            ? "draft"
            : command?.kind === "approve"
              ? "approved"
              : command?.kind === "publish"
                ? "published"
                : "withdrawn";
        if (
          action !== "change" ||
          !command ||
          reply.operation !== command.kind ||
          reply.record.id !== command.id ||
          reply.record.version !== command.version + 1 ||
          reply.record.state !== state ||
          JSON.stringify(reply.record.fields) !== JSON.stringify(expectedFields) ||
          reply.record.published !==
            (command.kind === "publish"
              ? true
              : command.kind === "withdraw"
                ? false
                : (before?.published ?? false))
        )
          throw new Error("Exact receipt mismatch.");
        setMessage(
          `${command.kind} COMMIT acknowledged at version ${reply.record.version}. Private content cleared; read explicitly for current state. Cache invalidation is not proof visitors refreshed.`,
        );
      } else if (reply.state === "unknown") {
        if (action !== "change") throw new Error("Unexpected unknown mutation.");
        uncertain.current = true;
        setLocked(true);
        clearPresentation();
        setMessage(
          "Content change outcome unknown. Do not repeat it; cancellation is not rollback.",
        );
      } else if (reply.state === "denied") {
        clearPresentation();
        setMessage("Request denied; no change confirmed.");
      } else {
        if (
          action !== "read" ||
          !read ||
          reply.state !== (read.kind === "list" ? "listed" : read.kind)
        )
          throw new Error("Wrong read purpose.");
        if (reply.state === "listed") {
          if (
            read.kind !== "list" ||
            reply.portal !== portal ||
            reply.records.some((row) => read.afterId !== null && row.id <= read.afterId)
          )
            throw new Error("Wrong directory.");
          setRecords(reply.records);
          setNextId(reply.next);
        } else if (reply.state === "record") {
          if (
            read.kind !== "record" ||
            (reply.record &&
              (reply.record.id !== read.id || reply.record.fields.content.portal !== portal))
          )
            throw new Error("Wrong record.");
          setRecord(reply.record);
          setSelectedId(read.id);
          setEditorKey((value) => value + 1);
        } else if (reply.state === "history") {
          if (
            read.kind !== "history" ||
            reply.record.id !== read.id ||
            reply.record.fields.content.portal !== portal ||
            reply.entries.some(
              (row) => read.beforeVersion !== null && row.version >= read.beforeVersion,
            )
          )
            throw new Error("Wrong history.");
          setRecord(reply.record);
          setSelectedId(read.id);
          setHistory(reply.entries);
          setNextVersion(reply.nextVersion);
          setEditorKey((value) => value + 1);
        } else throw new Error("Internal source is not a browser action.");
        armPresentation();
        setMessage(
          uncertain.current
            ? "Current read does not resolve the earlier unknown change. Mutations remain locked."
            : "Private stored content loaded for five minutes. Publication and actual availability are separate.",
        );
      }
    } catch {
      if (current !== generation.current) return;
      clearPresentation();
      if (action === "change" && attempted) {
        uncertain.current = true;
        setLocked(true);
        setMessage("Attempted content change outcome unknown. Do not repeat it.");
      } else setMessage("Request unavailable or interrupted; no catalogue coverage confirmed.");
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
    if (!selectedId || reservation.current || uncertain.current || expiresAt.current <= Date.now())
      return;
    try {
      const data = new FormData(event.currentTarget),
        get = (key: string) => String(data.get(key) ?? "");
      const list = (key: string) =>
        get(key)
          .split(/\r?\n/)
          .map((value) => value.trim())
          .filter(Boolean);
      const number = (key: string) => (/^\d+$/.test(get(key)) ? Number(get(key)) : NaN);
      const simulation =
        get("simulationUrl") || get("simulationLimitations")
          ? {
              simulation: {
                projectUrl: get("simulationUrl"),
                limitations: get("simulationLimitations"),
              },
            }
          : {};
      const details =
        portal === "copy"
          ? { key: get("key") }
          : portal === "links"
            ? { purpose: get("purpose"), url: get("url") }
            : portal === "services"
              ? {
                  audience: get("audience"),
                  whoFor: get("whoFor"),
                  outcomes: list("outcomes"),
                  action: get("action"),
                  ...simulation,
                }
              : portal === "courses"
                ? {
                    ageMin: number("ageMin"),
                    ageMax: number("ageMax"),
                    skill: get("skill"),
                    mode: get("mode"),
                    kitPolicy: get("kitPolicy"),
                    outcomes: list("outcomes"),
                    ...simulation,
                  }
                : portal === "portfolio"
                  ? {
                      tags: list("tags"),
                      limitations: get("limitations"),
                      ...simulation,
                      dashboard: readLiveDashboardForm(data),
                      mediaReferences: list("mediaReferences").map((value) => {
                        const match = /^([a-f0-9-]{36})@([1-9][0-9]{0,9})$/.exec(value);
                        if (!match) throw new Error("Use exact public ID@published-version.");
                        return { publicId: match[1], version: Number(match[2]) };
                      }),
                    }
                  : { attribution: get("attribution"), audience: get("audience") };
      const command = contentCommand.parse({
        kind: "save",
        portal,
        id: selectedId,
        version: record?.version ?? 0,
        fields: {
          content: {
            portal,
            slug: get("slug"),
            title: get("title"),
            summary: get("summary"),
            body: get("body"),
            position: number("position"),
            details,
          },
          reviewReference: get("reviewReference"),
        },
      });
      if (
        command.kind !== "save" ||
        command.fields.reviewReference === record?.fields.reviewReference
      )
        throw new Error("New review required.");
      if (
        !window.confirm(
          "Save these exact reviewed fields as a new private draft? Previous publication remains unchanged; do not enter fabricated claims or secrets.",
        )
      )
        return;
      void perform("change", undefined, command);
    } catch {
      if (code.current) code.current.value = "";
      setMessage(
        "Use bounded fields and a new review reference. Simulations need both URL and limitations. A dashboard needs its own project slug, no simulation, unique keys, existing buckets, valid units and increasing gauge bounds. Leave unused rows blank.",
      );
    }
  }
  function transition(kind: "approve" | "publish" | "withdraw" | "revert") {
    if (!record || reservation.current || uncertain.current || expiresAt.current <= Date.now())
      return;
    try {
      const command = contentCommand.parse(
        kind === "revert"
          ? {
              kind,
              portal,
              id: record.id,
              version: record.version,
              sourceVersion: source?.version,
              reviewReference: revertReference.current?.value,
            }
          : { kind, portal, id: record.id, version: record.version },
      );
      if (
        !window.confirm(
          `${kind} exact stored version ${record.version}? Unsaved form fields are not used. Revert never restores approval, rights or publication.`,
        )
      ) {
        if (code.current) code.current.value = "";
        return;
      }
      void perform("change", undefined, command);
    } catch {
      if (code.current) code.current.value = "";
      setMessage(
        "Select an earlier retained content source and enter a new genuine review reference.",
      );
    }
  }
  const disabled = !enabled || busy || locked,
    fields = record?.fields.content;
  const simulation =
    fields &&
    (fields.portal === "services" || fields.portal === "courses" || fields.portal === "portfolio")
      ? fields.details.simulation
      : undefined;
  const detail = (name: string) =>
    fields && name in fields.details
      ? String((fields.details as unknown as Record<string, unknown>)[name] ?? "")
      : "";
  const textField = (name: string, label: string, max: number) => (
    <label>
      {label}
      <input name={name} maxLength={max} defaultValue={detail(name)} required />
    </label>
  );
  const choices = (name: string, label: string, values: readonly string[]) => (
    <label>
      {label}
      <select name={name} defaultValue={detail(name)} required>
        <option value="">Choose explicitly</option>
        {values.map((value) => (
          <option key={value} value={value}>
            {value}
          </option>
        ))}
      </select>
    </label>
  );
  const listField = (name: string, label: string) => (
    <label>
      {label}
      <textarea
        name={name}
        maxLength={3000}
        defaultValue={
          fields && name in fields.details
            ? ((fields.details as unknown as Record<string, string[]>)[name] ?? []).join("\n")
            : ""
        }
      />
    </label>
  );
  return (
    <section aria-labelledby="content-editor">
      <h2 id="content-editor">Reviewed {portal} portal</h2>
      <p>
        No automatic read, publication, provider fetch or retry. A private review reference points
        to real approval; typing one does not create rights or consent.
      </p>
      {!enabled && (
        <p role="note">
          Reviewed isolated runtime is unavailable; do not enter private evidence or TOTP.
        </p>
      )}
      <p role="status" aria-live="polite">
        {message}
      </p>
      <div className="staff-actions">
        <button
          type="button"
          disabled={!enabled || busy}
          onClick={() => void perform("read", { kind: "list", portal, afterId: null })}
        >
          Read first catalogue page
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => void perform("read", { kind: "record", portal, id: crypto.randomUUID() })}
        >
          Prepare new empty draft
        </button>
      </div>
      <div ref={region} hidden={!presented}>
        {records.map((row) => (
          <article key={row.id}>
            <h3>{row.fields.content.title}</h3>
            <p>
              Stored version {row.version} · {row.state}
            </p>
            <button
              type="button"
              disabled={busy}
              onClick={() => void perform("read", { kind: "record", portal, id: row.id })}
            >
              Read this exact record
            </button>
          </article>
        ))}
        {nextId && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void perform("read", { kind: "list", portal, afterId: nextId })}
          >
            Read next catalogue page
          </button>
        )}
        {selectedId && (
          <>
            <p>
              {record
                ? `Stored version ${record.version} · ${record.state}. ${record.published ? "Independent public snapshot exists." : "No public snapshot."}`
                : "No stored record. New draft fields are empty."}
            </p>
            <button type="button" disabled={disabled} onClick={() => void perform("factors")}>
              Load my factors (clears unsaved inputs)
            </button>
            <fieldset disabled={disabled}>
              <legend>Fresh own TOTP for one exact change</legend>
              <label>
                Own factor
                <select ref={factor} defaultValue="">
                  <option value="">Choose own factor</option>
                  {factors.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.id}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Authenticator code
                <input
                  ref={code}
                  type="password"
                  inputMode="numeric"
                  maxLength={6}
                  pattern="[0-9]{6}"
                  autoComplete="off"
                />
              </label>
            </fieldset>
            <form ref={form} key={editorKey} onSubmit={save} autoComplete="off">
              <fieldset disabled={disabled}>
                <legend>Reviewed public fields</legend>
                <label>
                  Canonical slug
                  <input name="slug" required maxLength={80} defaultValue={fields?.slug ?? ""} />
                </label>
                <label>
                  Title
                  <input name="title" required maxLength={160} defaultValue={fields?.title ?? ""} />
                </label>
                <label>
                  Summary
                  <input
                    name="summary"
                    required
                    maxLength={400}
                    defaultValue={fields?.summary ?? ""}
                  />
                </label>
                <label>
                  Plain body
                  <textarea
                    name="body"
                    required
                    maxLength={4000}
                    defaultValue={fields?.body ?? ""}
                  />
                </label>
                <label>
                  Display order (0–999)
                  <input
                    name="position"
                    type="number"
                    min={0}
                    max={999}
                    required
                    defaultValue={fields?.position ?? ""}
                  />
                </label>
                {portal === "copy" && (
                  <>
                    {choices("key", "Fixed page section", [
                      "home.hero",
                      "studio.intro",
                      "academy.intro",
                    ])}
                    <p>
                      Slug must match the key with its dot replaced by a hyphen. Published title
                      replaces the actual page heading; summary and body replace its introduction.
                      It is not an extra block beneath hard-coded public copy.
                    </p>
                  </>
                )}
                {portal === "links" && (
                  <>
                    {choices("purpose", "Fixed link purpose", [
                      "academy-book",
                      "workshop-book",
                      "linkedin",
                      "youtube",
                    ])}
                    {textField("url", "Reviewed canonical external URL", 300)}
                    <p>
                      Slug must equal purpose. Only Cal.com event, LinkedIn company or YouTube
                      channel URLs accepted. No queries/fragments.
                    </p>
                  </>
                )}
                {portal === "services" && (
                  <>
                    {choices("audience", "Audience", ["studio", "academy"])}
                    {textField("whoFor", "Who it is for", 400)}
                    {listField("outcomes", "Reviewed outcomes (one per line)")}
                    {choices("action", "Implemented next request", [
                      "question",
                      "project",
                      "academy",
                      "workshop",
                    ])}
                  </>
                )}
                {portal === "courses" && (
                  <>
                    <label>
                      Minimum age guidance
                      <input
                        name="ageMin"
                        type="number"
                        min={0}
                        max={120}
                        required
                        defaultValue={detail("ageMin")}
                      />
                    </label>
                    <label>
                      Maximum age guidance
                      <input
                        name="ageMax"
                        type="number"
                        min={0}
                        max={120}
                        required
                        defaultValue={detail("ageMax")}
                      />
                    </label>
                    {choices("skill", "Skill guidance", ["beginner", "intermediate", "advanced"])}
                    {choices("mode", "Mode", ["online", "in_person", "hybrid"])}
                    {choices("kitPolicy", "Kit policy (kits excluded)", [
                      "bring_own",
                      "separately_paid_sourcing",
                    ])}
                    {listField("outcomes", "Reviewed outcomes (one per line)")}
                  </>
                )}
                {portal === "portfolio" && (
                  <>
                    {listField("tags", "Reviewed technology tags (one per line)")}
                    {textField("limitations", "Evidence limitations", 800)}
                    <label>
                      Reviewed media snapshots (one public ID@published-version per line, at most
                      eight)
                      <textarea
                        name="mediaReferences"
                        maxLength={400}
                        defaultValue={
                          fields?.portal === "portfolio"
                            ? (fields.details.mediaReferences ?? [])
                                .map((value) => `${value.publicId}@${value.version}`)
                                .join("\n")
                            : ""
                        }
                      />
                    </label>
                    <p>
                      Copy the independent public ID and actual published version from the media
                      portal&apos;s portfolio.media snapshot, not its private ID or current draft
                      version. Blank means no associated media. Native approval/publication checks
                      exact current snapshots; a new publication or withdrawal never silently
                      substitutes media. Review the correspondence to each actual claim.
                    </p>
                  </>
                )}
                {portal === "portfolio" && (
                  <LiveDashboardFields
                    dashboard={
                      fields?.portal === "portfolio" ? fields.details.dashboard : undefined
                    }
                  />
                )}
                {portal === "testimonials" && (
                  <>
                    {textField("attribution", "Genuinely approved public attribution", 160)}
                    {choices("audience", "Audience", ["general", "studio", "academy"])}
                  </>
                )}
                {(portal === "services" || portal === "courses" || portal === "portfolio") && (
                  <fieldset>
                    <legend>Optional reviewed simulation</legend>
                    <label>
                      Public Wokwi project URL
                      <input
                        name="simulationUrl"
                        type="url"
                        maxLength={60}
                        defaultValue={simulation?.projectUrl ?? ""}
                        aria-describedby="simulation-guidance"
                      />
                    </label>
                    <label>
                      What this simulation demonstrates and cannot prove
                      <input
                        name="simulationLimitations"
                        maxLength={800}
                        defaultValue={simulation?.limitations ?? ""}
                        aria-describedby="simulation-guidance"
                      />
                    </label>
                    <p id="simulation-guidance">
                      Use https://wokwi.com/projects/ followed by a numeric project ID (at most 24
                      digits), without query or fragment. Supply both fields or leave both blank.
                      Clearing both creates a draft without the link; the existing public link
                      remains until you publish that draft or withdraw the record.
                    </p>
                    <p>
                      The public label is “Simulation, not real hardware”. The private review must
                      cover the actual project, rights, licensing, provider privacy, suitability and
                      absence of credentials or private designs. External project contents can
                      change without a content publication here; review again and withdraw when
                      necessary. This editor does not load Wokwi.
                    </p>
                  </fieldset>
                )}
                <label>
                  New genuine private review reference
                  <input name="reviewReference" required maxLength={200} />
                </label>
                <button type="submit">Confirm and save new draft</button>
              </fieldset>
            </form>
            {record && (
              <>
                <div className="staff-actions">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      if (expiresAt.current > Date.now()) setPreview((value) => !value);
                    }}
                  >
                    Preview stored public fields locally
                  </button>
                  <button
                    type="button"
                    disabled={disabled || record.state !== "draft"}
                    onClick={() => transition("approve")}
                  >
                    Approve stored draft
                  </button>
                  <button
                    type="button"
                    disabled={disabled || record.state !== "approved"}
                    onClick={() => transition("publish")}
                  >
                    Publish approved version
                  </button>
                  <button
                    type="button"
                    disabled={disabled || !record.published}
                    onClick={() => transition("withdraw")}
                  >
                    Withdraw public snapshot
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void perform("read", {
                        kind: "history",
                        portal,
                        id: record.id,
                        beforeVersion: null,
                      })
                    }
                  >
                    Read retained history
                  </button>
                </div>
                {preview && <ContentPreview content={record.fields.content} />}
                {record.fields.content.portal === "portfolio" &&
                  record.fields.content.details.dashboard && (
                    <IotProjectControl
                      key={`${record.id}:${record.version}`}
                      projectId={record.id}
                      enabled={iotEnabled}
                    />
                  )}
                {history.map((entry) => (
                  <article key={entry.version}>
                    <h3>
                      Retained version {entry.version} · {entry.state}
                    </h3>
                    <p>
                      {entry.recordedAt} · {entry.fields.content.title}
                    </p>
                    <button
                      type="button"
                      disabled={disabled || entry.version >= record.version}
                      onClick={() => {
                        if (expiresAt.current > Date.now()) {
                          clearDraft();
                          setSource(entry);
                        }
                      }}
                    >
                      Select content-only source
                    </button>
                  </article>
                ))}
                {nextVersion && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void perform("read", {
                        kind: "history",
                        portal,
                        id: record.id,
                        beforeVersion: nextVersion,
                      })
                    }
                  >
                    Read earlier history page
                  </button>
                )}
                {source && (
                  <section>
                    <h3>Selected source version {source.version}</h3>
                    <ContentPreview content={source.fields.content} />
                    <fieldset disabled={disabled}>
                      <label>
                        New genuine revert review reference
                        <input ref={revertReference} maxLength={200} autoComplete="off" />
                      </label>
                      <button type="button" onClick={() => transition("revert")}>
                        Confirm content-only revert to new draft
                      </button>
                    </fieldset>
                  </section>
                )}
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}
