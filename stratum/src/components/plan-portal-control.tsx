"use client";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { invalidateGeneration } from "@/lib/invalidate-generation";
import { z } from "zod";
import { planCommand, planRecord, planReply, type PlanCommand } from "@/lib/plan-contract";
import { staffBoundedJson } from "@/lib/staff-browser-http";
import { PlanPublicPreview } from "@/components/plan-public-preview";

type Plan = z.infer<typeof planRecord>;
const preparation = z.strictObject({
  state: z.literal("prepared"),
  csrf: z.string().regex(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/),
});
const factorReply = z.strictObject({
  state: z.literal("factors"),
  factors: z.array(z.strictObject({ id: z.string().uuid() })).max(10),
});

/** Separate plans editor, not payment settings, checkout or subscription administration.
 * @param enabled Configuration-only availability; fixed POSTs recheck admission and billing permission.
 * @remarks No mount read/autosave/retry. Fresh own TOTP binds each exact version and all pricing fields.
 * Unknown attempted mutations remain locked; hide/leave clears records, draft inputs and secret code.
 * Local preview includes selected stored public fields only, never unsaved edits or a publication claim.
 * Five-minute expiry and persisted restoration clear private presentation; factors never extend that expiry.
 */
export function PlanPortalControl({ enabled }: { enabled: boolean }) {
  const [configuration, setConfiguration] = useState(enabled);
  const [presentationReady, setPresentationReady] = useState(false);
  const [records, setRecords] = useState<Plan[]>([]),
    [selected, setSelected] = useState<Plan | null>(null);
  const [factors, setFactors] = useState<{ id: string }[]>([]),
    [busy, setBusy] = useState(false),
    [locked, setLocked] = useState(false);
  const [preview, setPreview] = useState(false);
  const [message, setMessage] = useState(
    "Private plan presentation cleared or expired. Load explicitly; no current publication is confirmed.",
  );
  const pending = useRef<AbortController | null>(null),
    reservation = useRef(false),
    generation = useRef(0);
  const uncertain = useRef(false),
    mutation = useRef(false),
    form = useRef<HTMLFormElement>(null);
  const factor = useRef<HTMLSelectElement>(null),
    code = useRef<HTMLInputElement>(null);
  const privateRegion = useRef<HTMLDivElement>(null),
    expiresAt = useRef(0),
    expiry = useRef<ReturnType<typeof setTimeout> | null>(null);
  if (configuration !== enabled) {
    setConfiguration(enabled);
    setRecords([]);
    setSelected(null);
    setPreview(false);
    setFactors([]);
    setBusy(false);
    setPresentationReady(false);
    if (!locked)
      setMessage(
        "Private plan presentation cleared or expired. Load explicitly; no current publication is confirmed.",
      );
  }
  const clearCode = useCallback(() => {
    if (code.current) code.current.value = "";
  }, []);
  const clearPresentation = useCallback(() => {
    if (privateRegion.current) privateRegion.current.hidden = true;
    setRecords([]);
    setSelected(null);
    setPreview(false);
    setFactors([]);
    setPresentationReady(false);
    form.current?.reset();
    clearCode();
    if (factor.current) factor.current.value = "";
    expiresAt.current = 0;
    if (expiry.current) clearTimeout(expiry.current);
    expiry.current = null;
  }, [clearCode]);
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
        ? "Plan change outcome remains unknown. Do not repeat it."
        : "Private plan presentation cleared or expired. Load explicitly; no current publication is confirmed.",
    );
  }, [clearPresentation]);
  useEffect(() => {
    const visibility = () => {
      if (document.visibilityState !== "visible") clear();
    };
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) clear();
    };
    // Empty render state needs no effect-time updates; clear uncontrolled drafts synchronously.
    if (privateRegion.current) privateRegion.current.hidden = true;
    form.current?.reset();
    clearCode();
    if (factor.current) factor.current.value = "";
    expiresAt.current = 0;
    if (expiry.current) clearTimeout(expiry.current);
    expiry.current = null;
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", clear);
    window.addEventListener("pageshow", restore);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", clear);
      window.removeEventListener("pageshow", restore);
      if (pending.current && mutation.current) {
        uncertain.current = true;
        setLocked(true);
        setMessage("Plan change outcome remains unknown. Do not repeat it.");
      }
      invalidateGeneration(generation);
      pending.current?.abort();
      pending.current = null;
      reservation.current = false;
      mutation.current = false;
      if (expiry.current) clearTimeout(expiry.current);
      clearCode();
    };
  }, [clear, clearCode, enabled]);
  function armPresentation() {
    expiresAt.current = Date.now() + 300000;
    setPresentationReady(true);
    if (privateRegion.current) privateRegion.current.hidden = false;
    if (expiry.current) clearTimeout(expiry.current);
    expiry.current = setTimeout(clear, 300000);
  }

  async function perform(action: "list" | "factors" | "change", command?: PlanCommand) {
    if (
      !enabled ||
      reservation.current ||
      document.visibilityState !== "visible" ||
      (action !== "list" && uncertain.current)
    )
      return;
    if (action !== "list" && expiresAt.current <= Date.now()) {
      clear();
      return;
    }
    const before = selected;
    if (
      action === "change" &&
      (!command ||
        (command.kind === "save"
          ? command.version !== (before?.version ?? 0) ||
            (before !== null && command.id !== before.id)
          : !before || command.id !== before.id || command.version !== before.version))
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
        "Load your own verified factors and enter a fresh six-digit TOTP before changing a plan.",
      );
      return;
    }
    reservation.current = true;
    setBusy(true);
    mutation.current = false;
    if (action !== "factors") clearPresentation();
    else {
      setFactors([]);
      setPreview(false);
      form.current?.reset();
      if (factor.current) factor.current.value = "";
    }
    const current = ++generation.current,
      controller = new AbortController();
    pending.current = controller;
    const timer = setTimeout(() => controller.abort(), 45000);
    let attempted = false;
    setMessage("Request pending. No save or publication is confirmed.");
    try {
      const prepare = await staffBoundedJson(
        "/api/plans",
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
      const data = new URLSearchParams({ action, csrf: ready.csrf });
      if (command) {
        data.set("command", JSON.stringify(planCommand.parse(command)));
        data.set("code", submittedCode);
        data.set("factor_id", submittedFactor);
      }
      mutation.current = action === "change";
      attempted = true;
      const response = await staffBoundedJson(
        "/api/plans",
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
      if (
        current !== generation.current ||
        controller.signal.aborted ||
        document.visibilityState !== "visible"
      )
        throw new Error("Interrupted receipt.");
      if (action === "factors" && response.status === 200) {
        const loaded = factorReply.parse(response.body).factors;
        if (
          new Set(loaded.map((row) => row.id)).size !== loaded.length ||
          expiresAt.current <= Date.now()
        )
          throw new Error("Invalid factors or expired presentation.");
        setFactors(loaded);
        setMessage("Own verified factors loaded. Each change requires a new TOTP.");
        return;
      }
      const reply = planReply.parse(response.body);
      if (
        ((reply.state === "listed" || reply.state === "committed") && response.status !== 200) ||
        (reply.state === "unknown" && response.status !== 503) ||
        (reply.state === "denied" &&
          ![400, 401, 403, 408, 409, 413, 415, 429, 503].includes(response.status))
      )
        throw new Error("Invalid evidence status.");
      if (reply.state === "listed") {
        if (
          action !== "list" ||
          new Set(reply.records.map((record) => record.id)).size !== reply.records.length
        )
          throw new Error("Wrong catalogue.");
        armPresentation();
        setRecords(reply.records);
        setSelected(null);
        setPreview(false);
        form.current?.reset();
        setMessage(
          reply.records.length
            ? "Authorized plans loaded; reading does not publish them."
            : "No plan records exist in this catalogue.",
        );
      } else if (reply.state === "committed") {
        if (
          action !== "change" ||
          !command ||
          reply.record.id !== command.id ||
          reply.record.version !== command.version + 1
        )
          throw new Error("Wrong change receipt.");
        const expected =
          command.kind === "save"
            ? "draft"
            : command.kind === "approve"
              ? "approved"
              : command.kind === "publish"
                ? "published"
                : "withdrawn";
        if (
          reply.record.state !== expected ||
          (command.kind === "publish" && !reply.record.published) ||
          (command.kind === "withdraw" && reply.record.published) ||
          JSON.stringify(reply.record.fields) !==
            JSON.stringify(command.kind === "save" ? command.fields : before?.fields) ||
          ((command.kind === "save" || command.kind === "approve") &&
            reply.record.published !== (before?.published ?? false))
        )
          throw new Error("Wrong publication evidence.");
        armPresentation();
        setRecords([reply.record]);
        setSelected(reply.record);
        setPreview(false);
        setMessage(
          `Committed version ${reply.record.version}: ${reply.record.state}. ${reply.record.published ? "A published snapshot exists; the current draft can differ." : "No public version is published."} No payment agreement was changed.`,
        );
      } else if (reply.state === "unknown") {
        if (action !== "change") throw new Error("Unexpected mutation evidence.");
        uncertain.current = true;
        setLocked(true);
        clearPresentation();
        setMessage(
          "Change outcome unknown. Do not retry; administrator reconciliation is required.",
        );
      } else {
        clearPresentation();
        setMessage(
          "Request denied. No change from this request is confirmed; check current version, billing permission and customer terms.",
        );
      }
    } catch {
      if (current !== generation.current) return;
      clearPresentation();
      if (action === "change" && attempted) {
        uncertain.current = true;
        setLocked(true);
        setMessage("Change outcome unknown. Cancellation is not rollback; do not repeat it.");
      } else setMessage("Request unavailable or interrupted. Catalogue contents are unconfirmed.");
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
    if (expiresAt.current <= Date.now() || document.visibilityState !== "visible") {
      clear();
      return;
    }
    const data = new FormData(event.currentTarget),
      lines = (name: string) =>
        String(data.get(name) ?? "")
          .split("\n")
          .map((item) => item.trim())
          .filter(Boolean);
    const amount = String(data.get("amountMinor") ?? "");
    if (!/^[0-9]{1,9}$/.test(amount)) {
      clearCode();
      setMessage("Enter an integer price in KES minor units, not a decimal shilling amount.");
      return;
    }
    const parsed = planCommand.safeParse({
      kind: "save",
      id: selected?.id ?? crypto.randomUUID(),
      version: selected?.version ?? 0,
      fields: {
        destination: "academy.subscription_plans",
        name: data.get("name"),
        description: data.get("description"),
        amountMinor: Number(amount),
        currency: "KES",
        period: "month",
        kitsIncluded: false,
        inclusions: lines("inclusions"),
        exclusions: lines("exclusions"),
        termsVersion: data.get("termsVersion"),
        termsSummary: data.get("termsSummary"),
        position: Number(data.get("position")),
        reviewReference: data.get("reviewReference"),
      },
    });
    if (!parsed.success) {
      clearCode();
      setMessage(
        "Correct bounded price, disclosures, order, current terms version and private review reference.",
      );
      return;
    }
    void perform("change", parsed.data);
  }
  function transition(kind: "approve" | "publish" | "withdraw") {
    if (reservation.current || uncertain.current || document.visibilityState !== "visible") return;
    if (expiresAt.current <= Date.now()) {
      clear();
      return;
    }
    if (
      selected &&
      window.confirm(
        `${kind} this exact stored plan version at Home pricing, Academy and its public plan detail page? Unsaved form edits are not included. Existing agreements are unchanged.`,
      )
    )
      void perform("change", { kind, id: selected.id, version: selected.version });
  }
  if (!enabled)
    return (
      <p role="status">
        Plans are unavailable until SQL/MFA/publication/credential-isolation/durable-budget
        prerequisites are reviewed. No catalogue or provider is contacted.
      </p>
    );
  return (
    <section aria-label="Plans and pricing editor">
      <p role="status" aria-live="polite">
        {message}
      </p>
      <div className="staff-actions">
        <button type="button" disabled={busy} onClick={() => void perform("list")}>
          Load plans
        </button>
        <button
          type="button"
          disabled={busy || locked || !presentationReady}
          onClick={() => void perform("factors")}
        >
          Load my verified factors
        </button>
        <button
          type="button"
          disabled={busy || locked}
          onClick={() => {
            if (document.visibilityState !== "visible") return;
            clearPresentation();
            armPresentation();
          }}
        >
          New draft
        </button>
        <button
          type="button"
          disabled={busy || !selected}
          onClick={() => {
            if (document.visibilityState !== "visible" || expiresAt.current <= Date.now()) {
              clear();
              return;
            }
            clearCode();
            setPreview((value) => !value);
          }}
        >
          {preview
            ? "Hide stored-version preview"
            : "Preview stored public fields — no publication"}
        </button>
      </div>
      <div ref={privateRegion}>
        <p>
          Private records and drafts expire after five minutes. Factor loading clears unsaved edits,
          not the stored version; an interrupted attempted change remains unknown.
        </p>
        <ul>
          {records.map((record) => (
            <li key={record.id}>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (document.visibilityState !== "visible" || expiresAt.current <= Date.now()) {
                    clear();
                    return;
                  }
                  clearCode();
                  setFactors([]);
                  if (factor.current) factor.current.value = "";
                  form.current?.reset();
                  setSelected(record);
                  setPreview(false);
                }}
              >
                {record.fields.name} — version {record.version}, {record.state}
                {record.published ? ", published snapshot" : ", not published"}
              </button>
            </li>
          ))}
        </ul>
        <form
          key={selected ? `${selected.id}:${selected.version}` : "new"}
          ref={form}
          onSubmit={save}
        >
          <p>
            Fixed destination: /#pricing, /academy#academy-plans and /academy/plans with public-ID
            detail pages. Display only; no checkout, recurring charge, enrollment, entitlement or
            kit order.
          </p>
          <fieldset disabled={busy || locked}>
            <legend>{selected ? `Plan version ${selected.version}` : "New plan draft"}</legend>
            <label>
              Public plan name
              <input
                name="name"
                required
                maxLength={120}
                defaultValue={selected?.fields.name ?? ""}
              />
            </label>
            <label>
              Description
              <textarea
                name="description"
                maxLength={1000}
                defaultValue={selected?.fields.description ?? ""}
              />
            </label>
            <label>
              Monthly amount in KES minor units (100 = KES 1.00)
              <input
                name="amountMinor"
                type="number"
                min={1}
                max={100000000}
                step={1}
                required
                defaultValue={selected?.fields.amountMinor ?? ""}
              />
            </label>
            <p>
              Currency: KES. Period: month. Kits are not included. This does not enable automatic
              billing.
            </p>
            <label>
              Inclusions — one per line (1–20)
              <textarea
                name="inclusions"
                required
                maxLength={4019}
                defaultValue={selected?.fields.inclusions.join("\n") ?? ""}
              />
            </label>
            <label>
              Exclusions — one per line (1–20)
              <textarea
                name="exclusions"
                required
                maxLength={4019}
                defaultValue={selected?.fields.exclusions.join("\n") ?? ""}
              />
            </label>
            <label>
              Current approved customer terms version
              <input
                name="termsVersion"
                required
                maxLength={80}
                defaultValue={selected?.fields.termsVersion ?? ""}
              />
            </label>
            <label>
              Public terms summary
              <textarea
                name="termsSummary"
                required
                maxLength={2000}
                defaultValue={selected?.fields.termsSummary ?? ""}
              />
            </label>
            <label>
              Public order (0–999)
              <input
                name="position"
                type="number"
                min={0}
                max={999}
                step={1}
                required
                defaultValue={selected?.fields.position ?? 0}
              />
            </label>
            <label>
              Private actual review reference
              <input
                name="reviewReference"
                required
                maxLength={200}
                defaultValue={selected?.fields.reviewReference ?? ""}
              />
            </label>
            <p>
              A reference is not approval evidence by itself. Do not enter secret credentials,
              private customer records or unsupported payment-method promises.
            </p>
            <label>
              My verified factor
              <select ref={factor} defaultValue="">
                <option value="">Select my factor</option>
                {factors.map((item, index) => (
                  <option key={item.id} value={item.id}>
                    Verified factor {index + 1}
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
                pattern="[0-9]{6}"
              />
            </label>
            <div className="staff-actions">
              <button type="submit">Save draft</button>
              <button
                type="button"
                disabled={!selected || selected.state !== "draft"}
                onClick={() => transition("approve")}
              >
                Approve exact version
              </button>
              <button
                type="button"
                disabled={!selected || selected.state !== "approved"}
                onClick={() => transition("publish")}
              >
                Publish exact version
              </button>
              <button
                type="button"
                disabled={!selected?.published}
                onClick={() => transition("withdraw")}
              >
                Withdraw public snapshot
              </button>
            </div>
          </fieldset>
        </form>
        {preview && selected && <PlanPublicPreview plan={selected} />}
      </div>
      {locked && (
        <p>
          Mutations remain locked; reloading the catalogue does not reconcile the uncertain request.
        </p>
      )}
    </section>
  );
}
