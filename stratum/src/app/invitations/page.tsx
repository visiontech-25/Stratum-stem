import { runtimeEnvironment } from "@/lib/runtime-environment";
import { requireStaffPageAdmission } from "@/lib/staff-page-admission";
import { StaffPageUnavailable } from "@/components/staff-page-unavailable";
import { StaffPageNavigation } from "@/components/staff-page-navigation";
import { InvitationControl } from "@/components/invitation-control";
import { readInvitationConfiguration } from "@/lib/invitation-configuration";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = {
  title: "Private staff invitations",
  robots: { index: false, follow: false },
};
/** Protected invitation-authoring shell only; rendering never reads tokens/contacts or sends invitations. */
export default async function InvitationsPage() {
  if (!(await requireStaffPageAdmission())) return <StaffPageUnavailable />;
  return (
    <main id="main" className="page-gutter">
      <h1>Staff invitations</h1>
      <StaffPageNavigation current="/invitations" />
      <p>Cofounders can invite staff. Only the permanent owner can invite another cofounder.</p>
      <InvitationControl enabled={readInvitationConfiguration(runtimeEnvironment()) !== null} />
      <details>
        <summary>How invitations work</summary>
        <p>
          Ask the person to confirm their account first. An authorized operator must verify their
          account ID and confirmed email. Use their existing account if they already have one.
        </p>
        <p>
          Creating an invitation doesn’t send it or grant access. Authorize delivery separately. The
          recipient must accept the one-time link.
        </p>
      </details>
    </main>
  );
}
