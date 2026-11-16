import type { Metadata } from "next";
import "./globals.css";
import { WhatsAppWidget } from "@/components/whatsapp-widget";
import { readPublishedContactSettings } from "@/lib/public-contact-settings-reader";
import { presentedContact } from "@/lib/public-contact-settings-contract";
import { VisitPreferences } from "@/components/visit-preferences";
import { readVisitPresentation } from "@/lib/visit-configuration";

export const metadata: Metadata = {
  title: {
    default: "Stratum Stem — Engineering Studio & Academy preview",
    template: "%s | Stratum Stem",
  },
  description:
    "Explore Stratum Stem’s Engineering Studio and Academy direction. Ask a question when inquiry intake is enabled; browsing does not book a visit, accept terms or enroll you in a course.",
  robots: { index: false, follow: false, nocache: true },
};

// M0 nonce-bearing preview responses are request-rendered and never share-cached.
export const dynamic = "force-dynamic";

/** Request-rendered layout; published contact enables WhatsApp, and separately reviewed privacy enables default-off preferences. */
export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const [contactResult, visits] = await Promise.all([
    readPublishedContactSettings(),
    readVisitPresentation(),
  ]);
  const contact = presentedContact(contactResult);
  return (
    <html lang="en" data-theme="light">
      <body>
        {children}
        {visits && <VisitPreferences privacyDigest={visits.privacyDigest} />}
        <WhatsAppWidget url={contact.whatsappUrl} enabled={contact.whatsappEnabled} />
      </body>
    </html>
  );
}
