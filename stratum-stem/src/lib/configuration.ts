export const CONFIGURATION_FIELDS = [
  "NEXT_PUBLIC_APP_ORIGIN",
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
] as const;

type Environment = Readonly<Record<string, string | undefined>>;

export class ConfigurationError extends Error {
  constructor(fields: readonly string[]) {
    super(
      `Invalid foundation configuration: check ${fields.join(", ")}. Values are withheld; authentication remains disabled.`,
    );
    this.name = "ConfigurationError";
  }
}

function origin(value: string, field: string): string {
  try {
    const url = new URL(value);
    const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== "/" ||
      (url.protocol !== "https:" && !(loopback && url.protocol === "http:")) ||
      (!loopback && !url.hostname.includes("."))
    )
      throw new Error("Invalid origin");
    return url.origin;
  } catch {
    throw new ConfigurationError([field]);
  }
}

function publishableKey(value: string, field: string): string {
  if (/^sb_publishable_[A-Za-z0-9_-]{16,}$/.test(value)) return value;
  // Legacy anon-key shape is supported, but parsing a JWT here is not identity verification.
  try {
    const parts = value.split(".");
    if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part)))
      throw new Error("Invalid key");
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as {
      role?: unknown;
    };
    if (payload.role !== "anon") throw new Error("Not a publishable key");
    return value;
  } catch {
    throw new ConfigurationError([field]);
  }
}

export function readFoundationConfiguration(environment: Environment) {
  const values = CONFIGURATION_FIELDS.map((field) => environment[field]?.trim() ?? "");
  if (values.every((value) => value === ""))
    return { state: "unconfigured", authenticationEnabled: false } as const;
  const missing = CONFIGURATION_FIELDS.filter((_, index) => values[index] === "");
  if (missing.length) throw new ConfigurationError(missing);
  return {
    state: "configured",
    authenticationEnabled: false,
    appOrigin: origin(values[0], CONFIGURATION_FIELDS[0]),
    supabaseUrl: origin(values[1], CONFIGURATION_FIELDS[1]),
    publishableKey: publishableKey(values[2], CONFIGURATION_FIELDS[2]),
  } as const;
}
