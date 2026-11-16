"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { AccountPresentationBoundary } from "@/lib/account-presentation-boundary";
import { customerCommand } from "@/lib/customer-contract";
import { createCustomerController, type CustomerView } from "@/lib/customer-controller";
import { createSynchronousCleanup } from "@/lib/synchronous-cleanup";
import { CustomerAccountForms } from "./customer-account-forms";
import { useDisplayClock } from "./display-clock";

function message(view: CustomerView): string {
  switch (view.state) {
    case "ready":
      return "No customer records have been requested. Read the owned account explicitly to see available workflows.";
    case "working":
      return `Requesting ${view.operation.replaceAll("_", " ")}. No automatic retry or follow-up read will occur.`;
    case "account":
      return "The server returned a display-only owned snapshot. Every subsequent operation independently verifies current authority.";
    case "history":
      return "One bounded owned history page returned. This is not staff handling, complete export, deletion completion or authority for another request.";
    case "rights_delivery":
      return "One separately reviewed retained page for your own rights request returned. It is not current live data, a complete export or proof that the whole request was fulfilled.";
    case "thread":
      return "One bounded owned support thread returned. Replies are account messages, not email delivery, current permission or data-rights fulfillment.";
    case "cleared":
      return "The previous snapshot and private drafts have been cleared. Restoring this page makes no request.";
    case "expired":
      return "The display snapshot expired and private drafts were cleared. Read explicitly again before making changes.";
    case "signing_out":
      return "Account presentation was cleared for a reserved security operation. Further operations on this page are locked.";
    case "prepare_failed":
      return "Preparation failed before the customer POST was attempted. No mutation is confirmed. No automatic retry occurs.";
    case "validation_failed":
      return "The command could not be prepared because its fields or encoded size were invalid. No customer POST was attempted.";
    case "unavailable":
      return "A usable account reply is unavailable. No successful mutation or usable session is inferred.";
    case "unknown":
      return `The ${view.operation.replaceAll("_", " ")} outcome is unknown; it may have committed. Cancellation is not rollback. Do not resubmit blindly. Further mutations on this page are blocked; an explicit read does not resolve the lost mutation receipt.`;
    case "denied":
      return {
        conflict:
          "The server reported a conflict. Read explicitly again before deciding on a new operation; this request is not retried.",
        session:
          "The server did not accept the current session. No account access or sign-out is inferred.",
        budget:
          "The request was not accepted under current request limits. No automatic retry occurs.",
        validation: "The server did not accept the command. No successful change is claimed.",
        unavailable:
          "The operation is unavailable. No account access or successful change is claimed.",
      }[view.reason];
    case "committed":
      return view.operation === "revoke_all"
        ? "SQL revocation COMMIT was acknowledged. Shared fencing, provider cleanup and cookie-expiry instruction issuance were not acknowledged by this receipt; those outcomes remain unconfirmed. This request will not be repeated."
        : `SQL COMMIT was acknowledged for ${view.operation.replaceAll("_", " ")}. This is not email delivery, export, deletion completion, payment or enrollment. Read explicitly again for a new snapshot.`;
    case "revocation":
      return "SQL revocation COMMIT was acknowledged. The separate cleanup evidence is shown below. This request will not be repeated; cookie instructions do not prove browser application or revocation of every access token.";
  }
}

/** No mount/restore fetching; own history is separately reviewed and snapshots/drafts clear synchronously on dispatch/hiding/expiry.
 * @param historyEnabled Availability of the additional owned-history projection, never permission to another customer's records.
 * @param supportEnabled Availability of exact owned support thread reads/replies; no private staff contact or fulfillment authority.
 * @param rightsHistoryEnabled Availability of reviewed owned rights decision notices; no private review evidence or fulfillment authority.
 * @param rightsDeliveryEnabled Availability of explicit separately reviewed native-owner snapshot delivery; never complete export.
 * @param serviceClosureEnabled Default-off closure presentation availability; closing services retains owned rights access.
 * @remarks Fixed customer-operations fragment is navigation only; it never triggers a read or request.
 */
