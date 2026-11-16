import type { CustomerAccount } from "@/lib/customer-contract";

export function CustomerLegalDocuments({
  policy,
  baseId,
}: {
  policy: NonNullable<CustomerAccount["policy"]>;
  baseId: string;
}) {
  return (
    <section className="customer-legal" aria-labelledby={`${baseId}-legal`}>
      <h4 id={`${baseId}-legal`}>Applicable documents returned by the server</h4>
      <p>
        Policy version: {policy.version}. Read both documents before deciding whether to accept. No
        document is fabricated when approved policy is unavailable.
      </p>
      <p className="customer-legal-body">{policy.notice}</p>
      <p>Independent optional-consent notice version: {policy.consentNoticeVersion}</p>
      {(["terms", "privacy"] as const).map((kind) => {
        const document = policy[kind];
        return (
          <details key={kind}>
            <summary>
              {kind === "terms" ? "Required terms" : "Privacy notice"}: {document.title} ·{" "}
              {document.version}
            </summary>
            <dl>
              <dt>Effective date</dt>
              <dd>
                <time dateTime={document.effectiveAt}>{document.effectiveAt}</time>
              </dd>
              <dt>Immutable document digest</dt>
              <dd className="customer-digest">{document.digest}</dd>
            </dl>
            <div className="customer-legal-body">{document.body}</div>
          </details>
        );
      })}
    </section>
  );
}
