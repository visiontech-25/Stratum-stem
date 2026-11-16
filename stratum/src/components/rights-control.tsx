"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { invalidateGeneration } from "@/lib/invalidate-generation";
import { z } from "zod";
import {
  rightsReadCommand,
  rightsChangeCommand,
  rightsReply,
  rightsDataScope,
  type RightsReadCommand,
  type RightsChangeCommand,
} from "@/lib/rights-contract";
import { staffBoundedJson } from "@/lib/staff-browser-http";
const preparation = z.strictObject({
  state: z.literal("prepared"),
  csrf: z.string().regex(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/),
});
const factorReply = z.strictObject({
  state: z.literal("factors"),
  factors: z.array(z.strictObject({ id: z.string().uuid() })).max(10),
});
type View = Extract<
  z.infer<typeof rightsReply>,
  { state: "queue" | "record" | "disclosures" | "retention_history" | "redactions" }
>;
type SupportTarget = Extract<z.infer<typeof rightsReply>, { state: "redaction_target" }>;
type DataResult = Extract<z.infer<typeof rightsReply>, { state: "exported" }>;
/** Explicit private rights triage/correction/pages/policy and bounded support-text redaction; no mount read, whole-account deletion or provider operation.
 * @param enabled Isolated reviewed configuration availability; native cofounder authority is checked per request.
 * @param correctionEnabled Separate genuine correction review, not permission for an arbitrary identity/profile change.
 * @param dataPagesEnabled Separate SQL/disclosure and contact/payment privacy/procedure reviews; not contact verification or whole-request fulfillment.
 * @param retentionEnabled Separately reviewed append-only deletion retention/hold procedures; no actual deletion.
 * @param supportRedactionEnabled Separately reviewed atomic resolved non-billing support text redaction; never whole-account deletion.
 * @param accountReleaseEnabled Separate lawful/retention review for exact captured-page release to the native owner's account; not fulfillment.
 * @remarks Hiding/expiry/read-change dispatch clears private presentation/drafts; factor loading clears drafts while retaining only the expiring record/page/target.
 * Unknown attempted changes remain locked even after later reads. Browser cancellation is not rollback.
 */
