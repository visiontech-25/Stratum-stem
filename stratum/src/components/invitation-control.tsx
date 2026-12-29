"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { invalidateGeneration } from "@/lib/invalidate-generation";
import { z } from "zod";
import {
  invitationCommand,
  invitationRecord,
  invitationReply,
  type InvitationCommand,
} from "@/lib/invitation-contract";
import { memberSection } from "@/lib/member-contract";
import { staffBoundedJson } from "@/lib/staff-browser-http";
const preparation = z.strictObject({
  state: z.literal("prepared"),
  csrf: z.string().regex(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/),
});
const factorReply = z.strictObject({
  state: z.literal("factors"),
  factors: z.array(z.strictObject({ id: z.string().uuid() })).max(10),
});
type Invitation = z.infer<typeof invitationRecord>;
type Section = z.infer<typeof memberSection>;

/** Explicit private invitation lifecycle editor; tokens remain server-only and queued is never delivery/activation proof.
 * @param enabled Reviewed isolated runtime availability, not native cofounder/owner authority.
 * @remarks No mount reads or automatic retries. Hiding clears identity/contact drafts/code/factors; unknown writes stay locked.
 */
export function InvitationControl({ enabled }: { enabled: boolean }) {
  const [records, setRecords] = useState<Invitation[]>([]),
    [next, setNext] = useState<string | null>(null),
    [selected, setSelected] = useState<Invitation | null>(null);
  const [kind, setKind] = useState<"staff" | "cofounder">("staff"),
    [role, setRole] = useState<"editor" | "viewer">("viewer"),
    [sections, setSections] = useState<Section[]>([]);
  const [factors, setFactors] = useState<{ id: string }[]>([]),
    [busy, setBusy] = useState(false),
    [locked, setLocked] = useState(false);
  const [message, setMessage] = useState(
    "No private invitation metadata requested. Load an explicit bounded page first.",
  );
  const intended = useRef<HTMLInputElement>(null),
    email = useRef<HTMLInputElement>(null),
    code = useRef<HTMLInputElement>(null),
    factor = useRef<HTMLSelectElement>(null);
  const pending = useRef<AbortController | null>(null),
    generation = useRef(0),
    mutating = useRef(false),
    uncertain = useRef(false);
  const clear = useCallback(() => {
    setRecords([]);
    setNext(null);
    setSelected(null);
    setFactors([]);
    setKind("staff");
    setRole("viewer");
    setSections([]);
    for (const input of [intended, email, code]) if (input.current) input.current.value = "";
    if (factor.current) factor.current.value = "";
  }, []);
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
          ? "Interrupted invitation write: outcome unknown. Do not repeat it."
          : "Private invitation contacts/access drafts and inputs cleared. Read again explicitly.",
      );
    };
    const visibility = () => {
      if (document.visibilityState !== "visible") hide();
    };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", hide);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", hide);
      invalidateGeneration(generation);
      pending.current?.abort();
    };
  }, [clear]);
  async function perform(
    action: "list" | "factors" | "change",
    command?: InvitationCommand,
    after: string | null = null,
  ) {
    if (
      !enabled ||
      pending.current ||
      document.visibilityState !== "visible" ||
      (action === "change" && uncertain.current)
    )
      return;
    const enteredCode = code.current?.value ?? "",
      selectedFactor = factor.current?.value ?? "";
    if (code.current) code.current.value = "";
    if (action === "change") {
      if (
        !command ||
        !/^\d{6}$/.test(enteredCode) ||
        !factors.some((item) => item.id === selectedFactor)
      ) {
        setMessage("Load/select an own verified factor and enter a fresh six-digit TOTP.");
        return;
      }
      if (
        !window.confirm(
          `${command.kind} this exact invitation? Create/rotation queues a sealed token. Deliver commits one authorization before a separate provider attempt, never inbox or membership proof. Revoke invalidates pending acceptance. Founder authority is owner-only.`,
        )
      )
        return;
    }
    const controller = new AbortController(),
      current = ++generation.current;
    pending.current = controller;
    mutating.current = false;
    setBusy(true);
    const timer = setTimeout(() => controller.abort(), 45000);
    let attempted = false;
    try {
      const ready = await staffBoundedJson(
        "/api/invitations",
        { method: "GET" },
        controller.signal,
      );
      if (ready.status !== 200) throw new Error("Unavailable.");
      const csrf = preparation.parse(ready.body).csrf;
      if (controller.signal.aborted || current !== generation.current)
        throw new Error("Interrupted.");
      const form = new URLSearchParams({ action, csrf });
      if (action === "list" && after) form.set("after", after);
      if (command) {
        form.set("command", JSON.stringify(invitationCommand.parse(command)));
        form.set("code", enteredCode);
        form.set("factor_id", selectedFactor);
      }
      mutating.current = action === "change";
      attempted = true;
      const response = await staffBoundedJson(
        "/api/invitations",
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
          body: form,
        },
        controller.signal,
        1_048_576,
      );
      if (current !== generation.current) return;
      if (action === "factors" && response.status === 200) {
        const loaded = factorReply.parse(response.body).factors;
        if (new Set(loaded.map((item) => item.id)).size !== loaded.length)
          throw new Error("Invalid factors.");
        setFactors(loaded);
        setMessage(
          "Own verified factors loaded. Every invitation lifecycle write needs a new exact-command verification.",
        );
        return;
      }
      const reply = invitationReply.parse(response.body);
      if (
        (reply.state === "unknown" && response.status !== 503) ||
        (["invitations", "committed"].includes(reply.state) && response.status !== 200) ||
        (reply.state === "denied" && response.status < 400)
      )
        throw new Error("Invalid receipt.");
      if (reply.state === "invitations" && action === "list") {
        if (
          reply.invitations.some(
            (item, index) =>
              (after !== null && item.id <= after) ||
              (index > 0 && reply.invitations[index - 1].id >= item.id),
          )
        )
          throw new Error("Invalid page order.");
        setRecords(reply.invitations);
        setNext(reply.next);
        setSelected(null);
        setMessage(
          reply.next
            ? "Bounded invitation page loaded; more records exist. No acceptance token is exposed."
            : "Invitation page loaded. Provider and recipient lifecycle states remain distinct.",
        );
      } else if (
        reply.state === "committed" &&
        action === "change" &&
        command &&
        reply.operation === command.kind &&
        reply.invitation.id === command.id &&
        reply.invitation.version === command.version + 1 &&
        reply.invitation.state === (command.kind === "revoke" ? "revoked" : "pending") &&
        (command.kind === "revoke" || reply.invitation.delivery === "queued") &&
        (command.kind === "deliver"
          ? !reply.invitation.deliverable
          : reply.deliveryEvidence === undefined) &&
        (command.kind !== "create" ||
          (reply.invitation.intendedUserId === command.fields.intendedUserId &&
            reply.invitation.email === command.fields.email &&
            reply.invitation.targetKind === command.fields.targetKind &&
            reply.invitation.role === command.fields.role &&
            [...reply.invitation.sections].sort().join(",") ===
              [...command.fields.sections].sort().join(",")))
      ) {
        setSelected(null);
        setRecords(
          records.map((item) => (item.id === reply.invitation.id ? reply.invitation : item)),
        );
        if (intended.current) intended.current.value = "";
        if (email.current) email.current.value = "";
        if (command.kind === "deliver") {
          if (!reply.deliveryEvidence || reply.deliveryEvidence.state === "unknown") {
            uncertain.current = true;
            setLocked(true);
            setMessage(
              "Delivery authorization committed, provider outcome unknown. Do not repeat or rotate this attempt.",
            );
          } else if (reply.deliveryEvidence.state === "denied")
            setMessage(
              "Delivery authorization committed; separate sender denied the claim. No provider or membership success is confirmed.",
            );
          else
            setMessage(
              `Delivery authorization committed; retained provider evidence: ${reply.deliveryEvidence.delivery}. This is not inbox or membership acceptance.`,
            );
        } else
          setMessage(
            command.kind === "revoke"
              ? "Exact pending invitation revoked. No membership/history was deleted."
              : "Exact invitation version committed and sealed token queued. No mail delivery or recipient membership is confirmed. Read a page explicitly for current status.",
          );
      } else if (reply.state === "unknown" && action === "change") {
        uncertain.current = true;
        setLocked(true);
        clear();
        setMessage(
          "Invitation write unknown. Do not repeat it; explicit metadata reads do not unlock this submission.",
        );
      } else if (reply.state === "denied") {
        clear();
        setMessage(
          "Denied. Native intended UUID/email, current owner/cofounder/version, factor or lifecycle authority may not match. No invitation success is confirmed.",
        );
      } else throw new Error("Wrong invitation purpose.");
    } catch {
      if (current !== generation.current) return;
      clear();
      if (action === "change" && attempted) {
        uncertain.current = true;
        setLocked(true);
        setMessage(
          "Invitation write unconfirmed. Mutation locked; no automatic retry/delivery is permitted.",
        );
      } else
        setMessage(
          "Private invitation/factor read unavailable. No membership or invitation change is confirmed.",
        );
    } finally {
      clearTimeout(timer);
      if (current === generation.current) {
        pending.current = null;
        mutating.current = false;
        setBusy(false);
      }
    }
  }
  function create() {
    const command = invitationCommand.safeParse({
      kind: "create",
      id: crypto.randomUUID(),
      version: 0,
      fields: {
        intendedUserId: intended.current?.value ?? "",
        email: email.current?.value ?? "",
        targetKind: kind,
        role: kind === "cofounder" ? "editor" : role,
        sections: kind === "cofounder" ? [] : sections,
      },
    });
    if (!command.success) {
      setMessage(
        "Provide the exact existing verified Auth UUID and normalized email, permitted role/sections and target kind. No identity is inferred from email.",
      );
      return;
    }
    void perform("change", command.data);
  }
  if (!enabled)
    return (
      <section className="portal-paused">
        <h2>Invitations are not set up</h2>
        <p role="status">
          This site isn’t configured to load or send staff invitations. No invitations have been
          sent from this page.
        </p>
        <a className="text-link" href="/setup">
          View setup status
        </a>
      </section>
    );
  return (
    <section className="staff-form" aria-label="Private invitation lifecycle" aria-busy={busy}>
      <p role="status" aria-live="polite">
        {message}
      </p>
      <div className="staff-actions">
        <button type="button" disabled={busy} onClick={() => void perform("list")}>
          Load invitations
        </button>
        <button
          type="button"
          disabled={busy || !next}
          onClick={() => void perform("list", undefined, next)}
        >
          Next page
        </button>
      </div>
      <ul>
        {records.map((item) => (
          <li key={item.id}>
            <p>
              {item.email} · {item.targetKind} · {item.state} · version {item.version} ·{" "}
              {item.delivery} · expires {item.expiresAt}
            </p>
            <button
              type="button"
              disabled={busy || locked || !item.manageable}
              onClick={() => setSelected(item)}
            >
              Select exact lifecycle
            </button>
          </li>
        ))}
      </ul>
      <button type="button" disabled={!enabled || busy} onClick={() => void perform("factors")}>
        Load own verified factors
      </button>
      <label>
        Own authenticator
        <select ref={factor} disabled={!enabled || busy}>
          <option value="">Select own factor</option>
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
          disabled={!enabled || busy || locked}
        />
      </label>
      <fieldset disabled={!enabled || busy || locked}>
        <legend>Invite exact existing verified identity</legend>
        <label>
          Intended Auth UUID
          <input ref={intended} autoComplete="off" maxLength={36} />
        </label>
        <label>
          Exact normalized verified email
          <input ref={email} type="email" autoComplete="off" maxLength={320} />
        </label>
        <label>
          Target kind
          <select
            value={kind}
            onChange={(event) => {
              setKind(event.target.value as "staff" | "cofounder");
              setSections([]);
            }}
          >
            <option value="staff">Ordinary staff</option>
            <option value="cofounder">Cofounder — permanent owner only</option>
          </select>
        </label>
        {kind === "staff" && (
          <>
            <label>
              Role
              <select
                value={role}
                onChange={(event) => setRole(event.target.value as "editor" | "viewer")}
              >
                <option value="viewer">Viewer</option>
                <option value="editor">Editor</option>
              </select>
            </label>
            <fieldset>
              <legend>Ordinary sections</legend>
              {memberSection.options.map((section) => (
                <label key={section}>
                  <input
                    type="checkbox"
                    checked={sections.includes(section)}
                    onChange={(event) =>
                      setSections(
                        event.target.checked
                          ? [...sections, section]
                          : sections.filter((item) => item !== section),
                      )
                    }
                  />
                  {section}
                </label>
              ))}
            </fieldset>
          </>
        )}
        <button type="button" onClick={create}>
          Create pending invitation — fresh own TOTP
        </button>
      </fieldset>
      {selected && (
        <fieldset disabled={!enabled || busy || locked}>
          <legend>
            Exact invitation {selected.id}, version {selected.version}
          </legend>
          <p>
            Rotation invalidates the older link, keeps intended identity/access unchanged and queues
            a new token. Attempted-unknown delivery cannot be rotated.
          </p>
          <button
            type="button"
            disabled={!selected.deliverable}
            onClick={() =>
              void perform("change", {
                kind: "deliver",
                id: selected.id,
                version: selected.version,
              })
            }
          >
            Authorize and attempt one delivery — fresh own TOTP
          </button>
          <button
            type="button"
            disabled={
              selected.delivery === "attempted_unknown" ||
              ["failed", "bounced", "complained"].includes(selected.delivery)
            }
            onClick={() =>
              void perform("change", { kind: "resend", id: selected.id, version: selected.version })
            }
          >
            Rotate and queue exact invitation — fresh own TOTP
          </button>
          <button
            type="button"
            onClick={() =>
              void perform("change", { kind: "revoke", id: selected.id, version: selected.version })
            }
          >
            Revoke pending invitation — fresh own TOTP
          </button>
        </fieldset>
      )}
      <p>
        No superuser invitation, identity provisioning/merge or arbitrary provider mail relay occurs
        here. Explicit one-shot delivery uses a separate isolated sender; recipient acceptance is
        independent. Genuine intended identities and permission decisions are required; seven
        initial cofounders is not a cap. Expired pending invitations may be explicitly revoked
        before a new invitation is authored.
      </p>
    </section>
  );
}
