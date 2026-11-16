import type { PublicLegalResult } from "@/lib/public-legal-contract";

/** Escaped published customer terms/privacy text only, never raw HTML or an acceptance form.
 * @param result Fixed public RPC evidence; empty, disabled and unavailable remain distinct.
 * @param kind Exact destination selector; a privacy document never appears as terms or vice versa.
 */
export function PublishedLegal({
  result,
  kind,
}: {
  result: PublicLegalResult;
  kind: "terms" | "privacy";
}) {
  if (result.state === "disabled")
    return (
      <p role="status">
        Public legal document reads are disabled pending review and configuration. No document
        availability is confirmed.
      </p>
    );
  if (result.state === "unavailable")
    return (
      <p role="status">
        The current document could not be retrieved or validated. This is not evidence that no
        document exists; do not rely on this page for acceptance.
      </p>
    );
  const document = result.documents.find((item) => item.kind === kind);
  if (!document)
    return (
      <p>
        No effective published customer {kind === "terms" ? "terms" : "privacy notice"} document is
        currently available.
      </p>
    );
  return (
    <article
      aria-label={
        kind === "terms" ? "Published customer terms" : "Published customer privacy notice"
      }
      className="customer-legal"
    >
      <h2>{document.title}</h2>
      <p>
        Customer {kind} · Version {document.version}
      </p>
      <p>
        Effective{" "}
        <time dateTime={document.effectiveAt}>{new Date(document.effectiveAt).toISOString()}</time>
      </p>
      <div className="customer-legal-body">{document.body}</div>
      <details>
        <summary>Document integrity identifier</summary>
        <p>Document {document.id}</p>
        <p className="customer-legal-body customer-digest">SHA-256 {document.digest}</p>
      </details>
      <p>
        Reading this document does not accept terms, acknowledge privacy information, give optional
        consent or authorize onboarding. Applicable acceptance uses a separate identity-bound
        account operation.
      </p>
      <p>
        <a className="text-link" href={`/legal/${kind}/history`}>
          Published {kind} version history
        </a>
      </p>
    </article>
  );
}
