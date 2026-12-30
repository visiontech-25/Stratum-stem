import type { Metadata } from "next";
import { headers } from "next/headers";
import { BackButton } from "@/components/back-button";
import { SessionIdle } from "@/components/session-idle";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Stratum — Private administration", template: "%s | Stratum" },
  description:
    "Private Stratum Stem administration. Unconfigured requests are disabled; configuration is not verified identity, staff authority or operational readiness.",
  robots: {
    index: false,
    follow: false,
    nocache: true,
    googleBot: { index: false, follow: false, noimageindex: true },
  },
};

export const dynamic = "force-dynamic";

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const remaining = Number((await headers()).get("x-app-idle-remaining"));
  return (
    <html lang="en" data-theme="light">
      <body>
        <SessionIdle remaining={remaining} />
        <BackButton />
        {children}
      </body>
    </html>
  );
}
