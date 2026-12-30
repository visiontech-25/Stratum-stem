import type { Metadata } from "next";
import { headers } from "next/headers";
import { BackButton } from "@/components/back-button";
import { SessionIdle } from "@/components/session-idle";
import "./globals.css";
import { WhatsAppWidget } from "@/components/whatsapp-widget";
import { readPublishedContactSettings } from "@/lib/public-contact-settings-reader";
import { presentedContact } from "@/lib/public-contact-settings-contract";
import { VisitPreferences } from "@/components/visit-preferences";
import { readVisitPresentation } from "@/lib/visit-configuration";
import { StructuredData } from "@/components/structured-data";
import {
  SITE_DESCRIPTION,
  SITE_KEYWORDS,
  SITE_NAME,
  SITE_TITLE,
  buildOrganizationJsonLd,
  buildWebsiteJsonLd,
  isSiteIndexable,
  resolveSiteOrigin,
} from "@/lib/seo";

const origin = resolveSiteOrigin();
const indexable = isSiteIndexable();

export const metadata: Metadata = {
  metadataBase: new URL(origin),
  applicationName: SITE_NAME,
  title: {
    default: SITE_TITLE,
    template: "%s | Stratum Stem",
  },
  description: SITE_DESCRIPTION,
  keywords: [...SITE_KEYWORDS],
  authors: [{ name: SITE_NAME }],
  creator: SITE_NAME,
  publisher: SITE_NAME,
  category: "Engineering & STEM Education",
  alternates: { canonical: "/" },
  openGraph: {
    type: "website",
    siteName: SITE_NAME,
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    url: "/",
    locale: "en_US",
    images: [
      {
        url: "/showcase/pcb-hardware.jpg",
        width: 1280,
        height: 800,
        alt: "Stratum Stem custom STM32 circuit board and hardware engineering bench",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    images: ["/showcase/pcb-hardware.jpg"],
  },
  robots: indexable
    ? { index: true, follow: true }
    : { index: false, follow: false, nocache: true },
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
  const currentOrigin = resolveSiteOrigin();
  return (
    <html lang="en" data-theme="light">
      <body>
        <SessionIdle remaining={Number((await headers()).get("x-app-idle-remaining"))} />
        <StructuredData data={buildOrganizationJsonLd(currentOrigin)} />
        <StructuredData data={buildWebsiteJsonLd(currentOrigin)} />
        <BackButton />
        {children}
        {visits && <VisitPreferences privacyDigest={visits.privacyDigest} />}
        <WhatsAppWidget url={contact.whatsappUrl} enabled={contact.whatsappEnabled} />
      </body>
    </html>
  );
}
