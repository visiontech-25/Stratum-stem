import { runtimeEnvironment } from "@/lib/runtime-environment";
import { headers } from "next/headers";
import { InquiryForm } from "@/components/inquiry-form";
import { inquiryPresentation } from "@/lib/inquiry-configuration";
import type { Metadata } from "next";
import { PublicPageShell } from "@/components/public-page-shell";
import { LandingSection, PublicationNotice } from "@/components/landing-section";
import { readPublishedContactSettings } from "@/lib/public-contact-settings-reader";
import { presentedContact } from "@/lib/public-contact-settings-contract";
import { PublishedOrganisationLinks } from "@/components/published-content";
import { readPublishedContent } from "@/lib/public-content-reader";

export const metadata: Metadata = { title: "Contact availability" };

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

/** Account-free contact page; entry fields require reviewed intake presentation and guarded APIs. */
export default async function ContactPage() {
  const access = inquiryPresentation(await headers(), runtimeEnvironment(), "/contact");
  const [publication, links] = await Promise.all([
    readPublishedContactSettings(),
    readPublishedContent("links"),
  ]);
  const contact = presentedContact(publication);
  const whatsappUrl = contact.whatsappEnabled ? contact.whatsappUrl : null;
  const hasContact = Boolean(whatsappUrl || contact.email || contact.phone || contact.location);
  return (
    <PublicPageShell
      current="/contact"
      eyebrow="Questions without an account"
      title="Contact"
      description="Send an inquiry without membership when reviewed intake is available. A reply email and message are required; no files or account credentials are requested."
    >
      <LandingSection
        id="contact-details"
        eyebrow="Reviewed public contact information"
        title="Contact channels"
        description="Only the separately approved and published organization contact snapshot appears here. No legacy environment fallback is used; publication alone does not prove channel ownership or response availability."
      >
        {hasContact ? (
          <div className="public-card">
            <h3>Published channels</h3>
            <ul className="contact-list">
              {whatsappUrl && (
                <li>
                  <a
                    className="text-link"
                    href={whatsappUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Open WhatsApp (external service, new tab)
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
              {contact.location && <li>Supplied location: {contact.location}</li>}
            </ul>
            <p className="small-note">
              External messaging, email and telephone links leave this preview or open another
              application. Opening a link is not evidence of delivery, an inquiry receipt or a
              booked visit. Do not send passwords, sensitive documents or children’s details.
            </p>
          </div>
        ) : (
          <PublicationNotice
            title={
              publication.state === "unavailable"
                ? "Contact publication could not be read"
                : "Contact details are not available"
            }
          >
            {publication.state === "unavailable"
              ? "The published contact snapshot is unavailable. No legacy configured value is substituted; read failure does not prove withdrawal."
              : publication.state === "disabled"
                ? "Reviewed published-contact presentation is disabled. No email address, phone number, location or messaging destination is invented."
                : "The current published snapshot has no usable enabled contact channels or location. No organization contact value is invented."}
          </PublicationNotice>
        )}
        <PublishedOrganisationLinks result={links} />
      </LandingSection>
      <LandingSection
        id="contact-inquiry"
        eyebrow="Account-free inquiry"
        title="Send a question"
        description="Your typed email is a reply contact, not verified identity or ownership of historical messages."
        tone="soft"
      >
        <InquiryForm access={access} source="contact" />
        <div className="button-row public-actions">
          <a className="button button-outline" href="/studio/brief">
            Discuss a project
          </a>
          <a className="text-link" href="/academy/book">
            Request an Academy session
          </a>
          <a className="text-link" href="/privacy">
            Privacy notice availability
          </a>
        </div>
      </LandingSection>
      <LandingSection
        id="owned-support"
        eyebrow="Existing customer account"
        title="Support and account records"
        description="Owned support threads and data-rights requests already have separate account controls; a general inquiry cannot access those records."
      >
        <p>
          Open your account and choose its explicit current-account read before submitting an owned
          support or data-rights request. Separate history controls show only your records when
          configured. Signing in does not attach earlier account-free inquiries by matching email.
        </p>
        <div className="button-row public-actions">
          <a className="button button-outline" href="/account#customer-operations">
            Open owned customer controls
          </a>
          <a className="text-link" href="/login">
            Sign in separately
          </a>
          <a className="text-link" href="#contact-inquiry">
            Ask without an account
          </a>
        </div>
        <p>
          Support submission is not email delivery, payment confirmation, export or deletion
          completion. Opening these links makes no account request.
        </p>
      </LandingSection>
    </PublicPageShell>
  );
}
