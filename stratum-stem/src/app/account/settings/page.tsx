import type { Metadata } from "next";
import { DocumentLink } from "@/components/document-link";
import { PublicPageShell } from "@/components/public-page-shell";
import { LandingSection } from "@/components/landing-section";
import { AccountDisplayPreferences } from "@/components/account-display-preferences";
import { AccountSettingsLogout } from "@/components/account-logout-control";
import { readAccountRuntimeConfiguration } from "@/lib/account-runtime-configuration";
import { runtimeEnvironment } from "@/lib/runtime-environment";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

export const metadata: Metadata = {
  title: "Account Settings & Policies",
  description:
    "Manage display preferences, account details, security, privacy permissions, billing links, legal policies, and support requests in one place.",
  robots: { index: false, follow: false, nocache: true },
};

const settingsGroups = [
  {
    title: "Account & profile",
    description: "Review your active session, onboarding status, and stored profile details.",
    links: [
      {
        href: "/account",
        label: "Customer account dashboard",
        detail: "Open session status, profile controls, and support actions.",
      },
      {
        href: "/account#customer-operations",
        label: "Profile & onboarding details",
        detail: "Manage your name, contact preferences, and account requests.",
      },
    ],
  },
  {
    title: "Sign-in & security",
    description: "Keep your customer login protected and manage password access.",
    links: [
      {
        href: "/login",
        label: "Sign in",
        detail: "Access your account with email and password or Google when enabled.",
      },
      {
        href: "/forgot-password",
        label: "Reset password",
        detail: "Request a password recovery link if you cannot sign in.",
      },
      {
        href: "/register",
        label: "Create account",
        detail: "Start a new customer account with email confirmation.",
      },
    ],
  },
  {
    title: "Privacy & policies",
    description:
      "Optional marketing, analytics, and youth media permissions remain separate and off by default.",
    links: [
      {
        href: "/terms",
        label: "Customer terms",
        detail: "Read the current versioned terms and plain-language summary.",
      },
      {
        href: "/privacy",
        label: "Privacy notice",
        detail: "Understand what data is stored and how to submit export or deletion requests.",
      },
    ],
  },
  {
    title: "Billing, plans & support",
    description:
      "Review published fees, payment references, or contact the team without signing in.",
    links: [
      {
        href: "/academy/plans",
        label: "Published plans & fees",
        detail: "Compare tuition, workshop schedules, and separate hardware kit policies.",
      },
      {
        href: "/contact#contact-inquiry",
        label: "Direct support inquiry",
        detail: "Send a question or project brief without creating an account.",
      },
    ],
  },
] as const;

/** Unified customer Settings & Policies hub linking every account, privacy, billing, and local display option. */
export default function AccountSettingsPage() {
  let sessionEnabled = false;
  try {
    sessionEnabled = readAccountRuntimeConfiguration(runtimeEnvironment()).state === "enabled";
  } catch {
    // Display and policy settings remain available without account services.
  }
  return (
    <PublicPageShell
      current="/account"
      eyebrow="Settings"
      title="Account settings & policies."
      description="Find every account option, security action, privacy control, legal policy, and display preference in one clear place."
    >
      <LandingSection
        id="sign-out"
        eyebrow="Security"
        title="This browser"
        description="You’re signed out after 15 minutes of inactivity. On a shared device, sign out when you finish."
      >
        <AccountSettingsLogout enabled={sessionEnabled} />
      </LandingSection>
      <LandingSection
        id="display-preferences"
        eyebrow="Reading comfort"
        title="Display preferences"
        description="These preferences apply only in this browser and never affect your account permissions or privacy choices."
      >
        <AccountDisplayPreferences />
      </LandingSection>
      <LandingSection
        id="settings-directory"
        eyebrow="Configuration directory"
        title="All account & policy options"
        description="Select a section below to jump straight to the right page."
        tone="soft"
      >
        <div className="settings-hub-grid">
          {settingsGroups.map((group) => (
            <section className="settings-hub-card" key={group.title}>
              <h3>{group.title}</h3>
              <p className="small-note">{group.description}</p>
              <ul className="settings-hub-links">
                {group.links.map((item) => (
                  <li key={item.href}>
                    <DocumentLink href={item.href}>
                      <span>
                        <strong>{item.label}</strong>
                        <small>{item.detail}</small>
                      </span>
                      <span aria-hidden="true">→</span>
                    </DocumentLink>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </LandingSection>
    </PublicPageShell>
  );
}
