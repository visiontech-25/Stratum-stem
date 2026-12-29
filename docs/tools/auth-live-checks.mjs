/** Bounded read-only Auth, Redis and restricted SQL probes; never activates routes or prints provider details. */
import { checkServerIdentity } from "node:tls";

const networkCodes = new Set([
  "ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT",
  "CERT_HAS_EXPIRED", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "SELF_SIGNED_CERT_IN_CHAIN",
]);

function failure(error) {
  const code = error?.code ?? error?.cause?.code;
  return networkCodes.has(code) ? code : "CONNECTION_FAILED";
}

/** Split the application's fixed catalog-only authority conjunction into named diagnostic predicates.
 * @param {string} sql Literal SELECT ... AS allowed copied from the actual staff-session module.
 * @returns {string} Catalog-only SELECT reporting twelve Boolean checks; contains no user values.
 * @throws Error if the SQL structure changes, rather than guessing or running partial predicates.
 */
export function staffAuthorityDiagnostics(sql) {
  const match = /^\s*SELECT\s+([\s\S]+)\s+AS allowed\s*$/i.exec(sql);
  if (!match || sql.includes(";")) throw new Error("Runtime authority structure changed");
  const expression = match[1];
  const parts = [];
  let depth = 0, quoted = false, start = 0;
  for (let i = 0; i < expression.length; i++) {
    const character = expression[i];
    if (character === "'") {
      if (quoted && expression[i + 1] === "'") { i++; continue; }
      quoted = !quoted;
    }
    if (quoted) continue;
    if (character === "(") depth++;
    if (character === ")") depth--;
    if (depth === 0 && /^\sAND\s/i.test(expression.slice(i))) {
      parts.push(expression.slice(start, i).trim());
      i += 4;
      start = i;
    }
  }
  parts.push(expression.slice(start).trim());
  const names = ["capability_role", "separate_login", "login_role_attributes", "capability_role_attributes", "login_memberships", "schema_ownership", "relation_ownership", "function_ownership", "schema_privileges", "direct_data_privileges", "exact_function_count", "function_privileges"];
  if (quoted || depth !== 0 || parts.length !== names.length) throw new Error("Runtime authority structure changed");
  return `SELECT ${parts.map((part, index) => `(${part}) AS ${names[index]}`).join(",\n")}`;
}

/** Identify catalog functions rejected by the application's last authority predicate.
 * @param {string} sql Actual staff authority SQL, first validated by staffAuthorityDiagnostics.
 * @returns {string} Bounded catalog SELECT of function names and Boolean security attributes only.
 * @throws Error when the predicate structure changes. Never reads application or Auth user records.
 */
export function staffFunctionPrivilegeDiagnostics(sql) {
  staffAuthorityDiagnostics(sql);
  const clause = sql.slice(sql.lastIndexOf("AND NOT EXISTS ("));
  const match = /^AND NOT EXISTS \(\s*SELECT 1 ([\s\S]+)\) AS allowed\s*$/.exec(clause);
  if (!match) throw new Error("Runtime function predicate changed");
  return `SELECT DISTINCT n.nspname AS schema_name, p.proname AS function_name,
    p.prosecdef AS security_definer, (p.proowner = 'stratum_migrator'::regrole) AS owner_valid,
    (p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=pg_catalog']::text[]) AS search_path_valid,
    pg_catalog.has_function_privilege(caller.oid,p.oid,'EXECUTE WITH GRANT OPTION') AS grant_option
    ${match[1]} LIMIT 20`;
}

