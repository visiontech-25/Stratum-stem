import { runtimeEnvironment } from "@/lib/runtime-environment";
import { requireStaffPageAdmission } from "@/lib/staff-page-admission";
import { StaffPageUnavailable } from "@/components/staff-page-unavailable";
import { ProfilePortalControl } from "@/components/profile-portal-control";
import { StaffPageNavigation } from "@/components/staff-page-navigation";
import { readProfileRuntimeConfiguration } from "@/lib/profile-runtime-configuration";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = { title: "My public profile", robots: { index: false, follow: false } };

/** Own public details editor behind live private admission; records remain explicit authorized reads. */
export default async function OwnProfilePage() {
  if (!(await requireStaffPageAdmission())) return <StaffPageUnavailable />;
  return (
    <main id="main" className="page-gutter">
      <h1>My public profile</h1>
      <StaffPageNavigation current="/profile" />
      <p>
        Author only your own public details. Individual opt-in permits review, not automatic
        publication. Saving removes your current publication until the new version is approved and
        published.
      </p>
      <ProfilePortalControl
        scope="own"
        enabled={readProfileRuntimeConfiguration(runtimeEnvironment()) !== null}
      />
    </main>
  );
}