export function RightsControl({
  enabled,
  correctionEnabled = false,
  dataPagesEnabled = false,
  retentionEnabled = false,
  supportRedactionEnabled = false,
  accountReleaseEnabled = false,
}: {
  enabled: boolean;
  correctionEnabled?: boolean;
  dataPagesEnabled?: boolean;
  retentionEnabled?: boolean;
  supportRedactionEnabled?: boolean;
  accountReleaseEnabled?: boolean;
}) {
  const [supportTarget, setSupportTarget] = useState<SupportTarget | null>(null);
  const [dataResult, setDataResult] = useState<DataResult | null>(null);
  const [view, setView] = useState<View | null>(null),
    [factors, setFactors] = useState<{ id: string }[]>([]);
  const [busy, setBusy] = useState(false),
    [locked, setLocked] = useState(false);
  const [message, setMessage] = useState(
    "No rights requests loaded. Read one bounded queue explicitly.",
  );
  const queueStatus = useRef<HTMLSelectElement>(null),
    assignee = useRef<HTMLInputElement>(null),
    reference = useRef<HTMLInputElement>(null);
  const due = useRef<HTMLInputElement>(null),
    notice = useRef<HTMLTextAreaElement>(null),
    code = useRef<HTMLInputElement>(null);
  const factor = useRef<HTMLSelectElement>(null),
    confirmed = useRef<HTMLInputElement>(null);
  const fullName = useRef<HTMLInputElement>(null),
    companyName = useRef<HTMLInputElement>(null),
    dataScope = useRef<HTMLSelectElement>(null);
  const retentionDue = useRef<HTMLInputElement>(null),
    reportId = useRef<HTMLInputElement>(null),
    lawfulBasis = useRef<HTMLInputElement>(null);
  const privateRegion = useRef<HTMLDivElement>(null),
    pending = useRef<AbortController | null>(null),
    generation = useRef(0);
  const mutating = useRef(false),
    uncertain = useRef(false),
    presentation = useRef<ReturnType<typeof setTimeout> | null>(null),
    expiresAt = useRef(0);
  const clearDraft = useCallback(() => {
    setFactors([]);
    for (const input of [
      assignee,
      reference,
      due,
      notice,
      code,
      fullName,
      companyName,
      retentionDue,
      reportId,
      lawfulBasis,
    ])
      if (input.current) input.current.value = "";
    if (factor.current) factor.current.value = "";
    if (confirmed.current) confirmed.current.checked = false;
  }, []);
  const clear = useCallback(() => {
    if (privateRegion.current) privateRegion.current.hidden = true;
    setView(null);
    setDataResult(null);
    setSupportTarget(null);
    clearDraft();
    expiresAt.current = 0;
    if (presentation.current) clearTimeout(presentation.current);
    presentation.current = null;
  }, [clearDraft]);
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
          ? "Interrupted rights decision: outcome unknown. Do not repeat it."
          : "Private request and drafts cleared. Read explicitly again.",
      );
    };
    const visibility = () => {
      if (document.visibilityState !== "visible") hide();
    };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", hide);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", hide);
      invalidateGeneration(generation);
      if (pending.current && mutating.current) uncertain.current = true;
      pending.current?.abort();
      pending.current = null;
      mutating.current = false;
      clear();
    };
  }, [clear]);
  function show(current: View) {
    setView(current);
    setDataResult(null);
    setSupportTarget(null);
    clearDraft();
    expiresAt.current = Date.now() + 300000;
    if (privateRegion.current) privateRegion.current.hidden = false;
    if (presentation.current) clearTimeout(presentation.current);
    presentation.current = setTimeout(() => {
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
          ? "Rights outcome remains unknown. Do not retry."
          : "Five-minute private request presentation expired. Read explicitly again.",
      );
    }, 300000);
  }
  async function perform(
    read: RightsReadCommand,
    action: "read" | "factors" | "change" = "read",
    command?: RightsChangeCommand,
  ) {
    if (
      !enabled ||
      pending.current ||
      document.visibilityState !== "visible" ||
      (action === "change" && uncertain.current)
    )
      return;
    if (command?.kind === "release_page" && (!dataPagesEnabled || !accountReleaseEnabled)) return;
    if ((read.kind === "disclosures" || command?.kind === "export_page") && !dataPagesEnabled)
      return;
    if (
      (read.kind === "retention_history" ||
        command?.kind === "retention" ||
        command?.kind === "hold") &&
      !retentionEnabled
    )
      return;
    if (
      (read.kind === "redaction_target" ||
        read.kind === "redactions" ||
        command?.kind === "redact_support") &&
      !supportRedactionEnabled
    )
      return;
    if (action !== "read" && expiresAt.current <= Date.now()) {
      clear();
      setMessage("Private request presentation expired. Read explicitly again.");
      return;
    }
    const before = view,
      priorTarget = supportTarget,
      priorData = dataResult,
      capturedExpiry = expiresAt.current,
      enteredCode = code.current?.value ?? "",
      selectedFactor = factor.current?.value ?? "";
    if (code.current) code.current.value = "";
    if (
      action !== "read" &&
      (before?.state !== "record" ||
        read.kind !== "record" ||
        read.id !== before.id ||
        before.status === "completed" ||
        before.status === "declined")
    )
      return;
    if (action === "change") {
      if (
        !command ||
        before?.state !== "record" ||
        command.id !== before.id ||
        command.version !== before.version ||
        confirmed.current?.checked !== true ||
        !/^\d{6}$/.test(enteredCode) ||
        !factors.some((item) => item.id === selectedFactor)
      ) {
        setMessage(
          "Confirm genuine reviewed inputs, exact version and fresh own loaded-factor TOTP.",
        );
        return;
      }
      if (
        command.kind === "correct" &&
        (!correctionEnabled ||
          !before.correctionProfile ||
          before.correctionProfile.version !== command.profileVersion)
      )
        return;
      if (
        command.kind === "release_page" &&
        (before.status !== "reviewing" ||
          !["access", "export"].includes(before.requestType) ||
          !priorData ||
          priorData.record.id !== before.id ||
          priorData.record.version !== before.version ||
          priorData.disclosure.id !== command.disclosureId ||
          priorData.disclosure.pageDigest !== command.pageDigest)
      )
        return;
      if (
        command.kind === "export_page" &&
        (before.status !== "reviewing" || !["access", "export"].includes(before.requestType))
      )
        return;
      if (
        (command.kind === "retention" || command.kind === "hold") &&
        (before.status !== "reviewing" ||
          before.requestType !== "delete" ||
          (before.privacyPolicy?.version ?? 0) !== command.policyVersion)
      )
        return;
      if (
        command.kind === "redact_support" &&
        (!supportRedactionEnabled ||
          before.requestType !== "delete" ||
          before.status !== "reviewing" ||
          priorTarget?.record.id !== before.id ||
          priorTarget.record.version !== before.version ||
          priorTarget.report.id !== command.reportId ||
          priorTarget.report.version !== command.reportVersion ||
          priorTarget.report.redactedAt !== null ||
          priorTarget.report.status !== "resolved" ||
          priorTarget.report.category === "billing" ||
          priorTarget.report.replyCount > 200 ||
          before.privacyPolicy?.version !== command.policyVersion ||
          before.privacyPolicy.legalHold ||
          !before.privacyPolicy.retentionDueAt ||
          Date.parse(before.privacyPolicy.retentionDueAt) > Date.now())
      )
        return;
      if (
        !window.confirm(
          `${command.kind} for rights request ${before.id}, exact version ${before.version}? ${
            command.kind === "correct"
              ? "This changes only reviewed display-profile fields and completes this correction request atomically; Auth identity/legal/payment evidence remain unchanged."
              : command.kind === "release_page"
                ? "This releases only the exact retained reviewed page to the native customer's own account. Genuine lawful disclosure and scope/exception notice are required. No email, complete inventory or request completion."
                : command.kind === "export_page"
                  ? "This displays one bounded same-customer page privately and retains its exact snapshot plus digest. No account release, email or request completion."
                  : command.kind === "redact_support"
                    ? "This irreversibly replaces one resolved non-billing support message and all its reply text with redaction markers, retaining digest and lawful identifiers. Every recorded deletion hold/retention is checked; genuine lawful-exception review is still required. The deletion request remains reviewing; Auth and other records remain unchanged."
                    : command.kind === "retention" || command.kind === "hold"
                      ? "This appends a genuine retention/hold policy decision only. No data is redacted and the deletion request stays reviewing. Retention cannot release a hold."
                      : "This retains a triage decision only; no fulfillment is performed."
          } No deletion or mail is performed.`,
        )
      )
        return;
    }
    const controller = new AbortController(),
      currentGeneration = ++generation.current;
    pending.current = controller;
    mutating.current = false;
    setBusy(true);
    if (action === "factors") clearDraft();
    else clear();
    const timer = setTimeout(() => controller.abort(), 45000);
    let attempted = false;
    try {
      const ready = await staffBoundedJson("/api/rights", { method: "GET" }, controller.signal);
      if (ready.status !== 200) throw new Error("Unavailable.");
      const csrf = preparation.parse(ready.body).csrf;
      if (
        currentGeneration !== generation.current ||
        controller.signal.aborted ||
        document.visibilityState !== "visible" ||
        (action !== "read" && capturedExpiry <= Date.now())
      )
        throw new Error("Interrupted or expired.");
      const form = new URLSearchParams({
        action,
        csrf,
        read: JSON.stringify(rightsReadCommand.parse(read)),
      });
      if (command) {
        form.set("command", JSON.stringify(command));
        form.set("code", enteredCode);
        form.set("factor_id", selectedFactor);
      }
      mutating.current = action === "change";
      attempted = true;
      const response = await staffBoundedJson(
        "/api/rights",
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
          body: form,
        },
        controller.signal,
        1048576,
      );
      if (currentGeneration !== generation.current) return;
      if (controller.signal.aborted || document.visibilityState !== "visible")
        throw new Error("Interrupted.");
      if (action === "factors" && response.status === 200) {
        const loaded = factorReply.parse(response.body).factors;
        if (
          new Set(loaded.map((item) => item.id)).size !== loaded.length ||
          view !== before ||
          !presentation.current ||
          expiresAt.current <= Date.now()
        )
          throw new Error("Invalid factors or expired record.");
        setFactors(loaded);
        setMessage(
          "Own verified factors loaded. Enter genuine reviewed decision inputs; native authority/version remain independent.",
        );
        return;
      }
      const result = rightsReply.parse(response.body);
      if (result.state === "denied" && response.status >= 400) {
        clear();
        setMessage(
          "Denied. Current authority, version or own factor may have changed. No rights change confirmed.",
        );
        return;
      }
      if (result.state === "unknown" && action === "change" && response.status === 503) {
        uncertain.current = true;
        setLocked(true);
        clear();
        setMessage(
          "Rights decision outcome unknown. Do not repeat it; controlled evidence reconciliation is required.",
        );
        return;
      }
      if (response.status !== 200) throw new Error("Invalid status.");
      if (
        action === "read" &&
        (read.kind === "queue"
          ? result.state === "queue" &&
            result.status === read.status &&
            !result.entries.some((row) => row.id === read.after)
          : read.kind === "record"
            ? result.state === "record" &&
              result.id === read.id &&
              !result.entries.some((row) => row.id === read.after)
            : read.kind === "disclosures"
              ? result.state === "disclosures" &&
                result.id === read.id &&
                !result.entries.some((row) => row.id === read.after)
              : read.kind === "retention_history"
                ? result.state === "retention_history" &&
                  result.id === read.id &&
                  !result.entries.some((row) => row.id === read.after)
                : read.kind === "redactions"
                  ? result.state === "redactions" &&
                    result.id === read.id &&
                    !result.entries.some((row) => row.id === read.after)
                  : result.state === "redaction_target" &&
                    result.record.id === read.id &&
                    result.report.id === read.reportId)
      ) {
        if (result.state === "redaction_target") {
          show(result.record);
          setSupportTarget(result);
          setMessage(
            "Same-customer support metadata loaded. No support text disclosed; this read does not authorize redaction or reconcile an unknown write.",
          );
          return;
        }
        if (
          result.state !== "queue" &&
          result.state !== "record" &&
          result.state !== "disclosures" &&
          result.state !== "retention_history" &&
          result.state !== "redactions"
        )
          throw new Error("Wrong view.");
        show(result);
        setMessage(
          uncertain.current
            ? "Bounded read returned. Earlier unknown decision stays locked, not reconciled by reading."
            : "Native bounded rights request returned. No contact or fulfillment authority.",
        );
        return;
      }
      if (
        action === "change" &&
        command?.kind === "redact_support" &&
        before?.state === "record" &&
        priorTarget &&
        result.state === "support_redacted" &&
        result.record.id === before.id &&
        result.record.version === before.version &&
        result.record.requestType === before.requestType &&
        result.record.status === before.status &&
        result.record.assignedTo === before.assignedTo &&
        result.record.createdAt === before.createdAt &&
        result.record.updatedAt === before.updatedAt &&
        result.report.id === command.reportId &&
        result.report.version === command.reportVersion + 1 &&
        result.report.createdAt === priorTarget.report.createdAt &&
        result.report.category === priorTarget.report.category &&
        result.report.replyCount === priorTarget.report.replyCount &&
        Date.parse(result.report.updatedAt) >= Date.parse(priorTarget.report.updatedAt) &&
        result.redaction.policyVersion === command.policyVersion &&
        result.redaction.previousVersion === command.reportVersion &&
        result.redaction.reviewReference === command.reviewReference &&
        result.redaction.lawfulBasisReference === command.lawfulBasisReference
      ) {
        setMessage(
          "Atomic support-text redaction COMMIT acknowledged with immutable digest evidence. That resolved report is frozen; the deletion request stays reviewing. No whole-account deletion, Auth/legal/financial/provider action or mail. Read retained evidence separately.",
        );
        return;
      }
      if (
        action === "change" &&
        (command?.kind === "retention" || command?.kind === "hold") &&
        before?.state === "record" &&
        result.state === "retention_saved" &&
        result.operation === command.kind &&
        result.record.id === before.id &&
        result.record.version === before.version &&
        result.record.requestType === before.requestType &&
        result.record.status === before.status &&
        result.record.assignedTo === before.assignedTo &&
        result.record.createdAt === before.createdAt &&
        result.record.updatedAt === before.updatedAt &&
        (before.privacyPolicy?.version ?? 0) === command.policyVersion &&
        result.policy.version === command.policyVersion + 1 &&
        result.policy.reviewReference === command.reviewReference &&
        (!before.privacyPolicy ||
          Date.parse(result.policy.createdAt) >= Date.parse(before.privacyPolicy.createdAt)) &&
        (command.kind === "retention"
          ? Date.parse(result.policy.retentionDueAt ?? "") === Date.parse(command.dueAt) &&
            result.policy.retentionReference === command.reviewReference &&
            result.policy.legalHold === (before.privacyPolicy?.legalHold ?? false) &&
            result.policy.holdReference === (before.privacyPolicy?.holdReference ?? null)
          : result.policy.legalHold === command.held &&
            result.policy.holdReference === command.reviewReference &&
            result.policy.retentionDueAt === (before.privacyPolicy?.retentionDueAt ?? null) &&
            result.policy.retentionReference === (before.privacyPolicy?.retentionReference ?? null))
      ) {
        setMessage(
          "Exact retention/hold policy COMMIT acknowledged with immutable evidence. Request remains reviewing; no data redacted or deletion fulfilled. Read separately for new policy state.",
        );
        return;
      }
      if (
        action === "change" &&
        command?.kind === "export_page" &&
        before?.state === "record" &&
        result.state === "exported" &&
        result.record.id === before.id &&
        result.record.version === before.version &&
        result.record.requestType === before.requestType &&
        result.record.status === before.status &&
        result.record.assignedTo === before.assignedTo &&
        result.record.createdAt === before.createdAt &&
        result.record.updatedAt === before.updatedAt &&
        result.page.scope === command.scope &&
        result.disclosure.after === command.after &&
        result.disclosure.reviewReference === command.reviewReference &&
        !result.page.entries.some(
          (row) => (row.kind === "profile" || row.kind === "contacts") && row.id !== before.id,
        )
      ) {
        if (capturedExpiry <= Date.now()) {
          clear();
          setMessage(
            "Data-page evidence COMMIT acknowledged, but the captured review presentation expired. No private page redisplayed; do not repeat the capture. Read retained evidence separately.",
          );
          return;
        }
        show(before);
        setDataResult(result);
        setMessage(
          "One authorized local data page returned with COMMIT-acknowledged digest evidence. No file, recipient delivery or request completion. Scope coverage is limited, not a complete account export.",
        );
        return;
      }
      if (
        action === "change" &&
        command?.kind === "release_page" &&
        before?.state === "record" &&
        priorData &&
        result.state === "released" &&
        result.record.id === before.id &&
        result.record.version === before.version &&
        result.record.requestType === before.requestType &&
        result.record.status === before.status &&
        result.record.assignedTo === before.assignedTo &&
        result.record.createdAt === before.createdAt &&
        result.record.updatedAt === before.updatedAt &&
        result.release.disclosureId === command.disclosureId &&
        result.release.pageDigest === command.pageDigest &&
        result.release.notice === command.notice &&
        JSON.stringify(result.page) === JSON.stringify(priorData.page) &&
        JSON.stringify(result.disclosure) === JSON.stringify(priorData.disclosure)
      ) {
        setMessage(
          "Exact retained page release COMMIT acknowledged for the native customer's own account. No email, reading acknowledgement, full inventory or request completion. Read separately; do not repeat the release.",
        );
        return;
      }
      if (
        action === "change" &&
        command?.kind === "correct" &&
        before?.state === "record" &&
        before.correctionProfile &&
        result.state === "corrected" &&
        result.record.id === before.id &&
        result.record.version === before.version + 1 &&
        result.record.requestType === before.requestType &&
        result.record.createdAt === before.createdAt &&
        result.record.assignedTo === before.assignedTo &&
        Date.parse(result.record.updatedAt) >= Date.parse(before.updatedAt) &&
        before.correctionProfile.version === command.profileVersion &&
        result.profile.version === command.profileVersion + 1 &&
        result.profile.accountType === before.correctionProfile.accountType &&
        result.profile.fullName === command.fullName &&
        result.profile.companyName === command.companyName &&
        result.correction.reviewReference === command.reviewReference &&
        result.correction.decisionNotice === command.notice
      ) {
        setMessage(
          "Actual reviewed display-profile correction and request completion COMMIT acknowledged together. Auth identity, legal/consent/payment records unchanged; no export, deletion or mail. Read separately for a new snapshot.",
        );
        return;
      }
      if (
        action === "change" &&
        command &&
        command.kind !== "correct" &&
        command.kind !== "export_page" &&
        command.kind !== "release_page" &&
        command.kind !== "retention" &&
        command.kind !== "hold" &&
        command.kind !== "redact_support" &&
        before?.state === "record" &&
        result.state === "committed" &&
        result.operation === command.kind &&
        result.record.id === before.id &&
        result.record.version === before.version + 1 &&
        result.record.requestType === before.requestType &&
        result.record.createdAt === before.createdAt &&
        Date.parse(result.record.updatedAt) >= Date.parse(before.updatedAt) &&
        result.event.kind === command.kind &&
        result.event.version === result.record.version &&
        result.event.status === result.record.status &&
        result.event.assignedTo === result.record.assignedTo &&
        result.event.createdAt === result.record.updatedAt &&
        (command.kind === "assign"
          ? result.record.assignedTo === command.assignedTo &&
            result.record.status === before.status &&
            result.event.reviewReference === before.reviewReference &&
            result.event.reviewDueAt === before.reviewDueAt &&
            result.event.decisionNotice === before.decisionNotice
          : command.kind === "review"
            ? result.record.status === "reviewing" &&
              result.record.assignedTo === before.assignedTo &&
              result.event.reviewReference === command.reviewReference &&
              Date.parse(result.event.reviewDueAt ?? "") === Date.parse(command.dueAt) &&
              result.event.decisionNotice === null
            : result.record.status === "declined" &&
              result.record.assignedTo === before.assignedTo &&
              result.event.reviewReference === command.reviewReference &&
              result.event.reviewDueAt === before.reviewDueAt &&
              result.event.decisionNotice === command.notice)
      ) {
        setMessage(
          `Exact ${command.kind} triage COMMIT acknowledged with retained event. No rights fulfillment, export, deletion or email occurred. Read separately for a new snapshot.`,
        );
        return;
      }
      throw new Error("Wrong decision receipt.");
    } catch {
      if (currentGeneration !== generation.current) return;
      clear();
      if (action === "change" && attempted) {
        uncertain.current = true;
        setLocked(true);
        setMessage("Rights decision unconfirmed. Mutation locked; cancellation is not rollback.");
      } else setMessage("Rights read or own-factor request unavailable. No change confirmed.");
    } finally {
      clearTimeout(timer);
      if (currentGeneration === generation.current) {
        pending.current = null;
        mutating.current = false;
        setBusy(false);
      }
    }
  }
  function change(
    kind: Exclude<
      RightsChangeCommand["kind"],
      "export_page" | "release_page" | "retention" | "hold" | "redact_support"
    >,
  ) {
    if (view?.state !== "record") return;
    const base = { kind, id: view.id, version: view.version };
    const parsed = rightsChangeCommand.safeParse(
      kind === "assign"
        ? { ...base, assignedTo: assignee.current?.value.trim() || null }
        : kind === "review"
          ? { ...base, reviewReference: reference.current?.value, dueAt: due.current?.value }
          : kind === "correct"
            ? {
                ...base,
                profileVersion: view.correctionProfile?.version,
                reviewReference: reference.current?.value,
                notice: notice.current?.value,
                fullName: fullName.current?.value,
                companyName: companyName.current?.value.trim() || null,
              }
            : { ...base, reviewReference: reference.current?.value, notice: notice.current?.value },
    );
    if (!parsed.success) {
      setMessage(
        "Enter exact bounded genuine review fields. Due time needs explicit ISO offset/Z; no schedule is inferred.",
      );
      return;
    }
    void perform({ kind: "record", id: view.id, after: null }, "change", parsed.data);
  }
  function exportPage(after: string | null) {
    if (
      view?.state !== "record" ||
      !dataPagesEnabled ||
      (after !== null &&
        (!dataResult || dataResult.record.id !== view.id || dataResult.page.next !== after))
    )
      return;
    const parsed = rightsChangeCommand.safeParse({
      kind: "export_page",
      id: view.id,
      version: view.version,
      scope: after === null ? dataScope.current?.value : dataResult?.page.scope,
      after,
      reviewReference: reference.current?.value,
    });
    if (!parsed.success) {
      setMessage(
        "Choose a fixed data scope and enter a distinct genuine page-review reference, then confirm with fresh own TOTP.",
      );
      return;
    }
    void perform({ kind: "record", id: view.id, after: null }, "change", parsed.data);
  }
  function releasePage() {
    if (view?.state !== "record" || !dataResult || !accountReleaseEnabled) return;
    const parsed = rightsChangeCommand.safeParse({
      kind: "release_page",
      id: view.id,
      version: view.version,
      disclosureId: dataResult.disclosure.id,
      pageDigest: dataResult.disclosure.pageDigest,
      reviewReference: reference.current?.value,
      lawfulBasisReference: lawfulBasis.current?.value,
      notice: notice.current?.value,
    });
    if (!parsed.success) {
      setMessage(
        "Review the exact displayed page and enter distinct disclosure/lawful-basis references and an honest scope/exception notice; fresh own TOTP required.",
      );
      return;
    }
    void perform({ kind: "record", id: view.id, after: null }, "change", parsed.data);
  }
  function privacyChange(kind: "retention" | "hold", held?: boolean) {
    if (view?.state !== "record" || !retentionEnabled) return;
    const base = {
      kind,
      id: view.id,
      version: view.version,
      policyVersion: view.privacyPolicy?.version ?? 0,
      reviewReference: reference.current?.value,
    };
    const parsed = rightsChangeCommand.safeParse(
      kind === "retention" ? { ...base, dueAt: retentionDue.current?.value } : { ...base, held },
    );
    if (!parsed.success) {
      setMessage(
        "Enter a genuine distinct review reference and explicit retention instant; no legal schedule is inferred.",
      );
      return;
    }
    void perform({ kind: "record", id: view.id, after: null }, "change", parsed.data);
  }
  function redactSupport() {
    if (view?.state !== "record" || !supportTarget || !supportRedactionEnabled) return;
    const parsed = rightsChangeCommand.safeParse({
      kind: "redact_support",
      id: view.id,
      version: view.version,
      policyVersion: view.privacyPolicy?.version,
      reportId: supportTarget.report.id,
      reportVersion: supportTarget.report.version,
      reviewReference: reference.current?.value,
      lawfulBasisReference: lawfulBasis.current?.value,
    });
    if (!parsed.success) {
      setMessage(
        "Read the exact support target and enter distinct genuine redaction and lawful-exception review references; no approval is inferred.",
      );
      return;
    }
    void perform({ kind: "record", id: view.id, after: null }, "change", parsed.data);
  }
  return (
    <section className="staff-form" aria-label="Private customer rights review" aria-busy={busy}>
      <p role="status" aria-live="polite">
        {message}
      </p>
      {!enabled && (
        <p>
          Requests disabled pending native SQL, enforceable Free isolation, own-MFA and genuine
          rights-triage procedure reviews.
        </p>
      )}
      <label>
        Queue status
        <select ref={queueStatus} disabled={!enabled || busy}>
          <option value="received">Received</option>
          <option value="reviewing">Reviewing</option>
          <option value="declined">Declined</option>
          <option value="completed">Completed — retained read only</option>
        </select>
      </label>
      <button
        type="button"
        disabled={!enabled || busy}
        onClick={() => {
          const parsed = rightsReadCommand.safeParse({
            kind: "queue",
            status: queueStatus.current?.value,
            after: null,
          });
          if (parsed.success) void perform(parsed.data);
        }}
      >
        Read first rights queue page
      </button>
      {view && (
        <div ref={privateRegion}>
          {view.state === "queue" ? (
            <>
              <h2>{view.status} rights requests — one page</h2>
              {view.entries.length === 0 ? (
                <p>No requests returned for this status and cursor.</p>
              ) : (
                <ul>
                  {view.entries.map((row) => (
                    <li key={row.id}>
                      <p>
                        {row.id} · {row.requestType} · Version {row.version} · {row.status} ·
                        Assigned {row.assignedTo ?? "unassigned"}
                      </p>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void perform({ kind: "record", id: row.id, after: null })}
                      >
                        Read exact rights request
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <button
                type="button"
                disabled={busy || !view.next}
                onClick={() => {
                  if (view.next)
                    void perform({ kind: "queue", status: view.status, after: view.next });
                }}
              >
                Read next queue page
              </button>
            </>
          ) : view.state === "disclosures" ? (
            <>
              <h2>Retained digest-only page access evidence</h2>
              <p>
                Request {view.id}, current version {view.version}. These receipts are not raw data
                snapshots or delivery/fulfillment proof.
              </p>
              <ul>
                {view.entries.map((row) => (
                  <li key={row.id}>
                    {row.id} · {row.scope} · {row.rowCount} rows · {row.createdAt}
                    <p>
                      Digest {row.pageDigest} · Genuine review {row.reviewReference} · Request
                      version {row.requestVersion}
                    </p>
                  </li>
                ))}
              </ul>
              <button
                type="button"
                disabled={busy || !view.next}
                onClick={() => {
                  if (view.next)
                    void perform({ kind: "disclosures", id: view.id, after: view.next });
                }}
              >
                Read next access-evidence page
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void perform({ kind: "record", id: view.id, after: null })}
              >
                Read request separately
              </button>
            </>
          ) : view.state === "retention_history" ? (
            <>
              <h2>Retained deletion retention/hold history</h2>
              <p>
                Request {view.id} · Current request version {view.version}. Policy evidence is not
                deletion or provider fulfillment.
              </p>
              <ul>
                {view.entries.map((row) => (
                  <li key={row.id}>
                    Policy version {row.version} · {row.kind} · {row.createdAt}
                    <p>
                      Retention {row.retentionDueAt ?? "not reviewed"} · Hold{" "}
                      {row.legalHold ? "active" : "not active"} · Genuine review{" "}
                      {row.reviewReference}
                    </p>
                  </li>
                ))}
              </ul>
              <button
                type="button"
                disabled={busy || !view.next}
                onClick={() => {
                  if (view.next)
                    void perform({ kind: "retention_history", id: view.id, after: view.next });
                }}
              >
                Read next retention evidence page
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void perform({ kind: "record", id: view.id, after: null })}
              >
                Read request separately
              </button>
            </>
          ) : view.state === "redactions" ? (
            <>
              <h2>Retained support-text redaction evidence</h2>
              <p>
                Request {view.id} · Current request version {view.version}. One report receipt is
                not whole-account deletion or provider/backup erasure.
              </p>
              <ul>
                {view.entries.map((row) => (
                  <li key={row.id}>
                    Report {row.reportId} · Version {row.previousVersion} to {row.version} ·{" "}
                    {row.replyCount} replies · {row.createdAt}
                    <p>
                      Original message digest {row.messageDigest} · Reply inventory digest{" "}
                      {row.repliesDigest}
                    </p>
                    <p>
                      Redaction review {row.reviewReference} · Lawful-exception review{" "}
                      {row.lawfulBasisReference} · Policy version {row.policyVersion}
                    </p>
                  </li>
                ))}
              </ul>
              <button
                type="button"
                disabled={busy || !view.next}
                onClick={() => {
                  if (view.next)
                    void perform({ kind: "redactions", id: view.id, after: view.next });
                }}
              >
                Read next redaction evidence page
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void perform({ kind: "record", id: view.id, after: null })}
              >
                Read request separately
              </button>
            </>
          ) : (
            <>
              <h2>
                Rights request {view.id} — version {view.version}
              </h2>
              <p>
                {view.requestType} · {view.status} · Assigned {view.assignedTo ?? "unassigned"}
              </p>
              <p>{view.message}</p>
              <p>
                Retained private review reference: {view.reviewReference ?? "none"} · Explicit
                review due: {view.reviewDueAt ?? "not reviewed"}
              </p>
              {view.decisionNotice && <p>Retained decision notice: {view.decisionNotice}</p>}
              <ol>
                {view.entries.map((row) => (
                  <li key={row.id}>
                    <p>
                      Version {row.version} · {row.kind} · {row.status} · {row.createdAt}
                    </p>
                    <p>
                      Review: {row.reviewReference ?? "none"} · Due:{" "}
                      {row.reviewDueAt ?? "not reviewed"}
                    </p>
                    {row.decisionNotice && <p>{row.decisionNotice}</p>}
                  </li>
                ))}
              </ol>
              <button
                type="button"
                disabled={busy || !view.next}
                onClick={() => {
                  if (view.next) void perform({ kind: "record", id: view.id, after: view.next });
                }}
              >
                Read next retained event page
              </button>
              {view.correction && (
                <p>
                  Retained actual correction receipt {view.correction.id} · Profile version{" "}
                  {view.correction.profileVersion} · Digest {view.correction.profileDigest}. This
                  records a display-profile change, not export, deletion or external provider
                  completion.
                </p>
              )}
              {view.correctionProfile && (
                <p>
                  Current correction-only display profile version {view.correctionProfile.version}:{" "}
                  {view.correctionProfile.fullName} · Company{" "}
                  {view.correctionProfile.companyName ?? "none"} ·{" "}
                  {view.correctionProfile.accountType}. No email/Auth UUID/contact is disclosed.
                </p>
              )}
              <button
                type="button"
                disabled={busy || !dataPagesEnabled}
                onClick={() => void perform({ kind: "disclosures", id: view.id, after: null })}
              >
                Read retained digest-only data-page evidence
              </button>
              {view.requestType === "delete" && (
                <>
                  <p>
                    Retention policy version {view.privacyPolicy?.version ?? 0} · Due{" "}
                    {view.privacyPolicy?.retentionDueAt ?? "not reviewed"} · Legal hold{" "}
                    {view.privacyPolicy?.legalHold ? "active" : "not active"}. No deletion
                    authorized by presentation.
                  </p>
                  <button
                    type="button"
                    disabled={busy || !retentionEnabled}
                    onClick={() =>
                      void perform({ kind: "retention_history", id: view.id, after: null })
                    }
                  >
                    Read retained retention/hold history
                  </button>
                  <button
                    type="button"
                    disabled={busy || !supportRedactionEnabled}
                    onClick={() => void perform({ kind: "redactions", id: view.id, after: null })}
                  >
                    Read retained support-redaction evidence
                  </button>
                </>
              )}
              {supportTarget && supportTarget.record.id === view.id && (
                <p>
                  Reviewed support target {supportTarget.report.id} · Version{" "}
                  {supportTarget.report.version} · {supportTarget.report.category} ·{" "}
                  {supportTarget.report.status} · {supportTarget.report.replyCount} reply rows ·
                  Redacted {supportTarget.report.redactedAt ?? "not redacted"}. No original text
                  shown. Native checks remain independent.
                </p>
              )}
              {dataResult && dataResult.record.id === view.id && (
                <section aria-label="Private same-customer data page">
                  <h3>{dataResult.page.scope} — one bounded page</h3>
                  <p>
                    No file or email created. Receipt {dataResult.disclosure.id} · Digest{" "}
                    {dataResult.disclosure.pageDigest}. Only this fixed scope, not a complete data
                    inventory.
                  </p>
                  {dataResult.page.scope === "contacts" && (
                    <p>
                      One current stored account email/phone snapshot. Recorded time is the
                      account’s last update, not verification or delivery consent. Review actual
                      contact privacy and retention before account-only release.
                    </p>
                  )}
                  {dataResult.page.scope === "service_closure" && (
                    <p>
                      The native service-closure time, associated owned deletion-request identifier
                      and profile version at closure. An empty snapshot means no closure was
                      recorded at capture. This page does not erase records or complete the deletion
                      review.
                    </p>
                  )}
                  {dataResult.page.scope === "payments" && (
                    <p>
                      At most 30 customer-safe agreements from bounded owned history, ordered by
                      creation. Existing minimal payment/resolution evidence only; no private codes,
                      provider transaction IDs, payer identity or staff reviews. This is not full
                      settlement/refund coverage or a complete financial export.
                    </p>
                  )}
                  <ul>
                    {dataResult.page.entries.map((row) => (
                      <li key={row.id}>
                        <pre className="inquiry-plain-text">{JSON.stringify(row, null, 2)}</pre>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              <fieldset
                disabled={
                  busy || locked || view.status === "completed" || view.status === "declined"
                }
              >
                <legend>Exact reviewed triage, correction or local data page</legend>
                <button
                  type="button"
                  onClick={() =>
                    void perform({ kind: "record", id: view.id, after: null }, "factors")
                  }
                >
                  Load my own verified factors explicitly
                </button>
                <label>
                  Own verified factor
                  <select ref={factor} defaultValue="">
                    <option value="">Choose loaded own factor</option>
                    {factors.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.id}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Fresh own six-digit TOTP
                  <input
                    ref={code}
                    inputMode="numeric"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    autoComplete="off"
                  />
                </label>
                <label>
                  Assignee’s exact current cofounder UUID (empty to unassign)
                  <input ref={assignee} maxLength={36} autoComplete="off" />
                </label>
                <label>
                  Genuine distinct private review reference
                  <input ref={reference} maxLength={200} autoComplete="off" />
                </label>
                <label>
                  Reviewed future due instant with explicit offset/Z
                  <input
                    ref={due}
                    maxLength={64}
                    placeholder="ISO 8601 instant; no default schedule"
                    autoComplete="off"
                  />
                </label>
                <label>
                  Reviewed plain decision notice
                  <textarea ref={notice} minLength={10} maxLength={2000} autoComplete="off" />
                </label>
                {view.correctionProfile && (
                  <>
                    <label>
                      Actual reviewed replacement display name
                      <input ref={fullName} maxLength={120} autoComplete="off" />
                    </label>
                    <label>
                      Actual reviewed replacement company (empty for none)
                      <input
                        ref={companyName}
                        maxLength={160}
                        autoComplete="off"
                        disabled={view.correctionProfile.accountType !== "client"}
                      />
                    </label>
                    {!correctionEnabled && (
                      <p>
                        Actual correction remains disabled pending its separate procedure review.
                      </p>
                    )}
                  </>
                )}
                <p>
                  References must point to actual reviewed evidence, not invented approval. No
                  secrets/child records/payment codes/raw diagnostics. A due instant is a reviewed
                  task deadline, not a statutory schedule or permission to delete.
                </p>
                <label>
                  <input ref={confirmed} type="checkbox" />I confirm genuine reviewed inputs and the
                  exact request/profile version; submit once. Triage alone cannot fulfill a request.
                </label>
                <button type="button" onClick={() => change("assign")}>
                  Commit exact assignment once
                </button>
                <button type="button" onClick={() => change("review")}>
                  Commit reviewed due/reference once
                </button>
                <button
                  type="button"
                  disabled={view.status !== "reviewing"}
                  onClick={() => change("decline")}
                >
                  Commit reviewed decline once
                </button>
                {view.correctionProfile && (
                  <button
                    type="button"
                    disabled={!correctionEnabled}
                    onClick={() => change("correct")}
                  >
                    Commit actual reviewed profile correction and completion once
                  </button>
                )}
                {view.status === "reviewing" && ["access", "export"].includes(view.requestType) && (
                  <>
                    <label>
                      Fixed same-customer data scope
                      <select ref={dataScope} disabled={!dataPagesEnabled} defaultValue="profile">
                        {rightsDataScope.options.map((scope) => (
                          <option key={scope} value={scope}>
                            {scope}
                          </option>
                        ))}
                      </select>
                    </label>
                    {!dataPagesEnabled && (
                      <p>
                        Controlled data pages remain disabled pending SQL/disclosure and the
                        separate stored-contact/customer-safe-payment privacy/procedure reviews.
                      </p>
                    )}
                    <button
                      type="button"
                      disabled={!dataPagesEnabled}
                      onClick={() => exportPage(null)}
                    >
                      Commit access evidence and display first data page once
                    </button>
                    {dataResult && (
                      <>
                        <label>
                          Distinct genuine account-disclosure lawful-basis/exception review
                          <input
                            ref={lawfulBasis}
                            maxLength={200}
                            autoComplete="off"
                            disabled={!accountReleaseEnabled}
                          />
                        </label>
                        <p>
                          Review the exact displayed snapshot, then load own factors and enter a new
                          release reference, lawful-basis reference and honest scope/exception
                          notice. Stored-contact and customer-safe agreement pages require their
                          separate reviews; private financial reviews, complete account/external
                          inventories and whole-request completion are not supplied. Retained
                          snapshots need genuine privacy/retention review.
                        </p>
                        <button
                          type="button"
                          disabled={!accountReleaseEnabled}
                          onClick={releasePage}
                        >
                          Release this exact reviewed page to its owner&apos;s account once
                        </button>
                      </>
                    )}
                    {dataResult?.page.next && (
                      <button
                        type="button"
                        disabled={!dataPagesEnabled}
                        onClick={() => {
                          if (dataResult?.page.next) exportPage(dataResult.page.next);
                        }}
                      >
                        Display next same-scope data page — new reference and fresh own TOTP
                      </button>
                    )}
                  </>
                )}
                {view.status === "reviewing" && view.requestType === "delete" && (
                  <>
                    <label>
                      Genuinely reviewed retention due instant (explicit offset/Z)
                      <input
                        ref={retentionDue}
                        maxLength={64}
                        autoComplete="off"
                        disabled={!retentionEnabled}
                      />
                    </label>
                    {!retentionEnabled && (
                      <p>Retention/hold operations disabled pending genuine procedure review.</p>
                    )}
                    <button
                      type="button"
                      disabled={!retentionEnabled}
                      onClick={() => privacyChange("retention")}
                    >
                      Commit reviewed retention policy once — preserve hold
                    </button>
                    <button
                      type="button"
                      disabled={!retentionEnabled || view.privacyPolicy?.legalHold === true}
                      onClick={() => privacyChange("hold", true)}
                    >
                      Commit genuine lawful hold once
                    </button>
                    <button
                      type="button"
                      disabled={!retentionEnabled || view.privacyPolicy?.legalHold !== true}
                      onClick={() => privacyChange("hold", false)}
                    >
                      Commit separately reviewed hold release once
                    </button>
                    <p>
                      These append policy evidence only; no scheduled sweep, redaction, deletion or
                      completion occurs.
                    </p>
                    <label>
                      Exact same-customer support report UUID
                      <input
                        ref={reportId}
                        maxLength={36}
                        autoComplete="off"
                        disabled={!supportRedactionEnabled}
                      />
                    </label>
                    <button
                      type="button"
                      disabled={!supportRedactionEnabled}
                      onClick={() => {
                        const parsed = rightsReadCommand.safeParse({
                          kind: "redaction_target",
                          id: view.id,
                          reportId: reportId.current?.value,
                        });
                        if (parsed.success) void perform(parsed.data);
                        else
                          setMessage(
                            "Enter an exact report UUID; native same-customer ownership is required.",
                          );
                      }}
                    >
                      Read support target metadata explicitly — no original text
                    </button>
                    <label>
                      Distinct genuine lawful-basis and applicable-exceptions review reference
                      <input
                        ref={lawfulBasis}
                        maxLength={200}
                        autoComplete="off"
                        disabled={!supportRedactionEnabled}
                      />
                    </label>
                    {!supportRedactionEnabled && (
                      <p>
                        Actual support text redaction disabled pending separate
                        SQL/procedure/lawful-exception reviews.
                      </p>
                    )}
                    <button
                      className="button button-danger"
                      type="button"
                      disabled={
                        !supportRedactionEnabled ||
                        !supportTarget ||
                        supportTarget.report.redactedAt !== null ||
                        supportTarget.report.status !== "resolved" ||
                        supportTarget.report.category === "billing" ||
                        supportTarget.report.replyCount > 200 ||
                        !view.privacyPolicy?.retentionDueAt ||
                        view.privacyPolicy.legalHold
                      }
                      onClick={redactSupport}
                    >
                      Redact this resolved non-billing support report and reply text once — fresh
                      own TOTP
                    </button>
                    <p>
                      Native authority requires due reviewed retention and no blocking recorded
                      hold/retention across all this customer’s deletion requests. Genuine review
                      must address applicable unrecorded/external lawful exceptions. At most 200
                      total history rows; no automatic batching. The report freezes, digest/history
                      identifiers remain, and this deletion request is not completed.
                    </p>
                  </>
                )}
              </fieldset>
              <p>
                Completed/declined requests are retained read-only here. Only an actual reviewed
                display-profile correction may complete atomically; access/export/anonymization and
                lawful exceptions remain separate. No status-only completion exists.
              </p>
            </>
          )}
        </div>
      )}
    </section>
  );
}
