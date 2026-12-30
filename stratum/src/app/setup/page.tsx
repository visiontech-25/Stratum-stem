import { requireStaffPageAdmission } from "@/lib/staff-page-admission";
import { localAuthDevelopment, runtimeEnvironment } from "@/lib/runtime-environment";
import { workspaceReadiness } from "@/lib/workspace-readiness";
import { StaffPageUnavailable } from "@/components/staff-page-unavailable";
import { StaffPageNavigation } from "@/components/staff-page-navigation";
import Link from "next/link";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = {
  title: "Readiness checklist — Stratum admin",
  robots: { index: false, follow: false },
};

/** Show the current server's editor settings after admission, without performing business operations. */
export default async function SetupPage() {
  if (!(await requireStaffPageAdmission())) return <StaffPageUnavailable />;
  const checks = workspaceReadiness(runtimeEnvironment());
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <main id="main" tabIndex={-1} className="page-gutter">
        <StaffPageNavigation current="/setup" />
        <div className="workspace-header">
          <div>
            <p className="eyebrow">Settings</p>
            <h1>Workspace connections</h1>
            <p className="workspace-lead">
              These checks read server settings only. Open a tool to verify your access and load
              records.
            </p>
          </div>
          <Link prefetch={false} className="button button-outline" href="/settings">
            Settings
          </Link>
        </div>
        {localAuthDevelopment() && (
          <aside className="setup-note">
            <strong>Local sign-in mode</strong>
            <p>
              Only staff sign-in and session settings reach this server’s tools. Other connections
              may be configured on disk but are not loaded in this mode.
            </p>
          </aside>
        )}
        <section className="settings-card" aria-labelledby="connections">
          <h2 id="connections">Admin tools</h2>
          <div className="readiness-grid">
            {checks.map(({ id, label, href, configured, missing }) => (
              <article id={id} className="readiness-item" key={id}>
                <h3>
                  <Link className="text-link" prefetch={false} href={href}>
                    {label}
                  </Link>
                </h3>
                {configured ? (
                  <p>Configuration accepted</p>
                ) : missing.length ? (
                  <details>
                    <summary>Connection settings needed</summary>
                    <ul>
                      {missing.map((name) => (
                        <li key={name}>
                          <code>{name}</code>
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : (
                  <p>Check connection values and release reviews.</p>
                )}
              </article>
            ))}
          </div>
        </section>
        <section className="settings-card" aria-labelledby="launch">
          <h2 id="launch">Before launch</h2>
          <ol>
            <li>
              Verify sign-in, authenticator checks, permissions and logout on both live domains.
            </li>
            <li>
              Publish customer documents, then onboarding policies, prices and contact details.
            </li>
            <li>
              Verify the Buy Goods Till against the merchant account. Check approval history,
              payment reconciliation and receipt delivery before taking payments.
            </li>
          </ol>
        </section>
      </main>
    </>
  );
}
