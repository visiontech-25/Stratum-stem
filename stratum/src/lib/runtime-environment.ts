import "server-only";
import reviews from "./runtime-reviews.json";
import aliases from "./runtime-aliases.json";

/** Versioned nonsecret review decisions; values must be booleans, never credentials. */
export type RuntimeReviews = Readonly<Record<string, boolean>>;

/** Project server settings with authoritative versioned decisions, without changing the source environment.
 * @param environment Server variables; credential strings/descriptors are retained without normalization or logging.
 * @param decisions Boolean review configuration; all keys must end in _REVIEWED.
 * @returns A fresh environment; shared deployment inputs supply the existing capability parsers,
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

/** Read application settings plus versioned reviews; no authentication or activation occurs here.
 * @returns Server-only configuration input for the existing validators. Test processes keep their explicit synthetic fixtures;
 * development/production always use runtime-reviews.json and ignore legacy environment review flags.
 * @throws Error when the versioned review file is invalid. Credentials are never returned to browser components or logged.
 */
export function runtimeEnvironment(): NodeJS.ProcessEnv {
  const environment = process.env;
  return environment.NODE_ENV === "test"
    ? environment
    : projectRuntimeEnvironment(environment, reviews);
}
