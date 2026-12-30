import { runtimeEnvironment } from "@/lib/runtime-environment";
import { requireStaffPageAdmission } from "@/lib/staff-page-admission";
import { StaffPageUnavailable } from "@/components/staff-page-unavailable";
import { StaffPageNavigation } from "@/components/staff-page-navigation";
import { ContactSettingsControl } from "@/components/contact-settings-control";
import { readContactRuntimeConfiguration } from "@/lib/contact-settings-runtime-configuration";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = { title: "Contact settings", robots: { index: false, follow: false } };

/** Live admitted contact editor shell; render performs no contact-domain read or mutation. */
export default async function ContactSettingsPage() {
  if (!(await requireStaffPageAdmission())) return <StaffPageUnavailable />;
  return (
    <main id="main" className="page-gutter">
      <h1>Contact settings</h1>
      <StaffPageNavigation current="/settings/contact" />
      <p>
        Manage the email, phone, location and WhatsApp link shown on the customer site. Save a
        draft, then approve and publish it.
      </p>
      <ContactSettingsControl
        enabled={readContactRuntimeConfiguration(runtimeEnvironment()) !== null}
      />
    </main>
  );
}
