"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { invalidateGeneration } from "@/lib/invalidate-generation";
import { z } from "zod";
import {
  memberCommand,
  memberRecord,
  memberReply,
  memberSection,
  type MemberCommand,
} from "@/lib/member-contract";
import { staffBoundedJson } from "@/lib/staff-browser-http";
const preparation = z.strictObject({
  state: z.literal("prepared"),
  csrf: z.string().regex(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/),
});
const factorReply = z.strictObject({
  state: z.literal("factors"),
  factors: z.array(z.strictObject({ id: z.string().uuid() })).max(10),
});
type Member = z.infer<typeof memberRecord>;
type Section = z.infer<typeof memberSection>;

/** Explicit paged private member access editor; no mount reads, invitations, profile/publication editing or owner/self changes.
 * @param enabled Reviewed runtime availability only. Native persisted classification/authority overrides manageable presentation.
 * @remarks Exact-version fresh own TOTP and confirmation per change. Hiding clears contacts/drafts/factors/code; unknown writes remain locked.
 */
export function MemberControl({ enabled }: { enabled: boolean }) {
  const [members, setMembers] = useState<Member[]>([]),
    [next, setNext] = useState<string | null>(null);
  const [selected, setSelected] = useState<Member | null>(null),
    [role, setRole] = useState<"editor" | "viewer">("viewer"),
    [sections, setSections] = useState<Section[]>([]);
  const [factors, setFactors] = useState<{ id: string }[]>([]),
    [busy, setBusy] = useState(false),
    [locked, setLocked] = useState(false);
  const [message, setMessage] = useState(
    "No private directory requested. Load a bounded page explicitly.",
  );
  const code = useRef<HTMLInputElement>(null),
    factor = useRef<HTMLSelectElement>(null),
    pending = useRef<AbortController | null>(null);
  const generation = useRef(0),
    mutating = useRef(false),
    uncertain = useRef(false);
  const clear = useCallback(() => {
    setMembers([]);
    setNext(null);
    setSelected(null);
    setRole("viewer");
    setSections([]);
    setFactors([]);
    if (code.current) code.current.value = "";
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
          ? "Interrupted member access change: outcome unknown. Do not repeat it."
          : "Private contacts, access drafts and inputs cleared. Read again explicitly.",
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
  function select(item: Member) {
    if (pending.current || uncertain.current || !item.manageable) return;
    setSelected(item);
    setRole(item.role === "editor" ? "editor" : "viewer");
    setSections(item.sections);
    if (code.current) code.current.value = "";
  }
  async function perform(
    action: "directory" | "factors" | "change",
    command?: MemberCommand,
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
        !selected ||
        !selected.manageable ||
        command.id !== selected.id ||
        command.version !== selected.version ||
        !/^\d{6}$/.test(enteredCode) ||
        !factors.some((item) => item.id === selectedFactor)
      ) {
        setMessage(
          "Select a current manageable member and loaded own factor, then enter fresh six-digit TOTP.",
        );
        return;
      }
      if (
        !window.confirm(
          `${command.kind} this exact member access version? All their old Auth sessions will be durably fenced. Membership identity and lawful history are retained; a new sign-in is required.`,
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
      const ready = await staffBoundedJson("/api/members", { method: "GET" }, controller.signal);
      if (ready.status !== 200) throw new Error("Unavailable.");
      const csrf = preparation.parse(ready.body).csrf;
      if (controller.signal.aborted || current !== generation.current)
        throw new Error("Interrupted.");
      const form = new URLSearchParams({ action, csrf });
      if (action === "directory" && after) form.set("after", after);
      if (command) {
        form.set("command", JSON.stringify(memberCommand.parse(command)));
        form.set("code", enteredCode);
        form.set("factor_id", selectedFactor);
      }
      mutating.current = action === "change";
      attempted = true;
      const response = await staffBoundedJson(
        "/api/members",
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
          "Own verified factors loaded. Every access change needs fresh exact-command TOTP.",
        );
        return;
      }
      const reply = memberReply.parse(response.body);
      if (
        (reply.state === "unknown" && response.status !== 503) ||
        (["directory", "committed"].includes(reply.state) && response.status !== 200) ||
        (reply.state === "denied" && response.status < 400)
      )
        throw new Error("Invalid receipt.");
      if (reply.state === "directory" && action === "directory") {
        if (
          reply.members.some(
            (item, index) =>
              (after !== null && item.id <= after) ||
              (index > 0 && reply.members[index - 1].id >= item.id),
          )
        )
          throw new Error("Invalid member cursor/order.");
        setMembers(reply.members);
        setNext(reply.next);
        setSelected(null);
        setSections([]);
        setRole("viewer");
        setMessage(
          reply.next
            ? "One bounded directory page loaded. More members exist; explicitly request the next page."
            : "Directory page loaded. No remaining page reported. Native authority is rechecked for every change.",
        );
      } else if (
        reply.state === "committed" &&
        action === "change" &&
        command &&
        selected &&
        reply.operation === command.kind &&
        reply.member.id === selected.id &&
        reply.member.version === command.version + 1 &&
        reply.member.kind === selected.kind &&
        (command.kind !== "update" ||
          (reply.member.role === command.role &&
            [...reply.member.sections].sort().join(",") ===
              [...command.sections].sort().join(","))) &&
        (command.kind !== "deactivate" || !reply.member.active) &&
        (command.kind !== "reactivate" || reply.member.active)
      ) {
        setMembers(members.map((item) => (item.id === reply.member.id ? reply.member : item)));
        setSelected(null);
        setSections([]);
        setRole("viewer");
        setMessage(
          "Exact member access change committed with retained history and immediate old-session revocation. No credentials, ownership or public profile was edited.",
        );
      } else if (reply.state === "unknown" && action === "change") {
        uncertain.current = true;
        setLocked(true);
        clear();
        setMessage(
          "Member write outcome unknown. Do not retry; explicit directory reads can show current version/access but never unlock this submission.",
        );
      } else if (reply.state === "denied") {
        clear();
        setMessage(
          "Denied. Current member version, owner/cofounder authority, factor or revocation may have changed. No access change is confirmed.",
        );
      } else throw new Error("Wrong member purpose.");
    } catch {
      if (current !== generation.current) return;
      clear();
      if (action === "change" && attempted) {
        uncertain.current = true;
        setLocked(true);
        setMessage(
          "Member access change unconfirmed. Mutation locked; no automatic retry is permitted.",
        );
      } else setMessage("Private member/factor read unavailable. No access change is confirmed.");
    } finally {
      clearTimeout(timer);
      if (current === generation.current) {
        pending.current = null;
        mutating.current = false;
        setBusy(false);
      }
    }
  }
  function change(kind: "update" | "deactivate" | "reactivate") {
    if (!selected) return;
    const command = memberCommand.parse(
      kind === "update"
        ? { kind, id: selected.id, version: selected.version, role, sections }
        : { kind, id: selected.id, version: selected.version },
    );
    void perform("change", command);
  }
  return (
    <section className="staff-form" aria-label="Private member access" aria-busy={busy}>
      <p role="status" aria-live="polite">
        {message}
      </p>
      {!enabled && (
        <p>
          Member requests disabled pending native SQL, owner authority, exact own-MFA and isolated
          Free runtime reviews.
        </p>
      )}
      <button type="button" disabled={!enabled || busy} onClick={() => void perform("directory")}>
        Load first private member page
      </button>
      <button
        type="button"
        disabled={!enabled || busy || !next}
        onClick={() => void perform("directory", undefined, next)}
      >
        Load next private member page
      </button>
      <ul>
        {members.map((item) => (
          <li key={item.id}>
            <p>
              {item.name || "Unnamed member"} · {item.email} · {item.kind} · {item.role} ·{" "}
              {item.active ? "active" : "inactive"} · version {item.version}
            </p>
            <button
              type="button"
              disabled={busy || locked || !item.manageable}
              onClick={() => select(item)}
            >
              Select access —{" "}
              {item.manageable ? "native recheck required" : "protected/self target"}
            </button>
          </li>
        ))}
      </ul>
      <button type="button" disabled={!enabled || busy} onClick={() => void perform("factors")}>
        Load own verified TOTP factors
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
      {selected && (
        <fieldset disabled={!enabled || busy || locked}>
          <legend>
            Exact member access — {selected.name || selected.id}, version {selected.version}
          </legend>
          <p>
            Persisted kind: {selected.kind}. Only the permanent owner may change another cofounder.
            Owner/self and classification changes are unavailable.
          </p>
          {selected.kind === "staff" && (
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
                <legend>Ordinary staff sections</legend>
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
              <button type="button" onClick={() => change("update")}>
                Commit exact role/section change — fresh own TOTP
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => change(selected.active ? "deactivate" : "reactivate")}
          >
            {selected.active ? "Deactivate" : "Reactivate"} exact member — fresh own TOTP
          </button>
        </fieldset>
      )}
      <p>
        No identity deletion, cofounder demotion/promotion, superuser invitation, public publication
        approval or credentials are changed. Reactivation never reverses prior revocation; a new
        Auth session is required. More than seven members is supported through explicit pagination.
      </p>
    </section>
  );
}
