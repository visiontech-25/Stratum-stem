import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { adminReviewComplete, adminRuntimeCredentialConflict } from "./admin-runtime-boundary";
import { readIotConfiguration } from "./iot-configuration";
import { readAuditRuntimeConfiguration } from "./audit-runtime-configuration";
import { readStaffRuntimeConfiguration } from "./staff-runtime-configuration";
import { backendEnvironmentAllowed } from "../server/backend/security/runtime-environment";
import { customerConfiguration } from "../server/backend/security/customer-configuration";
import { credentialConfiguration } from "../server/backend/security/credential-configuration";
import { paymentCustomerConfiguration } from "../server/backend/security/payment-customer-configuration";
import {
  paystackCheckoutConfiguration,
  paystackWebhookConfiguration,
} from "../server/backend/security/paystack-configuration";

type Environment = NodeJS.ProcessEnv;
const reviews = [
  "ADMIN_SHARED_RUNTIME_REVIEWED",
  "ADMIN_DATABASE_TLS_REVIEWED",
  "ADMIN_PUBLIC_BOUNDARY_REVIEWED",
];
function shared(): Environment {
  return {
    NODE_ENV: "test",
    ADMIN_RUNTIME_MODEL: "shared-private",
    ...Object.fromEntries(reviews.map((name) => [name, "true"])),
  };
}
function database(username: string): string {
  const url = new URL("postgresql://database.example.invalid/synthetic_database");
  url.username = username;
  url.password = "synthetic-not-a-credential";
  return url.href;
}
function configured(): Environment {
  const gates = [
    "STAFF_AUTH_SCHEMA_REVIEWED",
    "STAFF_AUTH_ISSUANCE_REVIEWED",
    "STAFF_SIGNED_MFA_PROVENANCE_REVIEWED",
    "STAFF_AUTH_DISPATCH_REVIEWED",
    "STAFF_OAUTH_COMPLETION_REVIEWED",
    "STAFF_ABUSE_CONTROLS_REVIEWED",
    "STAFF_AUTH_REVOCATION_REVIEWED",
    "IOT_SQL_REVIEWED",
    "IOT_BROKER_ACL_REVIEWED",
    "AUDIT_SQL_REVIEWED",
    "AUDIT_REDACTION_REVIEWED",
  ];
  const ca = "-----BEGIN CERTIFICATE-----\nSYNTHETIC-NOT-A-CERTIFICATE";
  return {
    ...shared(),
    ...Object.fromEntries(gates.map((name) => [name, "true"])),
    APP_ORIGIN: "https://private.example.invalid",
    SUPABASE_URL: "https://project.supabase.co",
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_" + "p".repeat(24),
    STAFF_CSRF_SECRET: "s".repeat(64),
    STAFF_TURNSTILE_SITE_KEY: "synthetic-site-key-00000",
    STAFF_RATE_LIMIT_REST_URL: "https://synthetic.upstash.io",
    STAFF_RATE_LIMIT_REST_TOKEN: "t".repeat(40),
    STAFF_DATABASE_URL: database("synthetic_staff_login"),
    STAFF_DATABASE_CA_PEM: ca,
    AUDIT_DATABASE_URL: database("synthetic_audit_login"),
    AUDIT_DATABASE_CA_PEM: ca,
    IOT_ADMIN_DATABASE_URL: database("synthetic_iot_admin_login"),
    IOT_ADMIN_DATABASE_CA_PEM: ca,
    IOT_READER_DATABASE_URL: database("synthetic_iot_reader_login"),
    IOT_READER_DATABASE_CA_PEM: ca,
    IOT_ENVELOPE_KEY: Buffer.alloc(32, 1).toString("base64url"),
    IOT_LIVE_KEY: Buffer.alloc(32, 2).toString("base64url"),
    STAFF_TLS_ISOLATION_REVIEWED: "false",
    IOT_PROCESS_ISOLATION_REVIEWED: "false",
    AUDIT_PROCESS_ISOLATION_REVIEWED: "false",
  };
}

