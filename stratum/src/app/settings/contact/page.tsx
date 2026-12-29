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
        Fixed organization contact fields only. Current cofounders or site-content members can read;
        writes require current cofounder or site-content editor authority, exact version and fresh
        own TOTP.
      </p>
      <p>
        Each save needs a new genuine review reference. Approval, publication and withdrawal are
        separate explicit operations. Published-only public readers do not import environment
        contacts, expose private review evidence or alter inquiry-confirmation identity
        configuration.
      </p>
      <p>
        Header/footer brand settings, other site sections, settings history/revert and cross-site
        preview remain separate source work. Publication/withdrawal durably enqueue fixed cache
        invalidation; delivery evidence does not prove a visitor refresh, channel ownership or
        response availability.
      </p>
      <ContactSettingsControl
        enabled={readContactRuntimeConfiguration(runtimeEnvironment()) !== null}
      />
    </main>
  );
}
