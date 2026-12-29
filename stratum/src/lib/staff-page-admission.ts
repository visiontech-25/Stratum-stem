import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { NextRequest } from "next/server";
import {
  createStaffAuthRequest,
  staffCookieName,
  type StaffAuthRequest,
} from "./staff-auth-request";
import {
  requireStaffIdentityRequest,
  staffDisplay,
  verifyStaffIdentity,
} from "./staff-live-identity";
import { privateHandleDigest, validatePrivateStaffPageAdmission } from "./staff-session-database";
import { readStaffRuntimeConfiguration } from "./staff-runtime-configuration";

/** Requires live private admission before a page renders internal navigation or an editor.
 * @returns True after signed/live AAL2 and acknowledged native rollback; false means generic unavailable content only.
 * Missing admission redirects to fixed sign-in/MFA paths. Stale handles and upstream/configuration failures
 * fail closed without redirect loops. No Auth cookie publication, admission, activity renewal or audit commit.
 * @remarks Call in every protected page, not only a persistent layout. APIs retain independent authorization.
 * @example if (!await requireStaffPageAdmission()) return <StaffPageUnavailable />;
 * @param onAdmitted Optional server-only recipient for the current user's display fields after admission.
 */
export async function requireStaffPageAdmission(
  onAdmitted?: (self: ReturnType<typeof staffDisplay>) => void,
): Promise<boolean> {
  let destination: "/login" | "/mfa" | undefined;
  let admitted = false;
  let auth: StaffAuthRequest | undefined;
  try {
    if (runtimeEnvironment().STAFF_PAGE_ADMISSION_REVIEWED !== "true") return false;
    const configuration = readStaffRuntimeConfiguration(runtimeEnvironment());
    if (configuration.state !== "enabled") return false;
    const incoming = await headers();
    const copied = new Headers(incoming);
    // Read actual Host; do not infer trust from forwarded host/protocol or RSC-specific headers.
    if (copied.get("host") !== new URL(configuration.appOrigin).host) return false;
    const raw = copied.get("cookie") ?? "";
    if (Buffer.byteLength(raw, "utf8") > 65536) return false;
    const names = raw
      .split(";")
      .map((part) => part.trim().split("=", 1)[0])
      .filter(Boolean);
    if (names.length > 128 || new Set(names).size !== names.length) return false;
    const request = new NextRequest(configuration.appOrigin, {
      method: "GET",
      headers: copied,
      signal: AbortSignal.timeout(20000),
    });
    const handle = request.cookies.get(staffCookieName(configuration, "session"))?.value;
    const authName = staffCookieName(configuration, "auth");
    const hasStoredAuth = names.some(
      (name) => name === authName || name.startsWith(`${authName}.`),
    );
    if (handle === undefined) destination = hasStoredAuth ? "/mfa" : "/login";
    else {
      privateHandleDigest(handle);
      auth = createStaffAuthRequest(request, configuration, true);
      const identity = await verifyStaffIdentity(auth);
      requireStaffIdentityRequest(auth, identity, true);
      await validatePrivateStaffPageAdmission(configuration, identity, handle);
      requireStaffIdentityRequest(auth, identity, true);
      onAdmitted?.(staffDisplay(identity));
      admitted = true;
    }
  } catch {
    // Neither stale cookies nor a lost upstream result authorize page content or a new session.
    admitted = false;
  } finally {
    // Closes request-local dispatch only. Read-only mode cannot stage or publish any cookies.
    auth?.close();
  }
  if (destination) redirect(destination);
  return admitted;
}
