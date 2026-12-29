import { runtimeEnvironment } from "@/lib/runtime-environment";
import { requireStaffPageAdmission } from "@/lib/staff-page-admission";
import { StaffPageUnavailable } from "@/components/staff-page-unavailable";
import { StaffPageNavigation } from "@/components/staff-page-navigation";
import { ContentPortalControl } from "@/components/content-portal-control";
import { readContentRuntimeConfiguration } from "@/lib/content-runtime-configuration";
import { readIotConfiguration } from "@/lib/iot-configuration";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = { title: "IoT projects", robots: { index: false, follow: false } };

/** Admitted admin showcase editor using existing portfolio permissions, TOTP and publication.
 * @returns Unavailable admission or a finite editor; rendering reads no private records or broker credentials.
 */
export default async function LiveShowcasePage() {
  if (!(await requireStaffPageAdmission())) return <StaffPageUnavailable />;
  return (
    <main id="main" className="page-gutter">
      <h1>IoT projects</h1>
      <StaffPageNavigation current="/demonstrations/live" />
      <p>
        Create a separate project record and unique slug for each dashboard. Read an existing record
        before editing it.
      </p>
      <p>
        Set its title, description, evidence limitations, buckets and widgets. Preview, approve and
        publish through the existing controls. Configure its private MQTT connection after saving
        the layout. Verify a real upload, then approve and publish. Visitors see only verified,
        approved live dashboards. Existing member permissions apply.
      </p>
      <section aria-labelledby="mqtt-setup">
        <h2 id="mqtt-setup">MQTT connection</h2>
        <p>
          Each saved dashboard has its own private broker URL, telemetry topic and read-only account
          settings below. Credentials stay on the admin backend; public pages receive only approved
          measurements.
        </p>
        <p>
          Without hardware or a verified upload, the public view says “Waiting for upload”. No
          project, sensor or reading is invented.
        </p>
      </section>
      <ContentPortalControl
        portal="portfolio"
        enabled={readContentRuntimeConfiguration(runtimeEnvironment()) !== null}
        iotEnabled={readIotConfiguration(runtimeEnvironment(), "admin") !== null}
      />
    </main>
  );
}
