import "server-only";
import { inquiryStaffConfiguration } from "@/server/backend/security/inquiry-configuration";
import { readAuditRuntimeConfiguration } from "./audit-runtime-configuration";
import { readBillingRuntimeConfiguration } from "./billing-runtime-configuration";
import { readContactRuntimeConfiguration } from "./contact-settings-runtime-configuration";
import { readContentRuntimeConfiguration } from "./content-runtime-configuration";
import { readCustomerEligibilityConfiguration } from "./customer-eligibility-configuration";
import { readFaqRuntimeConfiguration } from "./faq-runtime-configuration";
import { readInvitationAcceptanceConfiguration } from "./invitation-acceptance-configuration";
import { readInvitationConfiguration } from "./invitation-configuration";
import { readIotConfiguration } from "./iot-configuration";
import { readLegalRuntimeConfiguration } from "./legal-runtime-configuration";
import { readMediaRuntimeConfiguration } from "./media-runtime-configuration";
import { readMemberConfiguration } from "./member-configuration";
import { readPlanRuntimeConfiguration } from "./plan-runtime-configuration";
import { readPolicyRuntimeConfiguration } from "./policy-runtime-configuration";
import { readProfileRuntimeConfiguration } from "./profile-runtime-configuration";
import { readRightsConfiguration } from "./rights-configuration";
import { readStaffEnrollmentConfiguration } from "./staff-enrollment-configuration";
import { readStaffLegalConfiguration } from "./staff-legal-configuration";
import { readStaffPolicyConfiguration } from "./staff-policy-configuration";
import { readStaffReconciliationConfiguration } from "./staff-reconciliation-configuration";
import { readStaffRuntimeConfiguration } from "./staff-runtime-configuration";
import type { DATABASE_CAPABILITIES } from "./supabase-database-configuration";
import { readSupportConfiguration } from "./support-configuration";

type Environment = Readonly<Record<string, string | undefined>>;
type Capability = (typeof DATABASE_CAPABILITIES)[number];
const workflows: readonly [Capability, string, string, (env: Environment) => unknown][] = [
  [
    "STAFF",
    "Staff sessions",
    "/sessions",
    (env) => readStaffRuntimeConfiguration(env).state === "enabled",
  ],
  ["PROFILE", "Profiles & team", "/profile", readProfileRuntimeConfiguration],
  ["MEMBER", "Membership", "/members", readMemberConfiguration],
  ["INVITATION", "Staff invitations", "/invitations", readInvitationConfiguration],
  [
    "INVITATION_ACCEPTANCE",
    "Invitation acceptance",
    "/invitation/accept",
    readInvitationAcceptanceConfiguration,
  ],
  [
    "STAFF_ENROLLMENT",
    "First authenticator",
    "/staff-enrollment",
    readStaffEnrollmentConfiguration,
  ],
  ["STAFF_LEGAL", "Staff documents", "/staff-legal", readStaffLegalConfiguration],
  ["STAFF_POLICY", "Staff acknowledgements", "/staff-policy", readStaffPolicyConfiguration],
  [
    "STAFF_RECONCILIATION",
    "Session recovery",
    "/staff-reconciliation",
    readStaffReconciliationConfiguration,
  ],
  ["SETTINGS", "Contact details", "/settings/contact", readContactRuntimeConfiguration],
  ["LEGAL", "Customer terms & privacy", "/legal", readLegalRuntimeConfiguration],
  ["POLICY", "Customer onboarding", "/policies", readPolicyRuntimeConfiguration],
  [
    "CUSTOMER_ELIGIBILITY",
    "Customer eligibility",
    "/customer-eligibility",
    readCustomerEligibilityConfiguration,
  ],
  ["PLAN", "Plans & prices", "/plans", readPlanRuntimeConfiguration],
  ["BILLING", "M-Pesa & billing", "/billing/settings", readBillingRuntimeConfiguration],
  ["CONTENT", "Content, courses & projects", "/content/courses", readContentRuntimeConfiguration],
  ["FAQ", "FAQs", "/faqs", readFaqRuntimeConfiguration],
  ["MEDIA", "Media", "/media", readMediaRuntimeConfiguration],
  [
    "IOT_ADMIN",
    "MQTT project settings",
    "/demonstrations/live",
    (env) => readIotConfiguration(env, "admin"),
  ],
  ["INQUIRY_STAFF", "Inquiry inbox", "/inquiries", inquiryStaffConfiguration],
  ["SUPPORT", "Support", "/support", readSupportConfiguration],
  ["RIGHTS", "Data requests", "/rights", readRightsConfiguration],
  ["AUDIT", "Audit log", "/audit", readAuditRuntimeConfiguration],
];

/** Summarize editor configuration after page admission, without opening connections.
 * @param env Effective settings visible to the current runtime, not the raw process environment.
 * @returns Fixed labels, routes and missing setting names only. Invalid settings affect just their own row.
 */
export function workspaceReadiness(env: Environment) {
  return workflows.map(([prefix, label, href, check]) => {
    const database = `${prefix}_DATABASE_`;
    const required: string[] = [];
    if (!env[`${database}URL`]) {
      required.push("SUPABASE_DATABASE_URL", `${database}USER`, `${database}PASSWORD`);
    }
    if (!env[`${database}CA_PEM`]) required.push("SUPABASE_DATABASE_CA_PEM");
    if (prefix === "IOT_ADMIN") required.push("IOT_ENVELOPE_KEY", "IOT_LIVE_KEY");
    const missing = required.filter((name) => !env[name]);
    let configured = false;
    try {
      configured = Boolean(check(env));
    } catch {
      // Configuration errors must not send server values to the page.
    }
    return { id: prefix.toLowerCase(), label, href, configured, missing };
  });
}