export function CustomerAccountPanel({
  enabled,
  historyEnabled = false,
  supportEnabled = false,
  rightsHistoryEnabled = false,
  rightsDeliveryEnabled = false,
  serviceClosureEnabled = false,
  boundary,
}: {
  enabled: boolean;
  historyEnabled?: boolean;
  supportEnabled?: boolean;
  rightsHistoryEnabled?: boolean;
  rightsDeliveryEnabled?: boolean;
  serviceClosureEnabled?: boolean;
  boundary: AccountPresentationBoundary;
}) {
  const [view, setView] = useState<CustomerView>({ state: "ready" });
  const [visible, setVisible] = useState(false);
  const now = useDisplayClock();
  const [locked, setLocked] = useState(false);
  const [validation, setValidation] = useState(false);
  const root = useRef<HTMLElement>(null);
  const privateRegion = useRef<HTMLDivElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const [cleanup] = useState(createSynchronousCleanup);
  const [controller] = useState(() => createCustomerController(enabled, setView, cleanup.clear));
  const baseId = `customer-${useId().replace(/[^A-Za-z0-9_-]/g, "_")}`;
  useEffect(() => {
    const unbind = cleanup.bind(() => {
      // No private default values: reset removes user-entered fields and all grants.
      root.current?.querySelectorAll("form").forEach((form) => form.reset());
      if (privateRegion.current) privateRegion.current.hidden = true;
      setValidation(false);
    });
    controller.activate();
    const unsubscribe = boundary.subscribe(() => {
      setLocked(true);
      controller.beginSignOut();
    });
    const hide = () => {
      setVisible(false);
      controller.suspend();
    };
    const visibility = () => {
      if (document.visibilityState !== "visible") hide();
      else {
        controller.resume();
        setVisible(true);
      }
    };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", visibility);
    visibility();
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", visibility);
      unsubscribe();
      controller.deactivate();
      unbind();
    };
  }, [controller, boundary, cleanup]);
  useEffect(() => {
    if (
      visible &&
      document.visibilityState === "visible" &&
      (validation ||
        !["ready", "working", "cleared", "expired", "signing_out"].includes(view.state))
    )
      status.current?.focus();
  }, [view, visible, validation]);
  const submit = (draft: unknown) => {
    if (
      document.visibilityState !== "visible" ||
      boundary.isLocked() ||
      typeof draft !== "object" ||
      draft === null
    )
      return;
    try {
      const command = customerCommand.parse({ ...draft, requestId: crypto.randomUUID() });
      if (!controller.canStart(command.kind)) return;
      setValidation(false);
      void controller.start(command);
    } catch {
      setValidation(true);
    }
  };
  const revoke = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (
      document.visibilityState !== "visible" ||
      !controller.canStart("revoke_all") ||
      boundary.isLocked()
    )
      return;
    if (new FormData(event.currentTarget).get("confirm") !== "on") return;
    try {
      const command = customerCommand.parse({ kind: "revoke_all", requestId: crypto.randomUUID() });
      if (command.kind === "revoke_all")
        void controller.revokeAll(command, () => boundary.reserve("revoke_all"));
    } catch {
      setValidation(true);
    }
  };
  const disabled =
    !enabled || !visible || locked || view.state === "working" || controller.mutationBlocked();
  return (
    <section
      id="customer-operations"
      ref={root}
      className="customer-account"
      aria-labelledby={`${baseId}-title`}
      aria-busy={view.state === "working"}
    >
      <h3 id={`${baseId}-title`}>Owned customer account</h3>
      {!enabled ? (
        <p className="auth-status" role="status">
          Customer operations are unavailable until their separate backend, SQL, ingress,
          legal/safeguarding and revocation prerequisites are reviewed. No account records, legal
          documents or provider results are invented.
        </p>
      ) : (
        <>
          <p
            ref={status}
            id={`${baseId}-status`}
            className="auth-status"
            role="status"
            aria-live="polite"
            aria-atomic="true"
            tabIndex={-1}
          >
            {validation
              ? "The draft is invalid or cannot be prepared. Check required fields and character limits. No customer request was dispatched."
              : message(view)}
          </p>
          <p>
            For owned support or data-rights requests, read your current account explicitly, then
            use its support or data-rights form. Existing thread and decision history use their
            separately reviewed controls. This never links account-free inquiries by matching email.
          </p>
          <p>
            <a className="text-link" href="/login">
              Sign in separately
            </a>{" "}
            if a current-session request is denied.{" "}
            <a className="text-link" href="/contact#contact-inquiry">
              Ask an account-free question
            </a>{" "}
            when intake is enabled; no account or history access is granted by that form.
          </p>
          {controller.mutationBlocked() && view.state !== "unknown" && (
            <p className="auth-status">
              An earlier attempted mutation still has an unknown outcome. A read cannot acknowledge
              its COMMIT; further mutations remain blocked on this page.
            </p>
          )}
          <button
            className="button button-outline"
            type="button"
            disabled={!visible || locked || view.state === "working"}
            aria-describedby={`${baseId}-status`}
            onClick={() => {
              if (document.visibilityState !== "visible" || boundary.isLocked()) return;
              setValidation(false);
              void controller.start({ kind: "read" });
            }}
          >
            Read my current account explicitly
          </button>
          {view.state === "account" && visible && !locked && (
            <div ref={privateRegion}>
              <p>
                Display snapshot expires at{" "}
                <time dateTime={new Date(view.expiresAt).toISOString()}>
                  {new Date(view.expiresAt).toISOString()}
                </time>
                . Leaving, hiding, expiry or any dispatch clears this snapshot and all drafts.
              </p>
              <CustomerAccountForms
                account={view}
                disabled={disabled || !controller.hasFreshSnapshot()}
                serviceClosureEnabled={serviceClosureEnabled}
                baseId={baseId}
                submit={submit}
              />
              {rightsDeliveryEnabled &&
                view.rights
                  .filter(
                    (request) =>
                      request.requestType === "access" || request.requestType === "export",
                  )
                  .map((request) => (
                    <button
                      key={request.id}
                      className="button button-outline"
                      type="button"
                      disabled={!visible || locked}
                      onClick={() => {
                        if (document.visibilityState === "visible" && !boundary.isLocked())
                          void controller.start({
                            kind: "read",
                            rightsDelivery: { id: request.id, after: null },
                          });
                      }}
                    >
                      Read reviewed account delivery for request {request.id}
                    </button>
                  ))}
              {supportEnabled &&
                view.reports.map((report) => (
                  <button
                    key={report.id}
                    className="button button-outline"
                    type="button"
                    disabled={!visible || locked}
                    onClick={() => {
                      if (document.visibilityState === "visible" && !boundary.isLocked())
                        void controller.start({
                          kind: "read",
                          thread: { id: report.id, after: null },
                        });
                    }}
                  >
                    Read my support thread {report.id}
                  </button>
                ))}
            </div>
          )}
          {historyEnabled ? (
            <div className="customer-history-actions" aria-label="Owned history requests">
              <p>
                Request one own history page explicitly. Native ownership supplies the identity; no
                customer UUID can be selected. A history page clears the account snapshot, so
                changing details still requires a separate current account read.
              </p>
              {(["consent", "acceptance", "support", "rights"] as const).map((scope) => (
                <button
                  key={scope}
                  className="button button-outline"
                  type="button"
                  disabled={
                    !visible ||
                    locked ||
                    view.state === "working" ||
                    (scope === "rights" && !rightsHistoryEnabled)
                  }
                  onClick={() => {
                    if (
                      document.visibilityState !== "visible" ||
                      boundary.isLocked() ||
                      (scope === "rights" && !rightsHistoryEnabled)
                    )
                      return;
                    setValidation(false);
                    void controller.start({ kind: "read", history: { scope, after: null } });
                  }}
                >
                  Read my {scope} history — first page
                </button>
              ))}
              {!rightsHistoryEnabled && (
                <p>
                  Owned rights decision history remains unavailable until its separate review gate
                  is approved.
                </p>
              )}
            </div>
          ) : (
            <p>Owned history remains unavailable until its separate review gates are approved.</p>
          )}
          {view.state === "history" && visible && !locked && (
            <div ref={privateRegion}>
              <h4>My {view.scope} history — one page</h4>
              <p>
                Display expires at{" "}
                <time dateTime={new Date(view.expiresAt).toISOString()}>
                  {new Date(view.expiresAt).toISOString()}
                </time>
                . Only this page is shown; hiding, expiry or another request clears it.
              </p>
              {view.entries.length === 0 ? (
                <p>No further owned records reported for this scope and cursor.</p>
              ) : (
                <ol>
                  {view.entries.map((entry) => (
                    <li key={entry.id}>
                      <p>
                        <time dateTime={entry.recordedAt}>{entry.recordedAt}</time> · Record{" "}
                        {entry.id}
                      </p>
                      {entry.kind === "consent" && (
                        <p>
                          {entry.purpose} · {entry.granted ? "Granted" : "Not granted / withdrawn"}{" "}
                          · Notice version {entry.noticeVersion}. This past event does not establish
                          current consent.
                        </p>
                      )}
                      {entry.kind === "acceptance" && (
                        <>
                          <p>
                            {entry.documentKind} · {entry.title} · Version {entry.documentVersion} ·{" "}
                            {entry.acceptanceKind}
                          </p>
                          <p>
                            Recorded document digest: {entry.digest}. Historical acceptance does not
                            establish acknowledgement of the current applicable policy.
                          </p>
                          <a
                            className="text-link"
                            href={`/legal/${entry.documentKind}/${entry.id}`}
                          >
                            Read this recorded customer document
                          </a>
                        </>
                      )}
                      {entry.kind === "support" && (
                        <>
                          <p>
                            {entry.category} · {entry.status.replaceAll("_", " ")} · Version{" "}
                            {entry.version}
                          </p>
                          <p>{entry.message}</p>
                          {supportEnabled && (
                            <button
                              className="button button-outline"
                              type="button"
                              onClick={() => {
                                if (document.visibilityState === "visible" && !boundary.isLocked())
                                  void controller.start({
                                    kind: "read",
                                    thread: { id: entry.id, after: null },
                                  });
                              }}
                            >
                              Read this owned support thread
                            </button>
                          )}
                        </>
                      )}
                      {entry.kind === "rights" && (
                        <>
                          <p>
                            {entry.requestType} · {entry.status} · Version {entry.version}
                          </p>
                          <p>{entry.message}</p>
                          <p>
                            Updated <time dateTime={entry.updatedAt}>{entry.updatedAt}</time>
                          </p>
                          {entry.decisionNotice && (
                            <p>Reviewed decision notice: {entry.decisionNotice}</p>
                          )}
                          {rightsDeliveryEnabled &&
                            (entry.requestType === "access" || entry.requestType === "export") && (
                              <button
                                className="button button-outline"
                                type="button"
                                onClick={() => {
                                  if (
                                    document.visibilityState === "visible" &&
                                    !boundary.isLocked()
                                  )
                                    void controller.start({
                                      kind: "read",
                                      rightsDelivery: { id: entry.id, after: null },
                                    });
                                }}
                              >
                                Read this request&apos;s reviewed account delivery
                              </button>
                            )}
                          <p>
                            Status is a retained request state, not independent proof of
                            export/deletion or provider completion. Private staff assignments/review
                            references are not disclosed.
                          </p>
                        </>
                      )}
                    </li>
                  ))}
                </ol>
              )}
              <button
                className="button button-outline"
                type="button"
                disabled={!historyEnabled || !view.next || view.expiresAt <= now}
                onClick={() => {
                  if (document.visibilityState !== "visible" || boundary.isLocked() || !view.next)
                    return;
                  setValidation(false);
                  void controller.start({
                    kind: "read",
                    history: { scope: view.scope, after: view.next },
                  });
                }}
              >
                Read next owned {view.scope} history page
              </button>
            </div>
          )}
          {view.state === "rights_delivery" && visible && !locked && (
            <div ref={privateRegion}>
              <h4>Reviewed account delivery for request {view.id}</h4>
              <p>
                Only a separately reviewed retained snapshot is shown. It is not current live data,
                a complete account export, a lawful-exception inventory or request completion.
                Email, provider delivery and reading acknowledgements are not involved.
              </p>
              <p>
                Display expires at{" "}
                <time dateTime={new Date(view.expiresAt).toISOString()}>
                  {new Date(view.expiresAt).toISOString()}
                </time>
                . Hiding, expiry or another request clears it.
              </p>
              {view.release && view.page ? (
                <>
                  <p>Reviewed scope notice: {view.release.notice}</p>
                  <p>
                    Release {view.release.id} · Request version {view.release.requestVersion} ·
                    Released{" "}
                    <time dateTime={view.release.releasedAt}>{view.release.releasedAt}</time> ·
                    Scope {view.page.scope}
                  </p>
                  <p>Retained page digest: {view.release.pageDigest}</p>
                  {view.page.scope === "contacts" && (
                    <p>
                      Email and phone are the stored account values captured for review. Their
                      recorded time is the account’s last update, not contact verification; this
                      page does not authorize email delivery.
                    </p>
                  )}
                  {view.page.scope === "service_closure" && (
                    <p>
                      This snapshot contains the recorded service-closure time, associated owned
                      deletion request and profile version at closure. An empty snapshot means no
                      closure was recorded at capture. Staff reviews deletion and lawful retention
                      separately.
                    </p>
                  )}
                  {view.page.scope === "payments" && (
                    <p>
                      These are customer-safe agreement snapshots ordered by agreement creation,
                      including only the already-supported minimal payment/resolution evidence. They
                      are not a bank statement, private billing review or proof of complete
                      provider/refund coverage. A retained receipt preference does not send email.
                    </p>
                  )}
                  {view.page.entries.length === 0 ? (
                    <p>This reviewed snapshot contains no rows for its scope/cursor.</p>
                  ) : (
                    <ul>
                      {view.page.entries.map((row) => (
                        <li key={row.id}>
                          <pre className="inquiry-plain-text">{JSON.stringify(row, null, 2)}</pre>
                        </li>
                      ))}
                    </ul>
                  )}
                  <p>
                    {view.page.next
                      ? "The underlying reviewed scope had further rows; only separately released pages are available here."
                      : "End of this captured scope page; other account/external scopes are not covered."}
                  </p>
                </>
              ) : (
                <p>
                  No released page was returned for this request/cursor. This is not proof that no
                  account data exists or the request was fulfilled.
                </p>
              )}
              <button
                className="button button-outline"
                type="button"
                disabled={!rightsDeliveryEnabled || !view.next || view.expiresAt <= now}
                onClick={() => {
                  if (document.visibilityState === "visible" && !boundary.isLocked() && view.next)
                    void controller.start({
                      kind: "read",
                      rightsDelivery: { id: view.id, after: view.next },
                    });
                }}
              >
                Read next separately released page
              </button>
            </div>
          )}
          {view.state === "thread" && visible && !locked && (
            <div ref={privateRegion}>
              <h4>
                My support report {view.id} — version {view.version}
              </h4>
              <p>
                {view.category} · {view.status.replaceAll("_", " ")} · Updated{" "}
                <time dateTime={view.updatedAt}>{view.updatedAt}</time>
              </p>
              <p>{view.message}</p>
              {view.redactedAt && (
                <p>
                  This resolved report’s support text was redacted after reviewed retention at{" "}
                  <time dateTime={view.redactedAt}>{view.redactedAt}</time>. It cannot receive more
                  replies; retained history identifiers remain. This does not mean your whole
                  account or other records were deleted.
                </p>
              )}
              <p>
                Display expires at{" "}
                <time dateTime={new Date(view.expiresAt).toISOString()}>
                  {new Date(view.expiresAt).toISOString()}
                </time>
                . No staff identity or contact is disclosed.
              </p>
              {view.entries.length === 0 ? (
                <p>No handling events returned for this cursor.</p>
              ) : (
                <ol>
                  {view.entries.map((entry) => (
                    <li key={entry.id}>
                      <p>
                        Version {entry.version} ·{" "}
                        {entry.kind === "reply"
                          ? "Support reply"
                          : entry.kind === "customer_reply"
                            ? "Your reply"
                            : "Handling state"}{" "}
                        · {entry.status.replaceAll("_", " ")} ·{" "}
                        <time dateTime={entry.createdAt}>{entry.createdAt}</time>
                      </p>
                      {entry.text && <p>{entry.text}</p>}
                    </li>
                  ))}
                </ol>
              )}
              <button
                className="button button-outline"
                type="button"
                disabled={!supportEnabled || !view.next || view.expiresAt <= now}
                onClick={() => {
                  if (document.visibilityState === "visible" && !boundary.isLocked() && view.next)
                    void controller.start({
                      kind: "read",
                      thread: { id: view.id, after: view.next },
                    });
                }}
              >
                Read next owned thread page
              </button>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  if (
                    !supportEnabled ||
                    document.visibilityState !== "visible" ||
                    boundary.isLocked()
                  )
                    return;
                  const data = new FormData(event.currentTarget);
                  if (data.get("confirm") !== "on") return;
                  submit({
                    kind: "support",
                    id: view.id,
                    version: view.version,
                    message: data.get("message"),
                  });
                }}
              >
                <fieldset
                  disabled={
                    disabled ||
                    !supportEnabled ||
                    view.status === "resolved" ||
                    view.redactedAt !== null ||
                    view.expiresAt <= now
                  }
                >
                  <legend>Reply only to this owned open report</legend>
                  <p>
                    Plain text only, 10–4000 characters. Do not include secrets, child records,
                    payment codes or raw diagnostics. This is an account message, not email or an
                    export/deletion request.
                  </p>
                  <label htmlFor={`${baseId}-reply`}>Your reply</label>
                  <textarea
                    id={`${baseId}-reply`}
                    name="message"
                    minLength={10}
                    maxLength={4000}
                    autoComplete="off"
                    required
                  />
                  <label className="customer-check">
                    <input name="confirm" type="checkbox" required />
                    Submit once against displayed version {view.version}; no automatic retry.
                  </label>
                  <button className="button button-outline" type="submit">
                    Submit owned support reply once
                  </button>
                </fieldset>
              </form>
              <p>
                A resolved support status is not independent proof of data-rights fulfillment, mail
                delivery or provider completion.
              </p>
            </div>
          )}
          {view.state === "revocation" && (
            <dl className="customer-receipt">
              <dt>Database</dt>
              <dd>SQL COMMIT acknowledged</dd>
              <dt>Shared session fence</dt>
              <dd>
                {view.sharedFence === "acknowledged"
                  ? "Acknowledged by the shared-store operation; deployment durability is a separate prerequisite"
                  : "Unknown — not confirmed"}
              </dd>
              <dt>Provider cleanup</dt>
              <dd>
                {view.provider === "acknowledged"
                  ? "Logout endpoint acknowledged; not proof that all access JWTs are invalidated"
                  : view.provider === "not_attempted"
                    ? "Not attempted"
                    : "Unknown — provider completion is not confirmed"}
              </dd>
              <dt>Cookies</dt>
              <dd>
                Server issued expiry instructions; browser receipt/application is not established by
                this display
              </dd>
            </dl>
          )}
          <form onSubmit={revoke}>
            <fieldset disabled={disabled}>
              <legend>Revoke all account sessions</legend>
              <p>
                Explicit identity-wide SQL denial is separate from shared fencing, provider cleanup
                and cookie expiry. This does not delete customer records, payment/legal/consent
                history or permanent staff membership. Other access tokens may remain usable outside
                participating routes until expiry.
              </p>
              <label className="customer-check">
                <input type="checkbox" name="confirm" required /> Request revoke-all once and clear
                both account panels. I understand this page will not repeat it, even if preparation
                fails or the result is unknown.
              </label>
              <button className="button button-outline" type="submit">
                Request revoke-all once
              </button>
            </fieldset>
          </form>
        </>
      )}
      <p className="notice-footnote">
        Presentation controls are not authorization. No automatic read, retry, navigation, local
        storage or analytics captures these records or drafts. Every server operation independently
        verifies the exact identity, session, ownership and applicable policy.
      </p>
    </section>
  );
}
