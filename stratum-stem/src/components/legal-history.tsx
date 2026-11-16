import type { PublicLegalHistoryResult } from "@/lib/public-legal-contract";

/** Bounded published-version list with explicit navigation; never loads drafts or private acceptance rows.
 * @param kind Exact customer terms/privacy destination.
 * @param result Fixed public history response; unavailable is not interpreted as an empty history.
 */
export function LegalHistory({
  kind,
  result,
}: {
  kind: "terms" | "privacy";
  result: PublicLegalHistoryResult;
}) {
  if (result.state === "disabled")
    return <p role="status">Published document history is disabled pending its separate review.</p>;
  if (result.state === "unavailable")
    return (
      <p role="status">
        Published history could not be retrieved or validated. No history coverage is confirmed.
      </p>
    );
  return (
    <section aria-label="Published customer document history">
      {result.history.documents.length === 0 ? (
        <p>No published versions exist in this history page.</p>
      ) : (
        <ul>
          {result.history.documents.map((document) => (
            <li key={document.id}>
              <a href={`/legal/${kind}/${document.id}`}>
                {document.title} · version {document.version}
              </a>
              <p>
                Effective{" "}
                <time dateTime={document.effectiveAt}>
                  {new Date(document.effectiveAt).toISOString()}
                </time>{" "}
                ·{" "}
                {document.retiredAt === null
                  ? "Not retired"
                  : `Retired ${new Date(document.retiredAt).toISOString()}`}
              </p>
            </li>
          ))}
        </ul>
      )}
      {result.history.nextCursor !== null && (
        <a
          className="text-link"
          href={`/legal/${kind}/history?before=${result.history.nextCursor}`}
        >
          Older published versions
        </a>
      )}
      <p>
        Published customer text only. Retired documents are historical information, not the current
        applicable onboarding terms. No identity or acceptance record is exposed.
      </p>
    </section>
  );
}
