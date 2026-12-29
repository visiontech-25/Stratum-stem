/** Shared server-only Supabase endpoint/TLS defaults; each SQL capability retains its own LOGIN credentials. */
type Environment = Readonly<Record<string, string | undefined>>;

/** Declared private SQL capabilities; unknown credential namespaces receive no shared defaults. */
export const DATABASE_CAPABILITIES = [
  "AUDIT",
  "BILLING",
  "BILLING_DELIVERY",
  "BILLING_EVIDENCE",
  "CACHE_DELIVERY",
  "CONTENT",
  "CREDENTIAL",
  "CUSTOMER",
  "CUSTOMER_ELIGIBILITY",
  "FAQ",
  "HEALTH_INGEST",
  "INQUIRY_INTAKE",
  "INQUIRY_STAFF",
  "INQUIRY_DELIVERY",
  "INVITATION",
  "INVITATION_ACCEPTANCE",
  "INVITATION_DELIVERY",
  "IOT_ADMIN",
  "IOT_READER",
  "LEGAL",
  "MEDIA",
  "MEMBER",
  "PAYMENT_CUSTOMER",
  "PAYSTACK_CHECKOUT",
  "PAYSTACK_WEBHOOK",
  "PLAN",
  "POLICY",
  "PROFILE",
  "RIGHTS",
  "SETTINGS",
  "STAFF",
  "STAFF_ENROLLMENT",
  "STAFF_LEGAL",
  "STAFF_POLICY",
  "STAFF_RECONCILIATION",
  "SUPPORT",
  "VISITS",
] as const;

/** Checks a shared PostgreSQL endpoint without accepting credentials or TLS-disabling URL options.
 * @param value Credential-free postgresql://host[:port]/database endpoint, never the HTTPS Supabase API URL.
 * @returns False for malformed endpoints, credentials, query options or fragments; no values are logged.
 */
export function sharedDatabaseEndpointValid(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "postgresql:" &&
      Boolean(url.hostname) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      /^\/[A-Za-z0-9_-]+$/.test(url.pathname)
    );
  } catch {
    return false;
  }
}

/** Resolves shared database defaults before existing capability validation and credential-boundary checks.
 * @param environment Private server settings: one SUPABASE_DATABASE_URL/CA_PEM and each selected
 * capability's DATABASE_USER/PASSWORD, or its existing DATABASE_URL/CA_PEM overrides.
 * @returns A fresh environment with credentials represented by their existing capability URL names.
 * Invalid or incomplete split settings become invalid URLs so existing parsers deny them after reviews;
 * explicit URLs cannot be combined with split credentials. No credentials, reviews or grants are invented.
 * @remarks Passwords are raw values and are URI-encoded once. Defaults never modify the input, spread
 * one capability's credentials to another, or supply a CA to capabilities without a connection.
 */
export function sharedSupabaseDatabaseEnvironment(
  environment: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv;
export function sharedSupabaseDatabaseEnvironment(environment: Environment): Environment;
export function sharedSupabaseDatabaseEnvironment(environment: Environment): Environment {
  // Preserve lazy fields so disabled workflows still check their reviews before evaluating credentials.
  const descriptors = Object.getOwnPropertyDescriptors(environment);
  const value = (name: string): string | undefined => descriptors[name]?.value;
  const set = (name: string, setting: string | undefined) => {
    descriptors[name] = { value: setting, enumerable: true, writable: true, configurable: true };
  };
  const endpoint = value("SUPABASE_DATABASE_URL") ?? "";
  for (const prefix of DATABASE_CAPABILITIES) {
    const urlName = `${prefix}_DATABASE_URL`;
    const userName = `${prefix}_DATABASE_USER`;
    const passwordName = `${prefix}_DATABASE_PASSWORD`;
    const caName = `${prefix}_DATABASE_CA_PEM`;
    const user = value(userName);
    const password = value(passwordName);
    if (user || password) {
      // A truthy invalid URL preserves rejection of sibling authority in isolated mode too.
      const override = value(urlName);
      set(urlName, "invalid-database-configuration");
      if (!override && user && password && sharedDatabaseEndpointValid(endpoint)) {
        const url = new URL(endpoint);
        url.username = encodeURIComponent(user);
        url.password = encodeURIComponent(password);
        set(urlName, url.href);
      }
    }
    // Boundary checks see the same authority under the pre-existing URL names, including incomplete pairs.
    if (descriptors[userName] && "value" in descriptors[userName]) delete descriptors[userName];
    if (descriptors[passwordName] && "value" in descriptors[passwordName])
      delete descriptors[passwordName];
    if (value(urlName) && !descriptors[caName]?.get && !value(caName))
      set(caName, value("SUPABASE_DATABASE_CA_PEM"));
  }
  return Object.defineProperties({}, descriptors);
}
