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
import { buildPageMetadata } from "@/lib/seo";

export const metadata: Metadata = buildPageMetadata({
  title: "Contact — Start a Project or STEM Inquiry",
  description:
    "Reach Stratum Stem for custom hardware prototyping, IoT engineering briefs, Academy classes, or workshop visits—no account required.",
  path: "/contact",
  keywords: ["contact Stratum Stem", "hardware project quote", "STEM workshop inquiry"],
});

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

/** Account-free contact page with published channels and protected inquiry intake. */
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
      eyebrow="Contact"
      title="Talk to our team."
      description="Ask about Engineering Studio projects, Academy workshops, or visits—no account required."
    >
      <LandingSection
        id="contact-details"
        eyebrow="Channels"
        title="Direct contact"
        description="Published organization email, phone, location, and WhatsApp channels."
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
                    Chat on WhatsApp <span aria-hidden="true">↗</span>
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
                  <a className="text-link" href={`tel:${contact.phone.replace(/[^+\d]/g, "")}`}>
                    {contact.phone}
                  </a>
                </li>
              )}
              {contact.location && <li>{contact.location}</li>}
            </ul>
            <p className="small-note">
              Please exclude passwords, payment details, and sensitive personal documents.
            </p>
          </div>
        ) : (
          <PublicationNotice
            title={
              publication.state === "unavailable"
                ? "Contact details temporarily unavailable"
                : "Published channels appear here"
            }
          >
            {publication.state === "unavailable"
              ? "The published contact snapshot could not be read right now."
              : "Approved phone, email, WhatsApp, and location details will appear once published in the admin portal."}
          </PublicationNotice>
        )}
        <PublishedOrganisationLinks result={links} />
      </LandingSection>
      <LandingSection
        id="contact-inquiry"
        eyebrow="Inquiry"
        title="Send a message"
        description="Protected by Turnstile verification. Used only to reply to your request."
        tone="soft"
      >
        <InquiryForm access={access} source="contact" />
        <div className="button-row public-actions">
          <a className="button button-primary" href="/studio/brief">
            Discuss a project{" "}
            <span className="btn-arrow" aria-hidden="true">
              ↗
            </span>
          </a>
          <a className="button button-outline" href="/academy/book">
            Request an Academy session
          </a>
          <a className="text-link" href="/privacy">
            Privacy notice
          </a>
        </div>
      </LandingSection>
      <LandingSection
        id="owned-support"
        eyebrow="Existing customers"
        title="Account support & data requests"
        description="Signed-in customers can manage support threads, permissions, and export/deletion requests directly from their dashboard."
      >
        <div className="button-row public-actions">
          <a className="button button-outline" href="/account#customer-operations">
            Open account dashboard
          </a>
          <a className="text-link" href="/login">
            Sign in
          </a>
        </div>
      </LandingSection>
    </PublicPageShell>
  );
}