async function jsonResponse(response, maximumBytes) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing response");
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > maximumBytes) throw new Error("Oversized response");
      chunks.push(part.value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** Validate private inputs even when reviews keep the real application disabled.
 * @param {Function} parse Pure application configuration parser; must not construct clients or perform operations.
 * @param {object} environment Private server settings; never changed or logged.
 * @param {string[]} names Known review/input names discovered from the actual parser.
 * @returns {object} Actual state plus a separately validated private parser result for diagnostic use only.
 * @throws The parser's configuration error for malformed inputs; callers must expose setting names only.
 */
export function evaluateAuthConfiguration(parse, environment, names) {
  const state = parse(environment).state;
  const validationEnvironment = { ...environment };
  for (const name of names)
    if (name.endsWith("_REVIEWED")) validationEnvironment[name] = "true";
  const validatedConfiguration = parse(validationEnvironment);
  return { state, credentialValidationState: validatedConfiguration.state, validatedConfiguration };
}

/** Check provider connectivity without passwords, user sessions, counter writes or SQL mutations.
 * @param {object} configuration Validated private staff/account parser result; retained only in this process.
 * @param {object} dependencies Injected fetch and optional pg Client/authority SQL for the admin probe.
 * @returns {Promise<object>} Fixed status codes and Boolean results only; raw errors, responses and inputs never escape.
 * Every HTTP call has a five-second deadline and refuses redirects. Admin SQL uses verified TLS,
 * bounded queries, BEGIN READ ONLY and ROLLBACK. Passing probes do not verify CAPTCHA, MFA or live sign-in.
 */
export async function checkLiveAuthConnections(configuration, dependencies = {}) {
  const fetcher = dependencies.fetch ?? fetch;
  const results = {};
  try {
    const response = await fetcher(`${configuration.supabaseUrl}/auth/v1/.well-known/jwks.json`, {
      headers: { apikey: configuration.publishableKey },
      redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      results.supabase = { state: "failed", reason: response.status === 401 || response.status === 403 ? "CHECK_PROJECT_PUBLISHABLE_KEY" : "AUTH_ENDPOINT_UNAVAILABLE" };
    } else {
      const body = await jsonResponse(response, 65536);
      results.supabase = Array.isArray(body?.keys)
        ? { state: "passed", signingKeysPublished: body.keys.length > 0 }
        : { state: "failed", reason: "INVALID_AUTH_RESPONSE" };
    }
  } catch (error) {
    results.supabase = { state: "failed", reason: failure(error) };
  }
  try {
    const response = await fetcher(configuration.rateLimitUrl, {
      method: "POST",
      headers: { Authorization: `Bearer ${configuration.rateLimitToken}`, "Content-Type": "application/json" },
      // Uses the same command family as the application's atomic rate limiter, without writing keys.
      body: JSON.stringify(["EVAL", "return 1", 0]),
      redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      results.redis = { state: "failed", reason: response.status === 401 || response.status === 403 ? "CHECK_UPSTASH_TOKEN_AND_PERMISSIONS" : "REDIS_ENDPOINT_UNAVAILABLE" };
    } else {
      const body = await jsonResponse(response, 2048);
      results.redis = body?.result === 1 && !Object.hasOwn(body, "error")
        ? { state: "passed", nonmutatingEvalAllowed: true }
        : { state: "failed", reason: "CHECK_UPSTASH_TOKEN_AND_PERMISSIONS" };
    }
  } catch (error) {
    results.redis = { state: "failed", reason: failure(error) };
  }
  if (configuration.databaseUrl && dependencies.Client && dependencies.authorityCheck) {
    let client;
    try {
      const url = new URL(configuration.databaseUrl);
      client = new dependencies.Client({
        host: configuration.databaseHostname, port: Number(url.port || 5432),
        database: url.pathname.slice(1), user: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
        application_name: "stratum-auth-readiness", options: "",
        ssl: { ca: configuration.databaseCa, rejectUnauthorized: true,
          checkServerIdentity: (_host, certificate) => checkServerIdentity(configuration.databaseHostname, certificate) },
        sslnegotiation: "postgres", connectionTimeoutMillis: 5000, statement_timeout: 5000,
        query_timeout: 6000, lock_timeout: 2000, idle_in_transaction_session_timeout: 5000,
      });
      client.on("error", () => undefined);
      await client.connect();
      await client.query("BEGIN READ ONLY");
      await client.query("SET LOCAL ROLE stratum_admin");
      const checked = await client.query(dependencies.authorityCheck);
      results.database = checked.rows.length === 1 && checked.rows[0].allowed === true
        ? { state: "passed", restrictedAuthorityVerified: true }
        : { state: "failed", reason: "STAFF_SQL_AUTHORITY_MISMATCH" };
      if (results.database.state === "failed" && dependencies.authorityDiagnostics) {
        const diagnostics = await client.query(dependencies.authorityDiagnostics);
        if (diagnostics.rows.length === 1)
          results.database.failedChecks = Object.entries(diagnostics.rows[0]).filter(([, passed]) => passed !== true).map(([name]) => name);
      }
      if (results.database.failedChecks?.includes("function_privileges") && dependencies.functionPrivilegeDiagnostics) {
        const functions = await client.query(dependencies.functionPrivilegeDiagnostics);
        results.database.rejectedFunctions = functions.rows.map((row) => ({
          schema: row.schema_name, function: row.function_name,
          securityDefiner: row.security_definer === true, ownerValid: row.owner_valid === true,
          searchPathValid: row.search_path_valid === true, grantOption: row.grant_option === true,
        }));
      }
      await client.query("ROLLBACK");
    } catch (error) {
      const reasons = { "28P01": "CHECK_STAFF_DATABASE_CREDENTIALS", "42501": "CHECK_STAFF_DATABASE_GRANTS", "3D000": "CHECK_SUPABASE_DATABASE_URL" };
      results.database = { state: "failed", reason: reasons[error?.code] ?? failure(error) };
    } finally {
      if (client) await client.end().catch(() => undefined);
    }
  }
  return results;
}
