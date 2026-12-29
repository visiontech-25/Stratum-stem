"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { invalidateGeneration } from "@/lib/invalidate-generation";
import { z } from "zod";
import {
  profileCommand,
  profileReply,
  ownProfileProjection,
  type ProfileCommand,
} from "@/lib/profile-contract";
import { staffBoundedJson } from "@/lib/staff-browser-http";

type Profile = z.infer<typeof ownProfileProjection>;
const preparation = z.strictObject({
  state: z.literal("prepared"),
  csrf: z.string().regex(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/),
});
const factorReply = z.strictObject({
  state: z.literal("factors"),
  factors: z.array(z.strictObject({ id: z.string().uuid() })).max(10),
});

/** Explicit own-detail or team-review control, never a combined membership/credential editor.
 * @param scope Fixed page scope; own commands omit target identity and team commands omit editable fields.
 * @param enabled Configuration availability only; each POST still checks native admission and exact TOTP.
 * @remarks No mount-time requests, previews or retries. Hidden pages clear details and secrets;
 * attempted changes with lost evidence lock mutations until external reconciliation, not a list refresh.
 */
export function ProfilePortalControl({
  scope,
  enabled,
}: {
  scope: "own" | "team";
  enabled: boolean;
}) {
  const [profiles, setProfiles] = useState<Profile[]>([]),
    [selected, setSelected] = useState<Profile | null>(null);
  const [factors, setFactors] = useState<{ id: string }[]>([]),
    [busy, setBusy] = useState(false),
    [locked, setLocked] = useState(false);
  const [message, setMessage] = useState("No private profile has been requested.");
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
        setMessage("Interrupted change: outcome unknown. Do not repeat it.");
      }
      pending.current?.abort();
      pending.current = null;
      reservation.current = false;
      mutation.current = false;
      setBusy(false);
      setProfiles([]);
      setSelected(null);
      setFactors([]);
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

  async function perform(action: "read" | "factors" | "change", command?: ProfileCommand) {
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
      setMessage("Load your own factors and enter a fresh six-digit TOTP before a change.");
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
    setMessage("Request pending. No save or publication is confirmed.");
    try {
      const endpoint = `/api/profiles/${scope}`;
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
        data.set("command", JSON.stringify(profileCommand.parse(command)));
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
        setMessage("Own verified factors loaded. Use a fresh TOTP for each change.");
        return;
      }
      const reply = profileReply.parse(response.body);
      if (
        ((reply.state === "own" || reply.state === "team" || reply.state === "committed") &&
          response.status !== 200) ||
        (reply.state === "unknown" && response.status !== 503)
      )
        throw new Error("Invalid evidence status.");
      if (reply.state === "own" || reply.state === "team") {
        if (action !== "read" || reply.state !== scope) throw new Error("Wrong profile scope.");
        const items = reply.state === "own" ? [reply.profile] : reply.profiles;
        if (
          new Set(items.map((item) => item.publicId)).size !== items.length ||
          (scope === "team" && items.some((item) => !item.fields.optIn))
        )
          throw new Error("Invalid team feed.");
        setProfiles(items);
        setSelected(scope === "own" ? items[0] : null);
        setMessage(
          reply.state === "team" && reply.truncated
            ? "Partial team list: the first 500 opted-in profiles are shown. Additional profiles exist; paginated review is not implemented."
            : items.length
              ? "Current authorized profiles loaded. Nothing was published by reading."
              : "No active opted-in profiles are available for review.",
        );
      } else if (reply.state === "committed") {
        if (
          !command ||
          !selected ||
          reply.profile.publicId !== selected.publicId ||
          reply.profile.version !== command.version + 1 ||
          ("publicId" in command && command.publicId !== reply.profile.publicId)
        )
          throw new Error("Wrong change receipt.");
        const expectedState =
          command.kind === "save_own"
            ? "draft"
            : command.kind === "approve"
              ? "approved"
              : command.kind === "publish"
                ? "published"
                : "withdrawn";
        if (
          reply.profile.state !== expectedState ||
          (command.kind === "publish") !== reply.profile.published
        )
          throw new Error("Wrong publication evidence.");
        setProfiles((old) =>
          old.map((item) => (item.publicId === reply.profile.publicId ? reply.profile : item)),
        );
        setSelected(reply.profile);
        setMessage(
          `Committed version ${reply.profile.version}: ${reply.profile.state}. ${reply.profile.published ? "Public team projection published." : "No current public profile is published."}`,
        );
      } else if (reply.state === "unknown") {
        uncertain.current = true;
        setLocked(true);
        setMessage(
          "Change outcome unknown. Do not repeat; administrator reconciliation is required.",
        );
      } else
        setMessage(
          "Request denied. No change from this request is confirmed. Check admission, permissions and current version.",
        );
    } catch {
      if (current !== generation.current) return;
      if (action === "change" && attempted) {
        uncertain.current = true;
        setLocked(true);
        setMessage("Change outcome unknown. Cancellation is not rollback; do not retry.");
      } else setMessage("Request unavailable or interrupted. Profile contents are unconfirmed.");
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

  function saveOwn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || scope !== "own" || reservation.current || uncertain.current) return;
    const data = new FormData(event.currentTarget);
    const links = Array.from({ length: 10 }, (_, index) => ({
      label: String(data.get(`linkLabel${index}`) ?? "").trim(),
      url: String(data.get(`linkUrl${index}`) ?? "").trim(),
    })).filter((link) => link.label || link.url);
    const parsed = profileCommand.safeParse({
      kind: "save_own",
      version: selected.version,
      fields: {
        fullName: data.get("fullName"),
        title: data.get("title"),
        bio: data.get("bio"),
        photoUrl: String(data.get("photoUrl") ?? "").trim() || null,
        skills: String(data.get("skills") ?? "")
          .split("\n")
          .map((value) => value.trim())
          .filter(Boolean),
        links,
        optIn: data.get("optIn") === "on",
      },
    });
    if (!parsed.success) {
      clearCode();
      setMessage("Correct the bounded public fields and complete each link label/URL pair.");
      return;
    }
    void perform("change", parsed.data);
  }
  function teamChange(kind: "approve" | "publish" | "withdraw") {
    if (!selected || scope !== "team" || !form.current || reservation.current || uncertain.current)
      return;
    const data = new FormData(form.current);
    const parsed = profileCommand.safeParse({
      kind,
      publicId: selected.publicId,
      version: selected.version,
      position: kind === "publish" ? selected.editorial.position : Number(data.get("position")),
      reviewReference:
        kind === "publish" ? selected.editorial.reviewReference : data.get("reviewReference"),
    });
    if (!parsed.success) {
      clearCode();
      setMessage("A bounded order and private rights/opt-in review reference are required.");
      return;
    }
    if (
      window.confirm(
        `${kind} this exact opted-in profile version for /team#team-publication and /#team?`,
      )
    )
      void perform("change", parsed.data);
  }
  function withdrawOwn() {
    if (
      selected &&
      scope === "own" &&
      window.confirm("Withdraw your opt-in and remove your published team profile?")
    )
      void perform("change", { kind: "withdraw_own", version: selected.version });
  }
  if (!enabled)
    return (
      <section className="portal-paused">
        <h2>
          {scope === "own" ? "Profile editing is not set up" : "Team publication is not set up"}
        </h2>
        <p role="status">
          This site isn’t configured to read or publish team profiles. No records were loaded or
          changed.
        </p>
        <a className="text-link" href="/sessions">
          Open my private account
        </a>
      </section>
    );
  return (
    <section aria-label={scope === "own" ? "Own public details" : "Team publication review"}>
      <p role="status" aria-live="polite">
        {message}
      </p>
      <div className="staff-actions">
        <button type="button" disabled={busy} onClick={() => void perform("read")}>
          {scope === "own" ? "Load my profile" : "Load opted-in team profiles"}
        </button>
        <button type="button" disabled={busy} onClick={() => void perform("factors")}>
          Load my verified TOTP factors
        </button>
      </div>
      {scope === "team" && (
        <ul>
          {profiles.map((profile) => (
            <li key={profile.publicId}>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  clearCode();
                  setSelected(profile);
                }}
              >
                {profile.fields.fullName || "Unnamed opted-in profile"} — version {profile.version},{" "}
                {profile.state}
                {profile.published ? ", published" : ", not published"}
              </button>
            </li>
          ))}
        </ul>
      )}
      {selected && (
        <form
          key={`${selected.publicId}:${selected.version}`}
          ref={form}
          onSubmit={scope === "own" ? saveOwn : (event) => event.preventDefault()}
        >
          <p>
            Destination: <strong>/team#team-publication and /#team</strong>. Version{" "}
            {selected.version}: {selected.state}.{" "}
            {selected.published
              ? "Current public projection exists."
              : "No current public projection."}
          </p>
          <fieldset disabled={busy || locked}>
            <legend>
              {scope === "own"
                ? "My public details and individual opt-in"
                : "Opted-in details — read only"}
            </legend>
            {scope === "own" ? (
              <>
                <label>
                  Public name
                  <input
                    name="fullName"
                    required
                    maxLength={120}
                    defaultValue={selected.fields.fullName}
                  />
                </label>
                <label>
                  Public title
                  <input name="title" maxLength={120} defaultValue={selected.fields.title} />
                </label>
                <label>
                  Plain-text biography
                  <textarea name="bio" maxLength={2000} defaultValue={selected.fields.bio} />
                </label>
                <label>
                  Direct reviewed photo URL
                  <input
                    name="photoUrl"
                    type="url"
                    maxLength={2048}
                    defaultValue={selected.fields.photoUrl ?? ""}
                  />
                </label>
                <label>
                  Skills — one per line, up to 20
                  <textarea
                    name="skills"
                    maxLength={1619}
                    defaultValue={selected.fields.skills.join("\n")}
                  />
                </label>
                <fieldset>
                  <legend>Public professional links — reviewed HTTPS hosts only</legend>
                  {Array.from({ length: 10 }, (_, index) => (
                    <div key={index}>
                      <label>
                        Link {index + 1} label
                        <input
                          name={`linkLabel${index}`}
                          maxLength={60}
                          defaultValue={selected.fields.links[index]?.label ?? ""}
                        />
                      </label>
                      <label>
                        Link {index + 1} URL
                        <input
                          name={`linkUrl${index}`}
                          type="url"
                          maxLength={2048}
                          defaultValue={selected.fields.links[index]?.url ?? ""}
                        />
                      </label>
                    </div>
                  ))}
                </fieldset>
                <label>
                  <input name="optIn" type="checkbox" defaultChecked={selected.fields.optIn} />I opt
                  in to publication of these reviewed public fields on both team destinations.
                </label>
                <p>
                  Saving removes any current publication and creates a draft requiring new approval.
                  Email, private phone, passwords, API keys and access permissions are not profile
                  fields. No photo is loaded here.
                </p>
              </>
            ) : (
              <>
                <h2>{selected.fields.fullName || "Unnamed profile"}</h2>
                <p>{selected.fields.title}</p>
                <p>{selected.fields.bio}</p>
                <ul>
                  {selected.fields.skills.map((skill, index) => (
                    <li key={index}>{skill}</li>
                  ))}
                </ul>
                <p>Photo URL: {selected.fields.photoUrl ?? "No photo supplied"}</p>
                <ul>
                  {selected.fields.links.map((link, index) => (
                    <li key={index}>
                      {link.label}: {link.url}
                    </li>
                  ))}
                </ul>
                <p>
                  The member opted in. Review rights and accuracy; this page cannot edit their
                  fields, opt-in, membership or credentials.
                </p>
                <label>
                  Public order (0–999)
                  <input
                    name="position"
                    type="number"
                    min={0}
                    max={999}
                    required
                    defaultValue={selected.editorial.position}
                  />
                </label>
                <label>
                  Private review reference
                  <input
                    name="reviewReference"
                    required
                    maxLength={200}
                    defaultValue={selected.editorial.reviewReference ?? ""}
                  />
                </label>
                <p>
                  A reference points to a real review; it is not proof of consent by itself. Do not
                  enter private contacts or secret evidence. Publish uses the exact stored approval
                  order and reference, not changed form values.
                </p>
              </>
            )}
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
              {scope === "own" ? (
                <>
                  <button type="submit">Save my draft</button>
                  <button type="button" onClick={withdrawOwn}>
                    Withdraw my opt-in
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={selected.state !== "draft" && selected.state !== "withdrawn"}
                    onClick={() => teamChange("approve")}
                  >
                    Approve exact profile
                  </button>
                  <button
                    type="button"
                    disabled={
                      selected.state !== "approved" || selected.editorial.reviewReference === null
                    }
                    onClick={() => teamChange("publish")}
                  >
                    Publish exact approval
                  </button>
                  <button
                    type="button"
                    disabled={!selected.published}
                    onClick={() => teamChange("withdraw")}
                  >
                    Withdraw publication
                  </button>
                </>
              )}
            </div>
          </fieldset>
        </form>
      )}
      {locked && (
        <p>
          Mutation controls remain locked. Reading again does not reconcile the uncertain request.
        </p>
      )}
    </section>
  );
}
