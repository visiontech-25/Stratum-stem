"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { invalidateGeneration } from "@/lib/invalidate-generation";
import { z } from "zod";
import {
  legalBlock,
  legalCommand,
  legalRecord,
  legalReply,
  type LegalCommand,
} from "@/lib/legal-contract";
import { staffBoundedJson } from "@/lib/staff-browser-http";

type LegalRecord = z.infer<typeof legalRecord>;
type Block = z.infer<typeof legalBlock>;
type CurrentDocument = { id: string; kind: "terms" | "privacy"; version: string; title: string };
const preparation = z.strictObject({
  state: z.literal("prepared"),
  csrf: z.string().regex(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/),
});
const factorReply = z.strictObject({
  state: z.literal("factors"),
  factors: z.array(z.strictObject({ id: z.string().uuid() })).max(10),
});

/** Audience-specific legal editor with bounded structured plain text and exact predecessor selection.
 * @param audience Fixed page scope; endpoints, native credentials and MFA proofs remain audience-separated.
 * @param enabled Configuration-only availability; each POST independently requires native cofounder admission.
 * @remarks No mount read, autosave, automatic retry, HTML or acceptance submission.
 * Hidden/abandoned drafts are cleared; unknown attempted writes remain locked even after a catalogue read.
 */
export function LegalPortalControl({
  enabled,
  audience = "customer",
}: {
  enabled: boolean;
  audience?: "customer" | "staff";
}) {
  const endpoint = audience === "staff" ? "/api/staff-legal" : "/api/legal";
  const label = audience === "staff" ? "Staff" : "Customer";
  const [records, setRecords] = useState<LegalRecord[]>([]),
    [selected, setSelected] = useState<LegalRecord | null>(null);
  const [documents, setDocuments] = useState<CurrentDocument[]>([]),
    [blocks, setBlocks] = useState<Block[]>([]);
  const [kind, setKind] = useState<"terms" | "privacy">("terms"),
    [replacement, setReplacement] = useState("");
  const [editing, setEditing] = useState(false),
    [editorKey, setEditorKey] = useState(0);
  const [factors, setFactors] = useState<{ id: string }[]>([]),
    [busy, setBusy] = useState(false),
    [locked, setLocked] = useState(false);
  const [message, setMessage] = useState("No private legal documents requested.");
  const pending = useRef<AbortController | null>(null),
    reservation = useRef(false),
    generation = useRef(0);
  const uncertain = useRef(false),
    mutation = useRef(false),
    form = useRef<HTMLFormElement>(null);
  const factor = useRef<HTMLSelectElement>(null),
    code = useRef<HTMLInputElement>(null);
  const clearCode = () => {
    if (code.current) code.current.value = "";
  };
  useEffect(() => {
    const clear = () => {
      generation.current++;
      clearCode();
      if (pending.current && mutation.current) {
        uncertain.current = true;
        setLocked(true);
        setMessage("Interrupted legal change: outcome unknown. Do not repeat it.");
      }
      pending.current?.abort();
      pending.current = null;
      reservation.current = false;
      mutation.current = false;
      setBusy(false);
      setRecords([]);
      setSelected(null);
      setDocuments([]);
      setFactors([]);
      setBlocks([]);
      setReplacement("");
      setEditing(false);
      form.current?.reset();
    };
    const visibility = () => {
      if (document.visibilityState !== "visible") clear();
    };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", clear);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", clear);
      invalidateGeneration(generation);
      pending.current?.abort();
      clearCode();
    };
  }, []);

  function edit(record: LegalRecord | null) {
    if (reservation.current || uncertain.current) return;
    clearCode();
    setSelected(record);
    setKind(record?.fields.kind ?? "terms");
    setReplacement(record?.fields.replacesDocumentId ?? "");
    setBlocks(
      record
        ? record.fields.blocks.map((block) =>
            block.type === "list" ? { ...block, items: [...block.items] } : { ...block },
          )
        : [{ type: "paragraph", text: "" }],
    );
    setEditorKey((value) => value + 1);
    setEditing(true);
  }
  async function perform(action: "list" | "factors" | "change", command?: LegalCommand) {
    if (
      !enabled ||
      reservation.current ||
      document.visibilityState !== "visible" ||
      (action === "change" && uncertain.current)
    )
      return;
    const submittedCode = code.current?.value ?? "",
      submittedFactor = factor.current?.value ?? "";
    clearCode();
    if (
      command &&
      (!/^\d{6}$/.test(submittedCode) || !factors.some((item) => item.id === submittedFactor))
    ) {
      setMessage(
        "Load your own verified factors and enter a fresh six-digit TOTP for this exact legal change.",
      );
      return;
    }
    reservation.current = true;
    setBusy(true);
    mutation.current = false;
    const current = ++generation.current,
      controller = new AbortController();
    pending.current = controller;
    const timer = setTimeout(() => controller.abort(), 45000);
    let attempted = false;
    setMessage("Request pending. No document save or replacement is confirmed.");
    try {
      const prepare = await staffBoundedJson(
        endpoint,
        { method: "GET", headers: { Accept: "application/json" } },
        controller.signal,
      );
      if (prepare.status !== 200) throw new Error("Preparation denied.");
      const ready = preparation.parse(prepare.body);
      if (controller.signal.aborted || current !== generation.current)
        throw new Error("Interrupted.");
      const data = new URLSearchParams({ action, csrf: ready.csrf });
      if (command) {
        data.set("command", JSON.stringify(legalCommand.parse(command)));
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
        16_777_216,
      );
      if (current !== generation.current) return;
      if (action === "factors" && response.status === 200) {
        setFactors(factorReply.parse(response.body).factors);
        setMessage("Own verified factors loaded; every legal change requires a new TOTP.");
        return;
      }
      const reply = legalReply.parse(response.body);
      if (
        ((reply.state === "listed" || reply.state === "committed") && response.status !== 200) ||
        (reply.state === "unknown" && response.status !== 503)
      )
        throw new Error("Invalid evidence status.");
      if (reply.state === "listed") {
        if (
          action !== "list" ||
          new Set(reply.records.map((record) => record.id)).size !== reply.records.length ||
          new Set(reply.currentDocuments.map((document) => document.kind)).size !==
            reply.currentDocuments.length ||
          new Set(reply.currentDocuments.map((document) => document.id)).size !==
            reply.currentDocuments.length
        )
          throw new Error("Wrong legal catalogue.");
        setRecords(reply.records);
        setDocuments(reply.currentDocuments);
        setSelected(null);
        setBlocks([]);
        setEditing(false);
        form.current?.reset();
        setMessage(
          `Authorized ${audience} legal catalogue loaded. Choose a record or start a new draft; reading never accepts or publishes terms.`,
        );
      } else if (reply.state === "committed") {
        const expected =
          command?.kind === "save"
            ? "draft"
            : command?.kind === "approve"
              ? "approved"
              : "published";
        if (
          !command ||
          reply.record.id !== command.id ||
          reply.record.version !== command.version + 1 ||
          reply.record.state !== expected ||
          (command.kind === "publish" &&
            (!reply.record.currentDocument || !reply.record.documentId))
        )
          throw new Error("Wrong legal receipt.");
        setRecords((old) => [
          ...old.filter((record) => record.id !== reply.record.id),
          reply.record,
        ]);
        setSelected(reply.record);
        setKind(reply.record.fields.kind);
        setReplacement(reply.record.fields.replacesDocumentId ?? "");
        setBlocks(reply.record.fields.blocks);
        setEditorKey((value) => value + 1);
        setEditing(true);
        if (command.kind === "publish" && reply.record.documentId) {
          const documentId = reply.record.documentId;
          setDocuments((old) => [
            ...old.filter((document) => document.kind !== reply.record.fields.kind),
            {
              id: documentId,
              kind: reply.record.fields.kind,
              version: reply.record.fields.documentVersion,
              title: reply.record.fields.title,
            },
          ]);
        }
        setMessage(
          `Committed version ${reply.record.version}: ${reply.record.state}. ${
            command.kind === "publish"
              ? audience === "staff"
                ? "Staff document replaced/published. Current staff admission requires separate reacknowledgement; no handle was renewed."
                : "Customer document replaced/published; stale policy and plan references may now be unavailable."
              : "Current effective documents were not changed."
          } No acceptance or eligibility was created.`,
        );
      } else if (reply.state === "unknown") {
        uncertain.current = true;
        setLocked(true);
        setMessage(
          "Legal change outcome unknown. Do not retry; controlled administrator reconciliation is required.",
        );
      } else
        setMessage(
          "Request denied. Check cofounder admission, record version and the exact current predecessor. No change from this request is confirmed.",
        );
    } catch {
      if (current !== generation.current) return;
      if (action === "change" && attempted) {
        uncertain.current = true;
        setLocked(true);
        setMessage("Legal change outcome unknown. Cancellation is not rollback; do not repeat it.");
      } else
        setMessage("Legal request unavailable or interrupted; catalogue contents are unconfirmed.");
    } finally {
      clearTimeout(timer);
      clearCode();
      if (current === generation.current) {
        pending.current = null;
        mutation.current = false;
        reservation.current = false;
        setBusy(false);
      }
    }
  }
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (reservation.current || uncertain.current) return;
    const data = new FormData(event.currentTarget);
    const parsed = legalCommand.safeParse({
      kind: "save",
      id: selected?.id ?? crypto.randomUUID(),
      version: selected?.version ?? 0,
      fields: {
        kind,
        documentVersion: data.get("documentVersion"),
        title: data.get("title"),
        blocks,
        replacesDocumentId: replacement || null,
        reviewReference: data.get("reviewReference"),
      },
    });
    if (!parsed.success) {
      clearCode();
      setMessage(
        "Correct bounded document fields and blocks; combined encoded fields must not exceed 18,000 bytes.",
      );
      return;
    }
    void perform("change", parsed.data);
  }
  function transition(operation: "approve" | "publish") {
    if (!selected || reservation.current || uncertain.current) return;
    if (
      !window.confirm(
        operation === "publish"
          ? audience === "staff"
            ? "Publish this exact approved staff document and retire its exact predecessor? Existing staff acknowledgements become stale, including your own. Separate own-policy acceptance is required; no handle is renewed."
            : "Publish this exact approved customer document and retire its exact predecessor? Existing policies and plan displays tied to retired terms may become unavailable. This does not collect acceptance."
          : "Approve the stored draft and its exact predecessor/version? Unsaved form edits are not approved.",
      )
    ) {
      clearCode();
      return;
    }
    void perform("change", { kind: operation, id: selected.id, version: selected.version });
  }
  if (!enabled)
    return (
      <section className="settings-card" role="status">
        <h2>{label} document editor</h2>
        <p>
          Connect the {audience} legal database and complete publication checks to edit documents.
        </p>
        <a className="text-link" href="/setup">
          Check legal setup
        </a>
      </section>
    );
  const disabled = busy || locked;
  return (
    <section className="staff-form" aria-label={`${label} legal controls`}>
      <p role="status" aria-live="polite">
        {message}
      </p>
      <div className="staff-actions">
        <button type="button" disabled={busy} onClick={() => void perform("list")}>
          Load documents
        </button>
        <button type="button" disabled={busy} onClick={() => void perform("factors")}>
          Find my authenticator
        </button>
        <button type="button" disabled={disabled} onClick={() => edit(null)}>
          New {audience} document
        </button>
      </div>
      {documents.length > 0 && (
        <section aria-label={`Current ${audience} documents`}>
          <h2>Current document identifiers</h2>
          <ul>
            {documents.map((document) => (
              <li key={document.id}>
                {document.kind}: {document.title} · version {document.version} · {document.id}
              </li>
            ))}
          </ul>
          <p>
            Replacement must name the exact current same-kind identifier. A new version never
            rewrites this document.
          </p>
        </section>
      )}
      <ul aria-label="Private legal records">
        {records.map((record) => (
          <li key={record.id}>
            <button type="button" disabled={disabled} onClick={() => edit(record)}>
              {record.fields.kind}: {record.fields.title} · editor version {record.version} ·{" "}
              {record.state}
            </button>
          </li>
        ))}
      </ul>
      {editing && (
        <form ref={form} key={editorKey} onSubmit={save}>
          <fieldset disabled={disabled}>
            <legend>
              {selected ? `Edit record ${selected.id}` : `New ${audience} legal draft`}
            </legend>
            <label>
              Document kind
              <select
                value={kind}
                onChange={(event) => {
                  setKind(event.currentTarget.value as "terms" | "privacy");
                  setReplacement("");
                }}
              >
                <option value="terms">
                  {label} terms → {audience === "staff" ? "own staff policy" : "/terms"}
                </option>
                <option value="privacy">
                  {label} privacy → {audience === "staff" ? "own staff policy" : "/privacy"}
                </option>
              </select>
            </label>
            <label>
              New immutable document version
              <input
                name="documentVersion"
                required
                maxLength={80}
                pattern="[A-Za-z0-9._-]+"
                defaultValue={selected?.fields.documentVersion ?? ""}
              />
            </label>
            <label>
              Title
              <input
                name="title"
                required
                maxLength={200}
                defaultValue={selected?.fields.title ?? ""}
              />
            </label>
            <label>
              Exact predecessor
              <select
                value={replacement}
                onChange={(event) => setReplacement(event.currentTarget.value)}
              >
                <option value="">No current document (first publication only)</option>
                {replacement &&
                  !documents.some(
                    (document) => document.id === replacement && document.kind === kind,
                  ) && (
                    <option value={replacement}>
                      Stored predecessor {replacement} (no longer current)
                    </option>
                  )}
                {documents
                  .filter((document) => document.kind === kind)
                  .map((document) => (
                    <option key={document.id} value={document.id}>
                      {document.version} · {document.id}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Private organisation review reference
              <input
                name="reviewReference"
                required
                maxLength={200}
                defaultValue={selected?.fields.reviewReference ?? ""}
              />
            </label>
            <h2>Plain-text content blocks</h2>
            <p>
              Up to 100 headings, paragraphs or lists. No HTML interpretation. Lists have up to 20
              nonempty lines; the combined encoded field limit is 18,000 bytes.
            </p>
            {blocks.map((block, index) => (
              <fieldset key={index}>
                <legend>Block {index + 1}</legend>
                <label>
                  Type
                  <select
                    value={block.type}
                    onChange={(event) => {
                      const type = event.currentTarget.value as Block["type"];
                      setBlocks((old) =>
                        old.map((item, position) =>
                          position !== index
                            ? item
                            : type === "list"
                              ? { type, items: [""] }
                              : { type, text: "" },
                        ),
                      );
                    }}
                  >
                    <option value="paragraph">Paragraph</option>
                    <option value="heading">Heading</option>
                    <option value="list">List</option>
                  </select>
                </label>
                <label>
                  {block.type === "list" ? "List items, one per line" : "Text"}
                  <textarea
                    required
                    value={block.type === "list" ? block.items.join("\n") : block.text}
                    maxLength={block.type === "list" ? 20019 : 2000}
                    onChange={(event) => {
                      const value = event.currentTarget.value;
                      setBlocks((old) =>
                        old.map((item, position) =>
                          position !== index
                            ? item
                            : item.type === "list"
                              ? { ...item, items: value.split("\n") }
                              : { ...item, text: value },
                        ),
                      );
                    }}
                  />
                </label>
                <button
                  type="button"
                  onClick={() =>
                    setBlocks((old) => old.filter((_, position) => position !== index))
                  }
                >
                  Remove block {index + 1}
                </button>
              </fieldset>
            ))}
            <button
              type="button"
              disabled={blocks.length >= 100}
              onClick={() => setBlocks((old) => [...old, { type: "paragraph", text: "" }])}
            >
              Add paragraph block
            </button>
            <button type="submit">Save draft (effective document unchanged)</button>
          </fieldset>
        </form>
      )}
      <fieldset disabled={disabled}>
        <legend>Exact-change verification</legend>
        <label>
          My verified TOTP factor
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
          Fresh six-digit TOTP
          <input
            ref={code}
            type="password"
            inputMode="numeric"
            autoComplete="off"
            maxLength={6}
            pattern="[0-9]{6}"
          />
        </label>
        <button
          type="button"
          disabled={!selected || selected.state !== "draft"}
          onClick={() => transition("approve")}
        >
          Approve stored draft
        </button>
        <button
          type="button"
          disabled={!selected || selected.state !== "approved"}
          onClick={() => transition("publish")}
        >
          Publish exact approved document
        </button>
      </fieldset>
      <p>
        {audience === "staff"
          ? "Staff replacement never records acceptance or renews admission. Retired content/acceptance remains immutable; explicit own-policy reacknowledgement restores only the legal prerequisite, not expired/revoked membership or a handle."
          : "Publishing does not activate customer onboarding, collect consent, migrate policies or change staff admission. Retired content and acceptance remain immutable; published customer history uses a separately reviewed public read."}{" "}
        Private editor-history browsing remains separate.
      </p>
    </section>
  );
}
