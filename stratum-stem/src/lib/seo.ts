import type { Metadata } from "next";
import { landingFaqs } from "@/lib/landing-content";

export const SITE_NAME = "Stratum Stem";
export const SITE_ALTERNATE_NAMES = [
  "Stratum STEM",
  "Stratum Stem Engineering Studio",
  "Stratum Stem Academy",
  "Stratum Engineering & STEM",
] as const;

export const SITE_TITLE = "Stratum Stem — Embedded Hardware, IoT & STEM Academy";
export const SITE_DESCRIPTION =
  "Custom PCB design, embedded ESP32 & STM32 firmware, secure IoT telemetry, industrial automation, and hands-on STEM courses for teams, schools, and builders.";

export const SITE_KEYWORDS = [
  "Stratum Stem",
  "Stratum STEM",
  "Stratum Engineering Studio",
  "Stratum Academy",
  "custom PCB design",
  "embedded firmware engineering",
  "ESP32 development",
  "STM32 firmware",
  "IoT prototyping studio",
  "industrial IoT telemetry",
  "MQTT telemetry dashboards",
  "PLC automation",
  "Modbus and OPC UA integration",
  "hardware prototyping services",
  "hands-on STEM academy",
  "robotics and electronics workshops",
  "school STEM lab programs",
  "microcontroller coding courses",
  "circuit simulations Wokwi",
  "electronics engineering studio",
] as const;

export function resolveSiteOrigin(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const candidate = env.NEXT_PUBLIC_APP_ORIGIN ?? env.APP_URL ?? "";
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.origin;
    }
  } catch {
    /* Fall back cleanly during static/preview evaluation. */
  }
  return "http://127.0.0.1:3000";
}

export function isSiteIndexable(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return env.SITE_INDEXABLE === "true";
}

export function isPublicIndexablePath(pathname: string): boolean {
  const blockedPrefixes = [
    "/account",
    "/login",
    "/register",
    "/forgot-password",
    "/reset-password",
    "/auth",
    "/pay",
    "/api",
  ];
  return !blockedPrefixes.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

export function buildPageMetadata({
  title,
  description,
  path,
  keywords = [],
  index = true,
}: {
  title: string;
  description: string;
  path: string;
  keywords?: readonly string[];
  index?: boolean;
}): Metadata {
  const indexable = index && isSiteIndexable();
  const origin = resolveSiteOrigin();
  const canonicalUrl = `${origin}${path === "/" ? "" : path}`;
  return {
    title,
    description,
    keywords: [...SITE_KEYWORDS, ...keywords],
    alternates: { canonical: canonicalUrl },
    openGraph: {
      type: "website",
      siteName: SITE_NAME,
      title,
      description,
      url: canonicalUrl,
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
      title,
      description,
      images: ["/showcase/pcb-hardware.jpg"],
    },
    robots: indexable
      ? { index: true, follow: true }
      : { index: false, follow: false, nocache: true },
  };
}

export function buildOrganizationJsonLd(origin: string) {
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: SITE_NAME,
    alternateName: [...SITE_ALTERNATE_NAMES],
    url: origin,
    logo: `${origin}/brand/stratum-symbol.png`,
    image: `${origin}/showcase/pcb-hardware.jpg`,
    description: SITE_DESCRIPTION,
    knowsAbout: [
      "Custom PCB Design",
      "Embedded Firmware",
      "ESP32",
      "STM32",
      "Industrial IoT",
      "MQTT over TLS",
      "PLC Automation",
      "Modbus",
      "OPC UA",
      "Hands-on STEM Education",
      "Robotics Workshops",
    ],
    hasOfferCatalog: {
      "@type": "OfferCatalog",
      name: "Stratum Stem Services & Academy Programs",
      itemListElement: [
        {
          "@type": "Offer",
          itemOffered: {
            "@type": "Service",
            name: "Engineering Studio",
            description:
              "Custom electronics, multi-layer PCB layout, ESP32/STM32 firmware, secure IoT telemetry pipelines, and PLC/industrial automation prototyping.",
          },
        },
        {
          "@type": "Offer",
          itemOffered: {
            "@type": "EducationalOccupationalProgram",
            name: "Stratum Stem Academy",
            description:
              "Hands-on STEM courses and workshops in electronics foundations, embedded coding, robotics, and connected IoT devices for learners, schools, and universities.",
          },
        },
      ],
    },
  };
}

export function buildWebsiteJsonLd(origin: string) {
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: SITE_NAME,
    alternateName: [...SITE_ALTERNATE_NAMES],
    url: origin,
    description: SITE_DESCRIPTION,
    inLanguage: "en",
  };
}

export function buildFaqJsonLd() {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: landingFaqs.map((item) => ({
      "@type": "Question",
      name: item.question,
      acceptedAnswer: {
        "@type": "Answer",
        text: item.answer,
      },
    })),
  };
}
