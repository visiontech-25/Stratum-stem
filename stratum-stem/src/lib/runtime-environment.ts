import "server-only";
import reviews from "./runtime-reviews.json";
import aliases from "./runtime-aliases.json";
import localScope from "./local-auth-scope.json";

/** Versioned nonsecret review decisions; values must be booleans, never credentials. */
export type RuntimeReviews = Readonly<Record<string, boolean>>;

/** Project server settings with authoritative versioned decisions, without changing the source environment.
 * @param environment Server variables; credential strings/descriptors are retained without normalization or logging.
 * @param decisions Boolean review configuration; all keys must end in _REVIEWED.
 * @returns A fresh environment; one admin origin supplies the existing forwarding parsers,
 * stale review switches are removed and versioned decisions become true/false strings.
 * @throws Error for an invalid versioned configuration; no private value is included.
 */
export function projectRuntimeEnvironment(
  environment: NodeJS.ProcessEnv,
  decisions: RuntimeReviews,
): NodeJS.ProcessEnv;
export function projectRuntimeEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
  decisions: RuntimeReviews,
): Record<string, string | undefined>;
export function projectRuntimeEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
  decisions: RuntimeReviews,
): Record<string, string | undefined> {
  const descriptors = Object.getOwnPropertyDescriptors(environment);
  for (const [name, source] of Object.entries(aliases)) {
    delete descriptors[name];
    if (descriptors[source]) descriptors[name] = descriptors[source];
  }
  for (const name of Object.keys(descriptors))
    if (name.endsWith("_REVIEWED")) delete descriptors[name];
  for (const [name, reviewed] of Object.entries(decisions)) {
    if (!/^[A-Z][A-Z0-9_]*_REVIEWED$/.test(name) || typeof reviewed !== "boolean")
      throw new Error("Invalid versioned runtime review configuration.");
    descriptors[name] = {
      value: reviewed ? "true" : "false",
      enumerable: true,
      writable: true,
      configurable: true,
    };
  }
  return Object.defineProperties({}, descriptors);
}

/** True only for an opted-in customer dev server. Next sets its private origin
 * from the bound listener, not request headers. Missing listener metadata fails closed.
 */
export function localAuthDevelopment(): boolean {
  const env = process.env;
  return (
    process.env.NODE_ENV === "development" &&
    !env.CI &&
    !env.NETLIFY &&
    env.STRATUM_LOCAL_AUTH === "customer" &&
    env.PORT === "3000" &&
    env.__NEXT_PRIVATE_ORIGIN === "http://127.0.0.1:3000" &&
    env.NEXT_PUBLIC_APP_ORIGIN === env.__NEXT_PRIVATE_ORIGIN &&
    env.ACCOUNT_TRUSTED_NETWORK_HEADER === "x-real-ip"
  );
}

/** Project versioned decisions for normal runtimes. Only opted-in loopback dev
 * uses the local-auth fixture; tests retain their synthetic environments.
 * @returns Server settings for capability validators, never browser props.
 * @throws Error for malformed versioned decisions.
 */
export function runtimeEnvironment(): NodeJS.ProcessEnv {
  const environment = process.env;
  if (environment.NODE_ENV === "test") return environment;
  if (localAuthDevelopment()) {
    // Public readers use only the publishable key. Preserve exact URL allowlists, including empty ones.
    const fields = [
      "NEXT_PUBLIC_APP_ORIGIN",
      ...localScope.fields,
      "PUBLIC_MEDIA_IMAGE_HOSTS",
      "PUBLIC_TEAM_IMAGE_HOSTS",
      "PUBLIC_TEAM_LINK_HOSTS",
    ];
    const scoped = Object.fromEntries(fields.map((key) => [key, environment[key]]));
    const gates = new Set([
      ...localScope.underTest.map((name) => `${name}_REVIEWED`),
      "PUBLIC_PLAN_PROJECTION_REVIEWED",
      "PUBLIC_PLAN_PRESENTATION_REVIEWED",
      "PUBLIC_CONTACT_SETTINGS_PROJECTION_REVIEWED",
      "PUBLIC_CONTACT_SETTINGS_PRESENTATION_REVIEWED",
      "PUBLIC_CONTENT_READ_REVIEWED",
      "PUBLIC_CONTENT_SQL_REVIEWED",
      "PUBLIC_PORTFOLIO_MEDIA_SQL_REVIEWED",
      "PUBLIC_FAQ_PROJECTION_REVIEWED",
      "PUBLIC_FAQ_PRESENTATION_REVIEWED",
      "PUBLIC_LEGAL_PROJECTION_REVIEWED",
      "PUBLIC_LEGAL_PRESENTATION_REVIEWED",
      "PUBLIC_LEGAL_HISTORY_REVIEWED",
      "PUBLIC_MEDIA_PROJECTION_REVIEWED",
      "PUBLIC_MEDIA_PRIVACY_CSP_REVIEWED",
      "PUBLIC_MEDIA_IDENTITIES_SQL_REVIEWED",
      "PUBLIC_TEAM_PROJECTION_REVIEWED",
      "PUBLIC_TEAM_PRIVACY_CSP_REVIEWED",
    ]);
    const fixture = Object.fromEntries(Object.keys(reviews).map((key) => [key, gates.has(key)]));
    return projectRuntimeEnvironment({ ...scoped, NODE_ENV: "development" }, fixture);
  }
  return projectRuntimeEnvironment(environment, reviews);
}