function customerEnvironment(
  prefix: "CUSTOMER" | "CREDENTIAL" | "PAYMENT_CUSTOMER" | "PAYSTACK_CHECKOUT",
): Environment {
  const gates = [
    "INGRESS",
    "SQL",
    "SIGNED_IDENTITY",
    "AUTH_SESSION",
    "TLS",
    "BUDGET",
    "SESSION_FENCE",
    "RETENTION",
    "LEGAL_SAFEGUARDING",
    "RECEIPT_CAPABILITY",
    "PUBLIC_EXCLUSIONS",
  ];
  const values = {
    BACKEND_ORIGIN: "https://private.example.invalid",
    APP_ORIGIN: "https://public.example.invalid",
    SUPABASE_URL: "https://project.supabase.co",
    DATABASE_URL: database(`synthetic_${prefix.toLowerCase()}_login`),
    DATABASE_CA_PEM: "-----BEGIN CERTIFICATE-----\nSYNTHETIC-NOT-A-CERTIFICATE",
    REDIS_URL: "https://synthetic.upstash.io",
    INGRESS_KEY: "i".repeat(64),
    BUDGET_SECRET: "b".repeat(64),
    PUBLIC_FENCE_SECRET: "f".repeat(64),
    RECEIPT_SECRET: "r".repeat(64),
    BUDGET_NAMESPACE: "synthetic-budget",
    PUBLIC_FENCE_NAMESPACE: "synthetic-fence",
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_" + "p".repeat(24),
    REDIS_TOKEN: "t".repeat(40),
  };
  // Receipt authority is only present on the credential capability, never customer/payment projections.
  const entries = Object.entries(values).filter(
    ([name]) => name !== "RECEIPT_SECRET" || prefix === "CREDENTIAL",
  );
  return {
    ...configured(),
    RIGHTS_SUPPORT_REDACTION_SQL_REVIEWED: "true",
    ...Object.fromEntries(entries.map(([name, value]) => [`${prefix}_${name}`, value])),
    ...Object.fromEntries(gates.map((name) => [`${prefix}_${name}_REVIEWED`, "true"])),
    [`${prefix}_PROCESS_ISOLATION_REVIEWED`]: "false",
  };
}

