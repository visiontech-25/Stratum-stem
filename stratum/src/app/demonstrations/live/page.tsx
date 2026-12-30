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
  const content = readContentRuntimeConfiguration(runtimeEnvironment()) !== null;
  const iot = readIotConfiguration(runtimeEnvironment(), "admin") !== null;
  return (
    <main id="main" className="page-gutter">
      <h1>IoT projects</h1>
      <StaffPageNavigation current="/demonstrations/live" />
      <section className="settings-card" aria-labelledby="mqtt-setup">
        <h2 id="mqtt-setup">MQTT connection</h2>
        <ol>
          <li>Save a project with a dashboard, then select its saved version.</li>
          <li>
            Open Private broker settings. Enter the TLS broker URL, exact topic, read-only username
            and password.
          </li>
          <li>
            Verify an upload from the device before publishing. Stored passwords can be replaced,
            not displayed.
          </li>
        </ol>
        {(!content || !iot) && (
          <p className="setup-note" role="status">
            {!content ? "Project editing needs a content connection. " : ""}
            {!iot ? "MQTT needs a private connection and encryption keys. " : ""}
            <a className="text-link" href="/setup">
              Check setup
            </a>
          </p>
        )}
      </section>
      {content && <ContentPortalControl portal="portfolio" enabled={content} iotEnabled={iot} />}
    </main>
  );
}
