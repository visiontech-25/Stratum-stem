import { runtimeEnvironment } from "@/lib/runtime-environment";
import { requireStaffPageAdmission } from "@/lib/staff-page-admission";
import { StaffPageUnavailable } from "@/components/staff-page-unavailable";
import { StaffPageNavigation } from "@/components/staff-page-navigation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = { title: "Shared calendar", robots: { index: false, follow: false } };

/** Admitted, default-off entry to the organization's single private Google Calendar workspace.
 * Reads no events, notes, credentials or customer records. The fixed Google link carries no private calendar ID.
 * Missing app admission shows the existing denial; missing provider/ACL review shows unavailable setup.
 * Actual calendar editing and access are enforced by Google, with no app OAuth token, embed or synchronization.
 */
export default async function CalendarPage() {
  if (!(await requireStaffPageAdmission())) return <StaffPageUnavailable />;
  const available = runtimeEnvironment().GOOGLE_CALENDAR_WORKSPACE_REVIEWED === "true";
  return (
    <main id="main" className="page-gutter">
      <h1>Shared calendar</h1>
      <StaffPageNavigation current="/calendar" />
      <section className="staff-panel" aria-labelledby="calendar-workspace-title">
        <h2 id="calendar-workspace-title">Times and private event notes</h2>
        <p>
          Open Google Calendar with your approved Google account and select the organization’s
          shared private calendar to check availability, edit events and keep event notes.
        </p>
        {available ? (
          <a
            className="button button-primary"
            href="https://calendar.google.com/"
            target="_blank"
            rel="noopener noreferrer"
          >
            Open Google Calendar (new tab)
          </a>
        ) : (
          <p role="status">
            The shared calendar is unavailable until its organization account, private sharing and
            staff access have been reviewed.
          </p>
        )}
        <p>
          Google controls access to events and notes. Event descriptions are visible to people
          allowed to read that calendar; avoid placing credentials or payment details in them.
        </p>
        <p>
          Customer booking requests remain in the existing inbox. Staff check the actual calendar
          and reply to agree a time; opening a calendar or recording a request does not confirm a
          booking or payment.
        </p>
      </section>
    </main>
  );
}