describe("admin runtime boundary", () => {
  it("allows only the declared public CAPTCHA key without admitting an undeclared secret", () => {
    expect(
      adminRuntimeCredentialConflict(
        shared(),
        "STAFF_TURNSTILE_SITE_KEY",
        "synthetic-site-key-00000",
        false,
      ),
    ).toBe(false);
    expect(
      adminRuntimeCredentialConflict(shared(), "STAFF_TURNSTILE_SITE_KEY", "short", false),
    ).toBe(true);
    expect(
      adminRuntimeCredentialConflict(
        shared(),
        "STAFF_TURNSTILE_SECRET_KEY",
        "synthetic-secret-00000",
        false,
      ),
    ).toBe(true);
    expect(readStaffRuntimeConfiguration(configured()).state).toBe("enabled");
  });
  it("accepts declared inquiry delivery settings without exposing them to staff", () => {
    const environment = configured();
    const delivery = {
      INQUIRY_DELIVERY_KEY: "d".repeat(43),
      INQUIRY_PROVIDER_CORRELATION_SECRET: "c".repeat(43),
      INQUIRY_WEBHOOK_TOKEN: "w".repeat(43),
    };
    const expected = readStaffRuntimeConfiguration(environment);
    expect(expected.state).toBe("enabled");
    expect(readStaffRuntimeConfiguration({ ...environment, ...delivery })).toEqual(expected);
    expect(
      readStaffRuntimeConfiguration({ ...environment, ...delivery, INQUIRY_OTHER_KEY: "unknown" })
        .state,
    ).toBe("disabled");
  });
  it("uses one Supabase endpoint/CA across private handlers with separate LOGIN credentials", () => {
    const split = (source: Environment): Environment => {
      const environment = { ...source };
      const endpoint = new URL(source.STAFF_DATABASE_URL!);
      endpoint.username = "";
      endpoint.password = "";
      environment.SUPABASE_DATABASE_URL = endpoint.href;
      environment.SUPABASE_DATABASE_CA_PEM = source.STAFF_DATABASE_CA_PEM;
      for (const [name, value] of Object.entries(source)) {
        if (name.endsWith("_DATABASE_CA_PEM")) delete environment[name];
        if (!name.endsWith("_DATABASE_URL") || !value) continue;
        const url = new URL(value);
        const prefix = name.replace(/_DATABASE_URL$/, "");
        environment[`${prefix}_DATABASE_USER`] = decodeURIComponent(url.username);
        environment[`${prefix}_DATABASE_PASSWORD`] = decodeURIComponent(url.password);
        delete environment[name];
      }
      return environment;
    };
    const source = configured();
    const environment = split(source);
    expect(readStaffRuntimeConfiguration(environment)).toEqual(
      readStaffRuntimeConfiguration(source),
    );
    expect(readAuditRuntimeConfiguration(environment)).toEqual(
      readAuditRuntimeConfiguration(source),
    );
    for (const kind of ["admin", "reader"] as const)
      expect(readIotConfiguration(environment, kind)).toEqual(readIotConfiguration(source, kind));
    const customer = customerEnvironment("CUSTOMER");
    expect(customerConfiguration(split(customer))).toEqual(customerConfiguration(customer));
    const credential = customerEnvironment("CREDENTIAL");
    expect(credentialConfiguration(split(credential))).toEqual(credentialConfiguration(credential));
  });

  it.each(["AUDIT_DATABASE_USER", "AUDIT_DATABASE_PASSWORD"])(
    "still rejects incomplete sibling SQL authority in isolated mode: %s",
    (name) => {
      const environment = {
        ...configured(),
        ADMIN_RUNTIME_MODEL: "isolated",
        IOT_PROCESS_ISOLATION_REVIEWED: "true",
        STAFF_TLS_ISOLATION_REVIEWED: "true",
        SUPABASE_DATABASE_URL: "postgresql://database.example.invalid/synthetic_database",
        SUPABASE_DATABASE_CA_PEM: "-----BEGIN CERTIFICATE-----\nSYNTHETIC-NOT-A-CERTIFICATE",
        STAFF_DATABASE_URL: "",
        AUDIT_DATABASE_URL: "",
        IOT_READER_DATABASE_URL: "",
        [name]: "synthetic-only",
      };
      expect(readIotConfiguration(environment, "admin")).toBeNull();
    },
  );

  it("allows credential-free shared defaults without treating them as sibling SQL authority", () => {
    for (const model of ["isolated", "shared-private"]) {
      const environment = { ...shared(), ADMIN_RUNTIME_MODEL: model };
      expect(
        adminRuntimeCredentialConflict(
          environment,
          "SUPABASE_DATABASE_URL",
          "postgresql://database.example.invalid/synthetic_database",
          true,
        ),
      ).toBe(false);
      expect(
        adminRuntimeCredentialConflict(
          environment,
          "SUPABASE_DATABASE_URL",
          database("postgres"),
          true,
        ),
      ).toBe(true);
    }
  });

  it.each([undefined, "", "isolated"])(
    "retains the original conflict predicate for legacy model %s",
    (model) => {
      const environment = { ADMIN_RUNTIME_MODEL: model, IOT_PROCESS_ISOLATION_REVIEWED: "true" };
      expect(adminReviewComplete(environment, "IOT_PROCESS_ISOLATION_REVIEWED")).toBe(true);
      for (const conflict of [true, false])
        expect(
          adminRuntimeCredentialConflict(environment, "AUDIT_DATABASE_URL", "synthetic", conflict),
        ).toBe(conflict);
    },
  );
  it.each(reviews)("denies shared mode without the independent %s review", (gate) => {
    const environment = { ...shared(), [gate]: "false", IOT_PROCESS_ISOLATION_REVIEWED: "true" };
    expect(adminReviewComplete(environment, "IOT_PROCESS_ISOLATION_REVIEWED")).toBe(false);
    expect(
      adminRuntimeCredentialConflict(
        environment,
        "STAFF_DATABASE_URL",
        database("synthetic_staff_login"),
        false,
      ),
    ).toBe(true);
  });
  it("does not treat old isolation reviews as shared approval or enable an unrelated review", () => {
    expect(
      adminReviewComplete(
        { ADMIN_RUNTIME_MODEL: "shared-private", IOT_PROCESS_ISOLATION_REVIEWED: "true" },
        "IOT_PROCESS_ISOLATION_REVIEWED",
      ),
    ).toBe(false);
    expect(adminReviewComplete(shared(), "IOT_SQL_REVIEWED")).toBe(false);
    expect(
      adminReviewComplete({ ...shared(), ADMIN_RUNTIME_MODEL: "unknown" }, "IOT_SQL_REVIEWED"),
    ).toBe(false);
  });
  it("parses co-located capabilities with their own SQL objects without changing flags or returning sibling credentials", () => {
    const environment = configured(),
      original = { ...environment };
    const admin = readIotConfiguration(environment, "admin"),
      reader = readIotConfiguration(environment, "reader");
    const audit = readAuditRuntimeConfiguration(environment);
    expect(admin?.databaseUrl).toBe(environment.IOT_ADMIN_DATABASE_URL);
    expect(reader?.databaseUrl).toBe(environment.IOT_READER_DATABASE_URL);
    expect(audit?.databaseUrl).toBe(environment.AUDIT_DATABASE_URL);
    expect(admin?.databaseUrl).not.toBe(reader?.databaseUrl);
    expect(audit).not.toHaveProperty("envelopeKey");
    expect(admin).not.toHaveProperty("AUDIT_DATABASE_URL");
    expect(environment).toEqual(original);
  });
  it.each([
    "SUPABASE_SERVICE_ROLE_KEY",
    "ADMIN_DEPLOY_TOKEN",
    "ADMIN_BUILD_HOOK",
    "MQTT_PUBLISH_KEY",
    "CRON_SECRET",
    "OTHER_API_KEY",
  ])("rejects forbidden or undeclared authority %s", (name) => {
    const environment = { ...configured(), [name]: "synthetic-only" };
    expect(readIotConfiguration(environment, "admin")).toBeNull();
    expect(readAuditRuntimeConfiguration(environment)).toBeNull();
    expect(readStaffRuntimeConfiguration(environment).state).toBe("disabled");
    expect(backendEnvironmentAllowed(environment, "customer")).toBe(false);
  });
  it.each([
    "postgres",
    "service_role",
    "stratum_admin",
    "stratum_migrator",
    "stratum_bootstrap",
    "POSTGRES",
  ])("rejects a privileged sibling database login %s", (username) => {
    expect(
      readIotConfiguration({ ...configured(), AUDIT_DATABASE_URL: database(username) }, "reader"),
    ).toBeNull();
  });
  it.each(["OTHER_DATABASE_URL", "audit_database_url"])(
    "rejects undeclared database variable %s",
    (name) => {
      expect(
        readIotConfiguration({ ...configured(), [name]: database("synthetic_login") }, "admin"),
      ).toBeNull();
    },
  );
  it("rejects malformed sibling connections and equal MQTT encryption/signing keys", () => {
    expect(
      readIotConfiguration({ ...configured(), AUDIT_DATABASE_URL: "malformed" }, "admin"),
    ).toBeNull();
    const environment = configured();
    expect(
      readIotConfiguration(
        { ...environment, IOT_LIVE_KEY: environment.IOT_ENVELOPE_KEY },
        "reader",
      ),
    ).toBeNull();
  });
  it("admits declared private provider/visit keys while preserving capability-specific configuration", () => {
    const environment = {
      ...configured(),
      PAYSTACK_API_SECRET: "synthetic-only",
      VISITS_HMAC_KEY: "v".repeat(43),
    };
    expect(readIotConfiguration(environment, "admin")?.capability).toBe("admin");
    expect(readAuditRuntimeConfiguration(environment)).not.toHaveProperty("apiSecret");
    expect(backendEnvironmentAllowed(environment, "customer")).toBe(true);
  });
  it("keeps customer and credential parser outputs bound to their own connections", () => {
    const customer = customerEnvironment("CUSTOMER"),
      credential = customerEnvironment("CREDENTIAL");
    expect(customerConfiguration(customer).databaseUrl).toBe(customer.CUSTOMER_DATABASE_URL);
    const result = credentialConfiguration(credential);
    expect(result.databaseUrl).toBe(credential.CREDENTIAL_DATABASE_URL);
    expect(result).not.toHaveProperty("envelopeKey");
    expect(() =>
      credentialConfiguration({
        ...credential,
        CREDENTIAL_RECEIPT_SECRET: credential.CREDENTIAL_INGRESS_KEY,
      }),
    ).toThrow();
  });
  it("preserves shared boundary reviews through the payment-customer projection", () => {
    const environment = customerEnvironment("PAYMENT_CUSTOMER");
    for (const name of [
      "POLICY",
      "OBLIGATION_SQL",
      "BILLING_PROJECTION_SQL",
      "PAYSTACK_PROJECTION_SQL",
      "LIFECYCLE_SQL",
      "NATIVE_POLICY_SQL",
      "RECEIPT_PREFERENCES_SQL",
      "OVERDUE_EVIDENCE_SQL",
      "TRANSFER_RESOLUTION_SQL",
    ])
      environment[`PAYMENT_CUSTOMER_${name}_REVIEWED`] = "true";
    expect(paymentCustomerConfiguration(environment).databaseUrl).toBe(
      environment.PAYMENT_CUSTOMER_DATABASE_URL,
    );
    expect(() =>
      paymentCustomerConfiguration({
        ...environment,
        PAYMENT_CUSTOMER_OBLIGATION_SQL_REVIEWED: "false",
      }),
    ).toThrow();
    expect(() =>
      paymentCustomerConfiguration({ ...environment, ADMIN_PUBLIC_BOUNDARY_REVIEWED: "false" }),
    ).toThrow();
  });
  it("allows checkout and webhook credentials to coexist without combining their returned capabilities", () => {
    const environment = customerEnvironment("PAYSTACK_CHECKOUT");
    for (const name of [
      "PAYSTACK_ACCOUNT_METHODS_REVIEWED",
      "PAYSTACK_FREE_OPERATIONS_REVIEWED",
      "PAYSTACK_PROVIDER_CONTRACT_REVIEWED",
      "PAYSTACK_CHECKOUT_AGREEMENT_REVIEWED",
      "PAYSTACK_CHECKOUT_RECOVERY_REVIEWED",
      "PAYSTACK_CHECKOUT_NATIVE_POLICY_SQL_REVIEWED",
      "PAYSTACK_WEBHOOK_SQL_REVIEWED",
      "PAYSTACK_WEBHOOK_SIGNATURE_REVIEWED",
      "PAYSTACK_WEBHOOK_EVENT_CONTRACT_REVIEWED",
      "PAYSTACK_WEBHOOK_BUDGET_REVIEWED",
    ])
      environment[name] = "true";
    Object.assign(environment, {
      PAYSTACK_API_SECRET: "sk_test_" + "p".repeat(30),
      PAYSTACK_DOMAIN: "test",
      PAYSTACK_CHECKOUT_CHANNELS_JSON: JSON.stringify(["card"]),
      PAYSTACK_WEBHOOK_DATABASE_URL: database("synthetic_webhook_login"),
      PAYSTACK_WEBHOOK_DATABASE_CA_PEM: environment.PAYSTACK_CHECKOUT_DATABASE_CA_PEM,
      PAYSTACK_WEBHOOK_SIGNATURE_MODE: "legacy",
      PAYSTACK_WEBHOOK_RATE_LIMIT_REST_URL: "https://synthetic.upstash.io",
      PAYSTACK_WEBHOOK_RATE_LIMIT_REST_TOKEN: "t".repeat(40),
      PAYSTACK_WEBHOOK_PROCESS_ISOLATION_REVIEWED: "false",
    });
    const checkout = paystackCheckoutConfiguration(environment),
      webhook = paystackWebhookConfiguration(environment);
    expect(checkout?.databaseUrl).toBe(environment.PAYSTACK_CHECKOUT_DATABASE_URL);
    expect(webhook?.databaseUrl).toBe(environment.PAYSTACK_WEBHOOK_DATABASE_URL);
    expect(checkout).not.toHaveProperty("signature");
    expect(webhook).not.toHaveProperty("ingressKey");
    expect(
      paystackCheckoutConfiguration({
        ...environment,
        PAYSTACK_PROVIDER_CONTRACT_REVIEWED: "false",
      }),
    ).toBeNull();
    expect(
      paystackWebhookConfiguration({
        ...environment,
        PAYSTACK_WEBHOOK_SIGNATURE_REVIEWED: "false",
      }),
    ).toBeNull();
  });
});
