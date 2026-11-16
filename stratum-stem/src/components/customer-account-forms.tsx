"use client";

import type { FormEvent } from "react";
import type { CustomerAccount } from "@/lib/customer-contract";
import { CustomerLegalDocuments } from "./customer-legal-documents";

type Props = {
  account: CustomerAccount;
  disabled: boolean;
  serviceClosureEnabled?: boolean;
  baseId: string;
  submit: (command: unknown) => void;
};
const purposeLabels = {
  marketing: "Marketing",
  analytics: "Analytics",
  child_photo: "Child-photo use",
  team_publication: "Team publication",
} as const;
const acceptance = (policy: NonNullable<CustomerAccount["policy"]>) => ({
  termsId: policy.terms.id,
  termsDigest: policy.terms.digest,
  privacyId: policy.privacy.id,
  privacyDigest: policy.privacy.digest,
  policyVersion: policy.version,
  acceptsTerms: true,
  acknowledgesPrivacy: true,
});

/** Form values are drafts only; the server independently derives ownership and eligibility.
 * @param serviceClosureEnabled Default-off reviewed presentation; closing requires a fresh active native snapshot.
 * Missing lifecycle data never enables closure. Native closure retains rights and does not erase financial evidence.
 */
export function CustomerAccountForms({
  account,
  disabled,
  serviceClosureEnabled = false,
  baseId,
  submit,
}: Props) {
  const { customer, policy } = account;
  const servicesClosed = customer?.serviceAccess === "closed";
  const send = (event: FormEvent<HTMLFormElement>, build: (data: FormData) => unknown) => {
    event.preventDefault();
    if (disabled || document.visibilityState !== "visible") return;
    submit(build(new FormData(event.currentTarget)));
  };
  const requiredAcceptance = (
    <>
      <label className="customer-check">
        <input type="checkbox" name="acceptsTerms" required /> I accept the displayed applicable
        terms.
      </label>
      <label className="customer-check">
        <input type="checkbox" name="acknowledgesPrivacy" required /> I acknowledge the displayed
        privacy notice. This is not optional-purpose consent.
      </label>
    </>
  );
  return (
    <div className="customer-forms">
      {policy ? (
        <CustomerLegalDocuments policy={policy} baseId={baseId} />
      ) : (
        <p className="auth-status">
          No applicable approved legal policy is available. Onboarding, required-terms acceptance
          and new optional grants are unavailable. Existing customers may still correct their
          profile, submit support/data-rights requests and withdraw recorded consent.
        </p>
      )}
      {!customer ? (
        <section aria-labelledby={`${baseId}-onboard`}>
          <h4 id={`${baseId}-onboard`}>Identity only — customer onboarding is not complete</h4>
          <p>
            The server did not return an owned customer account. Authentication alone grants no
            staff access, enrollment, payment confirmation or ownership of earlier inquiries.
          </p>
          <p>
            Adult declaration and account type do not prove eligibility. The server additionally
            requires independent, current reviewed age/guardian eligibility evidence. This form
            cannot supply or bypass that evidence; a child/guardian flow is not available here.
          </p>
          {policy && (
            <form
              onSubmit={(event) =>
                send(event, (data) => ({
                  kind: "onboard",
                  fullName: data.get("fullName"),
                  accountType: data.get("accountType"),
                  companyName:
                    data.get("accountType") === "client"
                      ? String(data.get("companyName") ?? "").trim() || null
                      : null,
                  ...acceptance(policy),
                  acceptsTerms: data.get("acceptsTerms") === "on",
                  acknowledgesPrivacy: data.get("acknowledgesPrivacy") === "on",
                  declaresAdult: data.get("declaresAdult") === "on",
                  marketing: data.get("marketing") === "on",
                  analytics: data.get("analytics") === "on",
                }))
              }
            >
              <fieldset disabled={disabled}>
                <legend>Complete customer details</legend>
                <label htmlFor={`${baseId}-name`}>Full name</label>
                <input
                  id={`${baseId}-name`}
                  name="fullName"
                  maxLength={120}
                  required
                  autoComplete="off"
                />
                <label htmlFor={`${baseId}-type`}>Account type</label>
                <select id={`${baseId}-type`} name="accountType" defaultValue="parent">
                  <option value="parent">Parent</option>
                  <option value="student">Student</option>
                  <option value="client">Client</option>
                </select>
                <label htmlFor={`${baseId}-company`}>
                  Company name (optional; used only for a client account)
                </label>
                <input
                  id={`${baseId}-company`}
                  name="companyName"
                  maxLength={160}
                  autoComplete="off"
                />
                {requiredAcceptance}
                <label className="customer-check">
                  <input type="checkbox" name="declaresAdult" required /> I declare that I am an
                  adult. Independent server eligibility review is still required.
                </label>
                <label className="customer-check">
                  <input type="checkbox" name="marketing" /> Separately grant marketing consent
                  under the displayed notice (optional).
                </label>
                <label className="customer-check">
                  <input type="checkbox" name="analytics" /> Separately grant analytics consent
                  under the displayed notice (optional).
                </label>
                <button className="button button-primary" type="submit">
                  Submit customer onboarding
                </button>
              </fieldset>
            </form>
          )}
        </section>
      ) : (
        <>
          <section aria-labelledby={`${baseId}-profile`}>
            <h4 id={`${baseId}-profile`}>Owned customer profile</h4>
            <dl>
              <dt>Full name</dt>
              <dd>{customer.fullName}</dd>
              <dt>Verified email (not editable here)</dt>
              <dd>{customer.email}</dd>
              <dt>Account type</dt>
              <dd>{customer.accountType}</dd>
              {customer.companyName && (
                <>
                  <dt>Company</dt>
                  <dd>{customer.companyName}</dd>
                </>
              )}
              <dt>Profile version</dt>
              <dd>{customer.version}</dd>
              <dt>Required terms</dt>
              <dd>
                {customer.termsCurrent
                  ? "Current at this read"
                  : "Reacceptance required; new optional grants are blocked"}
              </dd>
            </dl>
            {customer.serviceAccess && <p>Customer service access: {customer.serviceAccess}.</p>}
            {servicesClosed && (
              <p>
                Customer services are closed. You can still read your owned records, withdraw
                recorded consent and make data-rights requests. Staff reviews deletion and lawful
                retention separately.
              </p>
            )}
            <form
              onSubmit={(event) =>
                send(event, (data) => ({
                  kind: "profile",
                  expectedVersion: customer.version,
                  fullName: data.get("fullName"),
                  companyName:
                    customer.accountType === "client"
                      ? String(data.get("companyName") ?? "").trim() || null
                      : null,
                }))
              }
            >
              <fieldset disabled={disabled || servicesClosed}>
                <legend>Correct necessary profile details</legend>
                <label htmlFor={`${baseId}-correct-name`}>Replacement full name</label>
                <input
                  id={`${baseId}-correct-name`}
                  name="fullName"
                  maxLength={120}
                  required
                  autoComplete="off"
                />
                {customer.accountType === "client" && (
                  <>
                    <label htmlFor={`${baseId}-correct-company`}>
                      Replacement company (leave empty to clear)
                    </label>
                    <input
                      id={`${baseId}-correct-company`}
                      name="companyName"
                      maxLength={160}
                      autoComplete="off"
                    />
                  </>
                )}
                <p>
                  Only these fields change. Email, account type, identity, consent history and test
                  classification are not editable. The server compares the displayed version; a
                  conflict requires a new explicit read.
                </p>
                <button className="button button-outline" type="submit">
                  Submit profile correction
                </button>
              </fieldset>
            </form>
          </section>
          {!servicesClosed && !customer.termsCurrent && policy && (
            <form
              onSubmit={(event) =>
                send(event, (data) => ({
                  kind: "accept_terms",
                  ...acceptance(policy),
                  acceptsTerms: data.get("acceptsTerms") === "on",
                  acknowledgesPrivacy: data.get("acknowledgesPrivacy") === "on",
                }))
              }
            >
              <fieldset disabled={disabled}>
                <legend>Accept the current required documents</legend>
                {requiredAcceptance}
                <button className="button button-outline" type="submit">
                  Submit required-terms acceptance
                </button>
              </fieldset>
            </form>
          )}
          <section aria-labelledby={`${baseId}-consents`}>
            <h4 id={`${baseId}-consents`}>Independent optional permissions</h4>
            <p>
              No grant is inferred from signing in or required-terms acceptance. These are recorded
              permissions, not proof that any analytics or media provider is active. Child-photo and
              team-publication grants require their separate reviewed workflows and cannot be
              granted here.
            </p>
            {account.consents.length === 0 && <p>No consent events were returned.</p>}
            {account.consents.map((consent) => (
              <div key={consent.purpose}>
                <p>
                  {purposeLabels[consent.purpose]}: {consent.granted ? "granted" : "withdrawn"} ·
                  recorded notice {consent.noticeVersion}
                </p>
                {consent.granted && (
                  <button
                    className="button button-outline"
                    type="button"
                    disabled={disabled}
                    onClick={() =>
                      submit({
                        kind: "consent",
                        purpose: consent.purpose,
                        noticeVersion: consent.noticeVersion,
                        granted: false,
                      })
                    }
                  >
                    Withdraw {purposeLabels[consent.purpose].toLowerCase()} consent
                  </button>
                )}
              </div>
            ))}
            {!servicesClosed &&
              policy &&
              customer.termsCurrent &&
              (["marketing", "analytics"] as const).map((purpose) => {
                if (
                  account.consents.some((consent) => consent.purpose === purpose && consent.granted)
                )
                  return null;
                return (
                  <form
                    key={purpose}
                    onSubmit={(event) =>
                      send(event, (data) => ({
                        kind: "consent",
                        purpose,
                        noticeVersion: policy.consentNoticeVersion,
                        granted: data.get("grant") === "on",
                      }))
                    }
                  >
                    <fieldset disabled={disabled}>
                      <legend>{purposeLabels[purpose]} consent (optional)</legend>
                      <label className="customer-check">
                        <input type="checkbox" name="grant" required /> I separately grant{" "}
                        {purposeLabels[purpose].toLowerCase()} consent under notice{" "}
                        {policy.consentNoticeVersion}.
                      </label>
                      <button className="button button-outline" type="submit">
                        Submit {purposeLabels[purpose].toLowerCase()} grant
                      </button>
                    </fieldset>
                  </form>
                );
              })}
          </section>
          <CustomerRequestForm
            kind="support"
            disabled={disabled || servicesClosed}
            baseId={baseId}
            send={send}
          />
          <CustomerRequestForm kind="rights" disabled={disabled} baseId={baseId} send={send} />
          {!servicesClosed && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (
                  disabled ||
                  !serviceClosureEnabled ||
                  customer.serviceAccess !== "active" ||
                  document.visibilityState !== "visible" ||
                  new FormData(event.currentTarget).get("confirmClosure") !== "on" ||
                  !window.confirm(
                    "Close customer service access now and submit a deletion request for staff review? Billing history and your data-rights access remain. Existing checkout links or transfers are not cancelled or refunded by closure.",
                  )
                )
                  return;
                submit({
                  kind: "rights",
                  requestType: "delete",
                  closeServices: true,
                  expectedVersion: customer.version,
                  message:
                    "Please close my customer service access and review deletion of my retained personal data.",
                });
              }}
            >
              <fieldset
                disabled={disabled || !serviceClosureEnabled || customer.serviceAccess !== "active"}
              >
                <legend>Close customer services</legend>
                <p>
                  Closure stops customer service access and new agreements immediately when saved.
                  Deletion requires staff review; billing and audit history remain. Existing
                  transfers or checkout links need separate review. Closing customer services
                  preserves any separate staff membership.
                </p>
                <label className="customer-check">
                  <input type="checkbox" name="confirmClosure" required /> I want to close customer
                  services and request deletion review.
                </label>
                <button className="button button-danger" type="submit">
                  Close services and request deletion review
                </button>
              </fieldset>
              {(!serviceClosureEnabled || customer.serviceAccess === undefined) && (
                <p>
                  Service closure setup is unavailable. You can still submit a data-rights request
                  above.
                </p>
              )}
            </form>
          )}
          <section aria-labelledby={`${baseId}-history`}>
            <h4 id={`${baseId}-history`}>Minimized owned request histories</h4>
            <p>
              Up to 30 recent summaries of each type; not a complete history. Messages and contacts
              are not returned. Historical inquiries are not linked by matching email. A status or
              request receipt is not a delivered export or completed deletion of all records.
            </p>
            <h5>Support</h5>
            {account.reports.length === 0 ? (
              <p>No support summaries returned.</p>
            ) : (
              <ul>
                {account.reports.map((report) => (
                  <li key={report.id}>
                    {report.category} · {report.status.replaceAll("_", " ")} ·{" "}
                    <time dateTime={report.createdAt}>{report.createdAt}</time>
                  </li>
                ))}
              </ul>
            )}
            <h5>Data rights</h5>
            {account.rights.length === 0 ? (
              <p>No data-rights summaries returned.</p>
            ) : (
              <ul>
                {account.rights.map((request) => (
                  <li key={request.id}>
                    {request.requestType} · {request.status} ·{" "}
                    <time dateTime={request.createdAt}>{request.createdAt}</time>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}

type Send = (event: FormEvent<HTMLFormElement>, build: (data: FormData) => unknown) => void;
function CustomerRequestForm({
  kind,
  disabled,
  baseId,
  send,
}: {
  kind: "support" | "rights";
  disabled: boolean;
  baseId: string;
  send: Send;
}) {
  const options: ReadonlyArray<{ value: string; label: string }> =
    kind === "support"
      ? [
          { value: "account", label: "Account" },
          { value: "service", label: "Service" },
          { value: "billing", label: "Billing" },
          { value: "privacy", label: "Privacy" },
          { value: "other", label: "Other" },
        ]
      : [
          { value: "access", label: "Access" },
          { value: "correction", label: "Correction" },
          { value: "export", label: "Export request" },
          { value: "delete", label: "Deletion request" },
        ];
  const heading =
    kind === "support" ? "Submit owned support request" : "Submit owned data-rights request";
  return (
    <form
      onSubmit={(event) =>
        send(event, (data) => ({
          kind,
          [kind === "support" ? "category" : "requestType"]: data.get("type"),
          message: data.get("message"),
        }))
      }
    >
      <fieldset disabled={disabled}>
        <legend>{heading}</legend>
        <label htmlFor={`${baseId}-${kind}-type`}>Request type</label>
        <select id={`${baseId}-${kind}-type`} name="type">
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <label htmlFor={`${baseId}-${kind}-message`}>
          Message (10–4,000 characters; one line, no control characters)
        </label>
        <input
          id={`${baseId}-${kind}-message`}
          name="message"
          minLength={10}
          maxLength={4000}
          required
          autoComplete="off"
          aria-describedby={`${baseId}-${kind}-help`}
        />
        <p id={`${baseId}-${kind}-help`}>
          Do not include passwords, tokens, payment codes, children&apos;s private details or
          unnecessary sensitive information. The encoded request has an additional byte limit. No
          message is retained on this page after dispatch.
        </p>
        {kind === "rights" && (
          <p>
            This submits a request for review, not automatic export or deletion. Verified ownership,
            reviewed policy and lawful retention/holds are still required.
          </p>
        )}
        <button className="button button-outline" type="submit">
          {heading}
        </button>
      </fieldset>
    </form>
  );
}
