"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { invalidateGeneration } from "@/lib/invalidate-generation";
import { z } from "zod";
import { legalBlock } from "@/lib/legal-contract";
import {
  policyCommand,
  policyNotice,
  policyRecord,
  policyReply,
  type PolicyCommand,
} from "@/lib/policy-contract";
import { staffBoundedJson } from "@/lib/staff-browser-http";

type PolicyRecord = z.infer<typeof policyRecord>;
type Block = z.infer<typeof legalBlock>;
type Listed = Extract<z.infer<typeof policyReply>, { state: "listed" }>;
const preparation = z.strictObject({
  state: z.literal("prepared"),
  csrf: z.string().regex(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/),
});
const factorReply = z.strictObject({
  state: z.literal("factors"),
  factors: z.array(z.strictObject({ id: z.string().uuid() })).max(10),
});

/** Separate cofounder policy editor; exact current legal references never substitute for identity eligibility.
 * @param enabled Configuration-only availability; fixed POST and SQL recheck admission and exact command.
 * @remarks No mount read, autosave, acceptance writes or retry. Secret TOTP is cleared before waits;
 * hide clears private drafts; an unknown attempted replacement locks mutation even after a list refresh.
 */
export function PolicyPortalControl({ enabled }: { enabled: boolean }) {
  const [records, setRecords] = useState<PolicyRecord[]>([]),
    [selected, setSelected] = useState<PolicyRecord | null>(null);
  const [documents, setDocuments] = useState<Listed["currentDocuments"]>([]),
    [currentPolicy, setCurrentPolicy] = useState<Listed["currentPolicy"]>(null);
  const [blocks, setBlocks] = useState<Block[]>([]),
    [termsId, setTermsId] = useState(""),
    [privacyId, setPrivacyId] = useState("");
  const [replacement, setReplacement] = useState(""),
    [editing, setEditing] = useState(false),
    [editorKey, setEditorKey] = useState(0);
  const [factors, setFactors] = useState<{ id: string }[]>([]),
    [busy, setBusy] = useState(false),
    [locked, setLocked] = useState(false);
  const [message, setMessage] = useState("No private customer policies requested.");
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
        setMessage("Interrupted policy change: outcome unknown. Do not repeat it.");
      }
      pending.current?.abort();
      pending.current = null;
      reservation.current = false;
      mutation.current = false;
      setBusy(false);
      setRecords([]);
      setSelected(null);
      setDocuments([]);
      setCurrentPolicy(null);
      setFactors([]);
      setBlocks([]);
      setTermsId("");
      setPrivacyId("");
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
  function edit(record: PolicyRecord | null) {
    if (reservation.current || uncertain.current) return;
    clearCode();
    setSelected(record);
    setTermsId(record?.fields.termsId ?? "");
    setPrivacyId(record?.fields.privacyId ?? "");
    setReplacement(record?.fields.replacesPolicyVersion ?? "");
    setBlocks(
      record
        ? record.fields.noticeBlocks.map((block) =>
            block.type === "list" ? { ...block, items: [...block.items] } : { ...block },
          )
        : [{ type: "paragraph", text: "" }],
    );
    setEditorKey((value) => value + 1);
    setEditing(true);
  }
  async function perform(action: "list" | "factors" | "change", command?: PolicyCommand) {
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
        "Load your own verified factors and enter a fresh six-digit TOTP for this exact policy change.",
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
    setMessage("Request pending. No policy replacement or eligibility is confirmed.");
    try {
      const prepare = await staffBoundedJson(
        "/api/policies",
        { method: "GET", headers: { Accept: "application/json" } },
        controller.signal,
      );
      if (prepare.status !== 200) throw new Error("Preparation denied.");
      const ready = preparation.parse(prepare.body);
      if (controller.signal.aborted || current !== generation.current)
        throw new Error("Interrupted.");
      const data = new URLSearchParams({ action, csrf: ready.csrf });
      if (command) {
        data.set("command", JSON.stringify(policyCommand.parse(command)));
        data.set("code", submittedCode);
        data.set("factor_id", submittedFactor);
      }
      mutation.current = action === "change";
      attempted = true;
      const response = await staffBoundedJson(
        "/api/policies",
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
        setMessage("Own verified factors loaded; every policy change needs a new TOTP.");
        return;
      }
      const reply = policyReply.parse(response.body);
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
          throw new Error("Wrong policy catalogue.");
        setRecords(reply.records);
        setDocuments(reply.currentDocuments);
        setCurrentPolicy(reply.currentPolicy);
        setSelected(null);
        setBlocks([]);
        setEditing(false);
        form.current?.reset();
        setMessage(
          "Authorized customer-policy catalogue loaded. Published policy availability is not identity eligibility or account activation.",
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
            (!reply.record.currentPolicy ||
              !reply.record.applicable ||
              reply.record.publishedPolicyVersion !== reply.record.fields.policyVersion))
        )
          throw new Error("Wrong policy receipt.");
        setRecords((old) => [
          ...old.filter((record) => record.id !== reply.record.id),
          reply.record,
        ]);
        setSelected(reply.record);
        setTermsId(reply.record.fields.termsId);
        setPrivacyId(reply.record.fields.privacyId);
        setReplacement(reply.record.fields.replacesPolicyVersion ?? "");
        setBlocks(reply.record.fields.noticeBlocks);
        setEditorKey((value) => value + 1);
        setEditing(true);
        if (command.kind === "publish")
          setCurrentPolicy({
            version: reply.record.fields.policyVersion,
            termsId: reply.record.fields.termsId,
            privacyId: reply.record.fields.privacyId,
          });
        setMessage(
          `Committed editor version ${reply.record.version}: ${reply.record.state}. ${command.kind === "publish" ? "Exact customer policy published; existing identity eligibility is not transferred to this version." : "Current native policy was not changed."} No consent, acceptance, account or staff policy was created.`,
        );
      } else if (reply.state === "unknown") {
        uncertain.current = true;
        setLocked(true);
        setMessage(
          "Policy outcome unknown. Do not retry; controlled administrator reconciliation is required.",
        );
      } else
        setMessage(
          "Request denied. Check cofounder admission, record version, exact predecessor and current legal references. No change from this request is confirmed.",
        );
    } catch {
      if (current !== generation.current) return;
      if (action === "change" && attempted) {
        uncertain.current = true;
        setLocked(true);
        setMessage("Policy outcome unknown. Cancellation is not rollback; do not repeat it.");
      } else
        setMessage("Policy request unavailable or interrupted; catalogue coverage is unconfirmed.");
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
    const parsed = policyCommand.safeParse({
      kind: "save",
      id: selected?.id ?? crypto.randomUUID(),
      version: selected?.version ?? 0,
      fields: {
        policyVersion: data.get("policyVersion"),
        consentNoticeVersion: data.get("consentNoticeVersion"),
        noticeBlocks: blocks,
        termsId,
        privacyId,
        eligibilityMode: "reviewed_adult_self",
        replacesPolicyVersion: replacement || null,
        reviewReference: data.get("reviewReference"),
      },
    });
    if (!parsed.success) {
      clearCode();
      setMessage(
        "Correct exact document references, new versions and bounded notice. Plain notice must fit 8,000 encoded bytes; fields 10,000 bytes.",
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
          ? "Publish this exact approved customer policy and retire its exact predecessor? Individual eligibility is not transferred or granted, and consent/acceptance history is not rewritten."
          : "Approve this exact stored policy and legal references? Unsaved form edits are excluded; genuine safeguarding review is still required.",
      )
    ) {
      clearCode();
      return;
    }
    void perform("change", { kind: operation, id: selected.id, version: selected.version });
  }
  if (!enabled)
    return (
      <aside className="setup-note" role="status">
        <strong>Customer policy setup</strong>
        <p>
          <a className="text-link" href="/setup#policy">
            Check the policy connection
          </a>{" "}
          and publish the current terms and privacy notice before creating an onboarding policy.
        </p>
      </aside>
    );
  const disabled = busy || locked;
  return (
    <section className="staff-form" aria-label="Customer policy controls">
      <p role="status" aria-live="polite">
        {message}
      </p>
      <div className="staff-actions">
        <button type="button" disabled={busy} onClick={() => void perform("list")}>
          Load policies
        </button>
        <button type="button" disabled={busy} onClick={() => void perform("factors")}>
          Find my authenticator
        </button>
        <button type="button" disabled={disabled} onClick={() => edit(null)}>
          New customer policy
        </button>
      </div>
      {currentPolicy && (
        <p>
          Current nonretired native policy: {currentPolicy.version}. Terms {currentPolicy.termsId};
          privacy {currentPolicy.privacyId}. Legal retirement can make this policy inapplicable
          without retiring the policy itself.
        </p>
      )}
      <ul aria-label="Private policy records">
        {records.map((record) => (
          <li key={record.id}>
            <button type="button" disabled={disabled} onClick={() => edit(record)}>
              {record.fields.policyVersion} · editor version {record.version} · {record.state}
            </button>
            <span>
              {" "}
              {record.currentPolicy
                ? "A current native policy is associated"
                : "No current native policy associated"}
              ;{" "}
              {record.applicable ? "legal references applicable at read" : "not applicable at read"}
            </span>
          </li>
        ))}
      </ul>
      {editing && (
        <form ref={form} key={editorKey} onSubmit={save}>
          <fieldset disabled={disabled}>
            <legend>{selected ? `Policy record ${selected.id}` : "New policy draft"}</legend>
            <label>
              New immutable policy version
              <input
                name="policyVersion"
                required
                maxLength={80}
                pattern="[A-Za-z0-9._-]+"
                defaultValue={selected?.fields.policyVersion ?? ""}
              />
            </label>
            <label>
              Optional-consent notice version
              <input
                name="consentNoticeVersion"
                required
                maxLength={80}
                pattern="[A-Za-z0-9._-]+"
                defaultValue={selected?.fields.consentNoticeVersion ?? ""}
              />
            </label>
            <p>
              The same consent-notice version cannot identify different notice text. A policy
              reference or review field does not manufacture lawful consent or safeguards.
            </p>
            <label>
              Exact current customer terms
              <select
                required
                value={termsId}
                onChange={(event) => setTermsId(event.currentTarget.value)}
              >
                <option value="">Choose exact terms</option>
                {termsId &&
                  !documents.some(
                    (document) => document.id === termsId && document.kind === "terms",
                  ) && <option value={termsId}>Stored terms {termsId} (not current)</option>}
                {documents
                  .filter((document) => document.kind === "terms")
                  .map((document) => (
                    <option key={document.id} value={document.id}>
                      {document.version} · {document.id}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Exact current customer privacy
              <select
                required
                value={privacyId}
                onChange={(event) => setPrivacyId(event.currentTarget.value)}
              >
                <option value="">Choose exact privacy notice</option>
                {privacyId &&
                  !documents.some(
                    (document) => document.id === privacyId && document.kind === "privacy",
                  ) && <option value={privacyId}>Stored privacy {privacyId} (not current)</option>}
                {documents
                  .filter((document) => document.kind === "privacy")
                  .map((document) => (
                    <option key={document.id} value={document.id}>
                      {document.version} · {document.id}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Exact policy predecessor
              <select
                value={replacement}
                onChange={(event) => setReplacement(event.currentTarget.value)}
              >
                <option value="">No current policy (first publication only)</option>
                {replacement && replacement !== currentPolicy?.version && (
                  <option value={replacement}>
                    Stored predecessor {replacement} (not current)
                  </option>
                )}
                {currentPolicy && (
                  <option value={currentPolicy.version}>{currentPolicy.version}</option>
                )}
              </select>
            </label>
            <p>
              Fixed eligibility mode: reviewed adult-self. No child/guardian identity, document
              upload, email matching or eligibility approval is accepted here.
            </p>
            <label>
              Private safeguarding/policy review reference
              <input
                name="reviewReference"
                required
                maxLength={200}
                defaultValue={selected?.fields.reviewReference ?? ""}
              />
            </label>
            <h2>Account and optional-consent notice</h2>
            <p>
              Plain text only. Explain actual configured purposes and choices; no default consent or
              invented claims.
            </p>
            {blocks.map((block, index) => (
              <fieldset key={index}>
                <legend>Notice block {index + 1}</legend>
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
                    maxLength={block.type === "list" ? 8019 : 2000}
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
                  Remove notice block {index + 1}
                </button>
              </fieldset>
            ))}
            <button
              type="button"
              disabled={blocks.length >= 40}
              onClick={() => setBlocks((old) => [...old, { type: "paragraph", text: "" }])}
            >
              Add notice paragraph
            </button>
            <details>
              <summary>Plain notice preview (local text only)</summary>
              <p className="policy-notice-preview">{policyNotice(blocks)}</p>
            </details>
            <button type="submit">Save draft (native policy unchanged)</button>
          </fieldset>
        </form>
      )}
      <fieldset disabled={disabled}>
        <legend>Exact policy-change verification</legend>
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
          Approve stored policy
        </button>
        <button
          type="button"
          disabled={!selected || selected.state !== "approved"}
          onClick={() => transition("publish")}
        >
          Publish exact approved policy
        </button>
      </fieldset>
      <p>
        Published native policy flows only to the existing owned customer-account policy read. No
        public customer list, automatic onboarding, age proof, optional grant or staff authority
        follows. Individual eligibility administration and private policy-history browsing remain
        unfinished.
      </p>
    </section>
  );
}
