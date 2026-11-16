import type { PublicFaqDestination, PublicFaqResult } from "@/lib/public-faq-contract";

/** Escaped published FAQ text at one exact destination, with honest disabled/unavailable/empty states.
 * @param result Strict server-only public projection, never a draft or private review reference.
 * @param destination Fixed section feed; mismatch fails closed rather than mixing destinations.
 */
export function PublishedFaqs({
  result,
  destination,
}: {
  result: PublicFaqResult;
  destination: PublicFaqDestination;
}) {
  if (result.state === "disabled")
    return <p role="note">Reviewed FAQ publication is not enabled here.</p>;
  if (result.state === "unavailable")
    return <p role="note">Published FAQ availability could not be confirmed.</p>;
  if (result.faqs.some((faq) => faq.fields.destination !== destination))
    return <p role="note">The FAQ destination could not be confirmed.</p>;
  if (result.faqs.length === 0) return <p>No approved FAQs are published at this destination.</p>;
  return (
    <div className="landing-faqs">
      {result.faqs.map((faq) => (
        <details className="landing-faq" key={faq.publicId}>
          <summary>
            {faq.fields.question}
            <span className="faq-indicator" aria-hidden="true">
              +
            </span>
          </summary>
          <p className="customer-legal-body">{faq.fields.answer}</p>
        </details>
      ))}
    </div>
  );
}
