import { readPublishedContactSettings } from "@/lib/public-contact-settings-reader";
import { presentedContact } from "@/lib/public-contact-settings-contract";

/** Server-only footer presentation of the existing published contact snapshot.
 * @returns Enabled published channels or an honest disabled/unavailable/empty notice.
 * @remarks Shares request-only reader memoization with the layout. No environment fallback,
 * private evidence, channel ownership claim or inquiry submission is introduced.
 */
export async function PublishedContactLinks() {
  const publication = await readPublishedContactSettings();
  const contact = presentedContact(publication);
  const whatsappUrl = contact.whatsappEnabled ? contact.whatsappUrl : null;
  const hasContact = Boolean(whatsappUrl || contact.email || contact.phone || contact.location);
  return (
    <div>
      <h3>Contact</h3>
      {hasContact ? (
        <ul className="contact-list">
          {whatsappUrl && (
            <li>
              <a className="text-link" href={whatsappUrl} target="_blank" rel="noopener noreferrer">
                WhatsApp (external service, new tab)
              </a>
            </li>
          )}
          {contact.email && (
            <li>
              <a className="text-link" href={`mailto:${encodeURIComponent(contact.email)}`}>
                {contact.email}
              </a>
            </li>
          )}
          {contact.phone && (
            <li>
              <a className="text-link" href={`tel:${contact.phone.replace(/[ ()-]/g, "")}`}>
                {contact.phone}
              </a>
            </li>
          )}
          {contact.location && <li>{contact.location}</li>}
        </ul>
      ) : (
        <p className="small-note">
          {publication.state === "unavailable"
            ? "Published contact details could not be read. No configured fallback is shown."
            : publication.state === "disabled"
              ? "Published contact presentation is not enabled."
              : "No enabled contact channels are currently published."}
        </p>
      )}
      <p className="small-note">Opening a contact link is not an inquiry receipt or a booking.</p>
    </div>
  );
}
