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
      <h1>Private staff invitations</h1>
      <StaffPageNavigation current="/invitations" />
      <p>
        Author pending invitations for exact existing verified Auth identities. Founder invitations
        require the permanent owner; ordinary staff invitations are available equally to current
        admitted cofounders. Email alone never grants identity or membership.
      </p>
      <p>
        For a new person, first ask them to request and complete identity confirmation through the
        organization’s published Login page. An authorized operator must verify that exact existing
        UUID and confirmed email before you enter them here. Identity creation does not onboard a
        customer or activate staff membership; someone already registered should use their existing
        identity.
      </p>
      <InvitationControl enabled={readInvitationConfiguration(runtimeEnvironment()) !== null} />
      <p>
        Sealed one-use link delivery requires a separate explicit authorization and isolated sender;
        recipient acceptance is independent. This lifecycle editor never claims inbox delivery,
        activates membership or changes customer history.
      </p>
    </main>
  );
}
