"use client";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { invalidateGeneration } from "@/lib/invalidate-generation";
import { z } from "zod";
import {
  contactCommand,
  contactRecord,
  contactReply,
  type ContactCommand,
} from "@/lib/contact-settings-contract";
import { staffBoundedJson } from "@/lib/staff-browser-http";

const preparation = z.strictObject({
  state: z.literal("prepared"),
  csrf: z.string().regex(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/),
});
const factorReply = z.strictObject({
  state: z.literal("factors"),
  factors: z.array(z.strictObject({ id: z.string().uuid() })).max(10),
});
type ContactRecord = z.infer<typeof contactRecord>;

/** Explicit fixed contact editor; no mount reads, storage, autosave, provider fetches or automatic retries.
 * @param enabled Configuration-only availability; every request independently checks native identity/section authority.
 * @remarks Private drafts/TOTP clear on hide, navigation, expiry and mutation. Interrupted attempted writes stay
 * locked as unknown even after later reads. Acknowledged database publication is not cache-refresh evidence.
 */
export function ContactSettingsControl({ enabled }: { enabled: boolean }) {
  const [record, setRecord] = useState<ContactRecord | null>(null),
    [loaded, setLoaded] = useState(false);
  const [factors, setFactors] = useState<{ id: string }[]>([]),
    [busy, setBusy] = useState(false),
    [locked, setLocked] = useState(false);
  const [editorKey, setEditorKey] = useState(0),
    [message, setMessage] = useState("No private contact settings requested.");
  const form = useRef<HTMLFormElement>(null),
    factor = useRef<HTMLSelectElement>(null),
    code = useRef<HTMLInputElement>(null);
  const region = useRef<HTMLDivElement>(null),
    pending = useRef<AbortController | null>(null),
    reservation = useRef(false);
  const generation = useRef(0),
    uncertain = useRef(false),
    mutation = useRef(false),
    expiresAt = useRef(0);
  const expiry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearCode = useCallback(() => {
    if (code.current) code.current.value = "";
  }, []);
  const clearDraft = useCallback(() => {
    form.current?.reset();
    for (const element of Array.from(form.current?.elements ?? [])) {
      if (element instanceof HTMLInputElement) {
        if (element.type === "checkbox") element.checked = false;
        else element.value = "";
      }
    }
    clearCode();
    if (factor.current) factor.current.value = "";
  }, [clearCode]);
  const clearPresentation = useCallback(() => {
    if (region.current) region.current.hidden = true;
    clearDraft();
    setRecord(null);
    setLoaded(false);
    setFactors([]);
    expiresAt.current = 0;
    if (expiry.current) clearTimeout(expiry.current);
    expiry.current = null;
  }, [clearDraft]);
  useEffect(() => {
    const clear = () => {
      generation.current++;
      if (pending.current && mutation.current) {
        uncertain.current = true;
        setLocked(true);
        setMessage("Interrupted contact operation: outcome unknown. Do not repeat it.");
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
      clearDraft();
    };
  }, [clearDraft, clearPresentation, enabled]);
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
          ? "Contact outcome remains unknown. Do not repeat it."
          : "Five-minute private presentation expired. Read explicitly again.",
      );
    }, 300000);
  }
  async function perform(action: "read" | "factors" | "change", command?: ContactCommand) {
    if (
      !enabled ||
      reservation.current ||
      document.visibilityState !== "visible" ||
      (action !== "read" && uncertain.current)
    )
      return;
    if (action !== "read" && (!loaded || expiresAt.current <= Date.now())) {
      clearPresentation();
      setMessage("Read current settings explicitly before factors or changes.");
      return;
    }
    const before = record,
      submittedCode = code.current?.value ?? "",
      submittedFactor = factor.current?.value ?? "";
    clearCode();
    if (
      action === "change" &&
      (!command ||
        command.version !== (before?.version ?? 0) ||
        !/^\d{6}$/.test(submittedCode) ||
        !factors.some((item) => item.id === submittedFactor))
    ) {
      setMessage(
        "Use the exact current version, previously loaded own factor and fresh six-digit TOTP.",
      );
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
    setMessage("Request pending. No contact change or publication is confirmed.");
    try {
      const prepare = await staffBoundedJson(
        "/api/settings/contact",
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
        data.set("command", JSON.stringify(contactCommand.parse(command)));
        data.set("code", submittedCode);
        data.set("factor_id", submittedFactor);
      }
      mutation.current = action === "change";
      attempted = true;
      const response = await staffBoundedJson(
        "/api/settings/contact",
        {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
          },
          body: data,
        },
        controller.signal,
        32768,
      );
      if (current !== generation.current) return;
      if (controller.signal.aborted || document.visibilityState !== "visible")
        throw new Error("Interrupted.");
      if (action === "factors" && response.status === 200) {
        const loadedFactors = factorReply.parse(response.body).factors;
        if (
          new Set(loadedFactors.map((row) => row.id)).size !== loadedFactors.length ||
          expiresAt.current <= Date.now()
        )
          throw new Error("Expired factors.");
        setFactors(loadedFactors);
        setMessage(
          "Own verified factors loaded. Draft inputs were cleared; enter exact fields and a new genuine reference before saving.",
        );
        return;
      }
      const reply = contactReply.parse(response.body);
      if (
        ((reply.state === "read" || reply.state === "committed") && response.status !== 200) ||
        (reply.state === "unknown" && response.status !== 503) ||
        (reply.state === "denied" && response.status === 200)
      )
        throw new Error("Evidence status mismatch.");
      if (reply.state === "read") {
        if (action !== "read") throw new Error("Wrong read purpose.");
        armPresentation();
        setRecord(reply.record);
        setLoaded(true);
        setEditorKey((value) => value + 1);
        setMessage(
          uncertain.current
            ? "Current settings read; the earlier write remains unknown and changes stay locked. Do not repeat it."
            : reply.record
              ? "Current contact draft loaded. Its public snapshot is separate; every saved edit needs a new genuine review reference."
              : "No contact draft exists. Enter only real reviewed organization channels; no values are invented.",
        );
      } else if (reply.state === "committed") {
        const state =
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
          reply.operation !== command.kind ||
          reply.record.version !== command.version + 1 ||
          reply.record.state !== state ||
          JSON.stringify(reply.record.fields) !==
            JSON.stringify(command.kind === "save" ? command.fields : before?.fields) ||
          reply.record.published !==
            (command.kind === "publish"
              ? true
              : command.kind === "withdraw"
                ? false
                : (before?.published ?? false))
        )
          throw new Error("Exact receipt mismatch.");
        setMessage(
          `Contact ${command.kind} COMMIT acknowledged at version ${reply.record.version}. ${
            command.kind === "publish"
              ? "Exact approved snapshot recorded; no cache refresh or channel ownership/availability is proven."
              : command.kind === "withdraw"
                ? "Current public snapshot removed; retained history remains."
                : "Previous public snapshot unchanged."
          } Private content cleared; read separately for current settings.`,
        );
      } else if (reply.state === "unknown") {
        if (action !== "change") throw new Error("Unexpected write evidence.");
        uncertain.current = true;
        setLocked(true);
        clearPresentation();
        setMessage(
          "Contact outcome unknown. Do not retry; controlled administrator reconciliation is required.",
        );
      } else {
        clearPresentation();
        setMessage(
          "Contact request denied. No change from this request is confirmed; check current authority, version and genuine review.",
        );
      }
    } catch {
      if (current !== generation.current) return;
      clearPresentation();
      if (action === "change" && attempted) {
        uncertain.current = true;
        setLocked(true);
        setMessage("Contact outcome unknown. Cancellation is not rollback; do not repeat it.");
      } else
        setMessage("Contact request unavailable or interrupted; no content coverage is confirmed.");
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
    if (reservation.current || uncertain.current || !loaded) return;
    try {
      const data = new FormData(event.currentTarget);
      const value = (name: string) => {
        const raw = data.get(name);
        return typeof raw === "string" && raw !== "" ? raw : null;
      };
      const command = contactCommand.parse({
        kind: "save",
        version: record?.version ?? 0,
        fields: {
          contact: {
            whatsappUrl: value("whatsappUrl"),
            whatsappEnabled: data.get("whatsappEnabled") === "on",
            email: value("email"),
            phone: value("phone"),
            location: value("location"),
          },
          reviewReference: data.get("reviewReference"),
        },
      });
      if (
        command.kind !== "save" ||
        command.fields.reviewReference === record?.fields.reviewReference
      )
        throw new Error("New review required.");
      if (
        !window.confirm(
          "Save these exact contact fields as a new draft version? Only genuinely reviewed organization channels belong here. The public snapshot is unchanged.",
        )
      ) {
        clearCode();
        return;
      }
      void perform("change", command);
    } catch {
      clearCode();
      setMessage(
        "Use bounded plain fields, canonical WhatsApp URL (no message/query extras), and a new genuine review reference. Empty optional fields remove values.",
      );
    }
  }
  function transition(kind: "approve" | "publish" | "withdraw") {
    if (!record || reservation.current || uncertain.current) return;
    if (
      !window.confirm(
        `${kind} exact stored contact version ${record.version}? Unsaved inputs are not used. Publication is public; no channel ownership, inquiry identity or cache-refresh proof is inferred.`,
      )
    ) {
      clearCode();
      return;
    }
    void perform("change", contactCommand.parse({ kind, version: record.version }));
  }
  const disabled = !enabled || busy || locked;
  return (
    <section aria-labelledby="contact-settings-title">
      <h2 id="contact-settings-title">Fixed organization contact settings</h2>
      <p>
        No arbitrary settings keys, passwords, provider credentials, personal customer contacts,
        booking activation or outgoing messages. Stored links remain inert text here.
      </p>
      {!enabled && (
        <p role="note">
          Reviewed isolated settings runtime is unavailable. Do not enter private review evidence or
          authenticator codes.
        </p>
      )}
      <p role="status" aria-live="polite">
        {message}
      </p>
      <button type="button" disabled={!enabled || busy} onClick={() => void perform("read")}>
        Read current contact settings
      </button>
      <div ref={region} hidden={!loaded}>
        {record && (
          <section>
            <h3>
              Stored version {record.version} · {record.state}
            </h3>
            <p>
              {record.published
                ? "Independent public snapshot exists."
                : "No public snapshot exists."}
            </p>
            <dl>
              <dt>WhatsApp URL (not opened)</dt>
              <dd>{record.fields.contact.whatsappUrl ?? "Not supplied"}</dd>
              <dt>WhatsApp shown</dt>
              <dd>
                {record.fields.contact.whatsappEnabled
                  ? "Enabled in snapshot when published"
                  : "Hidden"}
              </dd>
              <dt>Email</dt>
              <dd>{record.fields.contact.email ?? "Not supplied"}</dd>
              <dt>Phone</dt>
              <dd>{record.fields.contact.phone ?? "Not supplied"}</dd>
              <dt>Location</dt>
              <dd>{record.fields.contact.location ?? "Not supplied"}</dd>
              <dt>Private review reference</dt>
              <dd>{record.fields.reviewReference}</dd>
            </dl>
          </section>
        )}
        <button type="button" disabled={disabled} onClick={() => void perform("factors")}>
          Load my verified factors (clears draft inputs)
        </button>
        <fieldset disabled={disabled}>
          <legend>Fresh own TOTP for the next exact operation</legend>
          <label>
            Own verified factor{" "}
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
        <form ref={form} key={editorKey} onSubmit={save} autoComplete="off">
          <fieldset disabled={disabled}>
            <legend>
              {record
                ? "Save edited contact fields as a new draft"
                : "Create first reviewed contact draft"}
            </legend>
            <label>
              Canonical WhatsApp URL{" "}
              <input
                name="whatsappUrl"
                maxLength={300}
                defaultValue={record?.fields.contact.whatsappUrl ?? ""}
              />
            </label>
            <p>
              Only https://wa.me/NUMBER, https://chat.whatsapp.com/INVITE or
              https://api.whatsapp.com/send?phone=NUMBER; no extra query or fragment.
            </p>
            <label>
              <input
                name="whatsappEnabled"
                type="checkbox"
                defaultChecked={record?.fields.contact.whatsappEnabled ?? false}
              />{" "}
              Show reviewed WhatsApp channel when published
            </label>
            <label>
              Organization email{" "}
              <input
                name="email"
                maxLength={120}
                defaultValue={record?.fields.contact.email ?? ""}
              />
            </label>
            <label>
              Organization phone{" "}
              <input
                name="phone"
                maxLength={24}
                defaultValue={record?.fields.contact.phone ?? ""}
              />
            </label>
            <label>
              Public organization location (no private residential/customer address){" "}
              <input
                name="location"
                maxLength={160}
                defaultValue={record?.fields.contact.location ?? ""}
              />
            </label>
            <label>
              New genuine private contact review reference{" "}
              <input name="reviewReference" required maxLength={200} defaultValue="" />
            </label>
            <button type="submit">Confirm and save new draft version</button>
          </fieldset>
        </form>
        {record && (
          <div className="staff-actions">
            <button
              type="button"
              disabled={disabled || record.state !== "draft"}
              onClick={() => transition("approve")}
            >
              Approve exact stored draft
            </button>
            <button
              type="button"
              disabled={disabled || record.state !== "approved"}
              onClick={() => transition("publish")}
            >
              Publish exact approved contact snapshot
            </button>
            <button
              type="button"
              disabled={disabled || !record.published}
              onClick={() => transition("withdraw")}
            >
              Withdraw public contact snapshot
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
