import type { Metadata } from "next";
import { headers } from "next/headers";
import { Brand } from "@/components/brand";
import { StaffLogin } from "@/components/staff-login";
import { staffRuntimeAvailable } from "@/lib/staff-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Sign in — Stratum admin",
  description:
    "Private Stratum Stem administration. Sign-in does not confer membership; configured requests are not operational verification.",
};

export default async function LoginPage() {
  const available = staffRuntimeAvailable();
  const nonce = (await headers()).get("x-nonce") ?? "";
  const siteKey = available ? process.env.STAFF_TURNSTILE_SITE_KEY : undefined;
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <main id="main" tabIndex={-1} className="login-shell page-gutter">
        <section className="login-intro" aria-labelledby="admin-title">
          <Brand />
          <div className="intro-copy">
            <p className="eyebrow">Private administration · Identity and access</p>
            <h1 id="admin-title">
              The workspace
              <br />
              behind <em>the work.</em>
            </h1>
            <p>Sign in to your Stratum Stem team workspace.</p>
          </div>
          <div className="access-note">
            <p className="eyebrow">Team accounts</p>
            <p>You will complete multifactor authentication after signing in.</p>
          </div>
        </section>
        <section className="login-card" aria-labelledby="sign-in-title">
          <div className="login-card-heading">
            <span className="status-label">
              {available ? "Welcome back" : "Sign-in unavailable"}
            </span>
            <h2 id="sign-in-title">Team sign-in</h2>
            <p>Enter your email and password, or continue with Google.</p>
          </div>
          <StaffLogin enabled={available} captcha={siteKey ? { siteKey, nonce } : undefined} />
        </section>
      </main>
    </>
  );
}
