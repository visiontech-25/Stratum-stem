/** Operator-only SQL preparation; contains no credentials and executes no SQL. */

/**
 * Scopes fixed private grants and schema-wide revocations to their existing owner.
 * @param {string} statement One semicolon-terminated production SQL statement.
 * @param {"operator" | "stratum_migrator"} currentRole The source's effective role.
 * @returns {string} Equivalent SQL, restoring the operator after private privilege changes.
 * @throws {Error} For an unsupported operator privilege change involving app_private.
 * @example scopeInstallPrivileges("REVOKE ALL ON SCHEMA app_private FROM stratum_customer;", "operator")
 */
export function scopeInstallPrivileges(statement, currentRole) {
  if (!["operator", "stratum_migrator"].includes(currentRole)) {
    throw new Error("Unknown installation role.");
  }
  if (currentRole === "stratum_migrator") return statement;
  const sql = statement
    .replace(/^(?:\s|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)+/, "")
    .trim();
  if (!/^(?:GRANT|REVOKE)\b/i.test(sql) || !/\bapp_private\b/i.test(sql))
    return statement;
  if (/^GRANT\b/i.test(sql)) {
    const grant =
      /^GRANT (USAGE ON SCHEMA|EXECUTE ON FUNCTION) ([\s\S]+?) TO (stratum_[a-z0-9_]+(?:\s*,\s*stratum_[a-z0-9_]+)*)\s*;$/i.exec(
        sql,
      );
    const functionTarget =
      "app_private\\.[a-z][a-z0-9_]*\\((?:[a-z][a-z0-9_]*(?:\\[\\])?(?:\\s*,\\s*[a-z][a-z0-9_]*(?:\\[\\])?)*)?\\)";
    const validTargets =
      grant &&
      (grant[1].toUpperCase() === "USAGE ON SCHEMA"
        ? grant[2] === "app_private"
        : new RegExp(
            `^${functionTarget}(?:\\s*,\\s*${functionTarget})*$`,
            "i",
          ).test(grant[2]));
    if (!validTargets)
      throw new Error("Unsupported operator grant involving app_private.");
    // Preserve every target, signature and grantee from the pinned source verbatim.
    return `SET LOCAL ROLE stratum_migrator;\n${statement.trim()}\nRESET ROLE;`;
  }
  const match =
    /^REVOKE ALL ON (SCHEMA|ALL (?:TABLES|SEQUENCES|FUNCTIONS) IN SCHEMA) ((?:app_private|app_auth_bridge)(?:\s*,\s*(?:app_private|app_auth_bridge))*) FROM (stratum_[a-z0-9_]+(?:\s*,\s*stratum_[a-z0-9_]+)*)\s*;$/i.exec(
      sql,
    );
  if (!match)
    throw new Error("Unsupported operator revocation involving app_private.");
  const schemas = match[2]
    .split(",")
    .map((schema) => schema.trim().toLowerCase());
  if (new Set(schemas).size !== schemas.length)
    throw new Error("Duplicate revocation schema.");
  return schemas
    .map((schema) => {
      const revoke = `REVOKE ALL ON ${match[1]} ${schema} FROM ${match[3]};`;
      // Hosted postgres is not a superuser and deliberately cannot inherit the migrator.
      return schema === "app_private"
        ? `SET LOCAL ROLE stratum_migrator;\n${revoke}\nRESET ROLE;`
        : revoke;
    })
    .join("\n");
}
