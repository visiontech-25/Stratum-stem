/** Reports missing authentication setting names using the actual app parsers, never values.
 * Usage: node docs/tools/check-auth-readiness.mjs admin|public [--local|--live]
 * The default checks an empty synthetic environment. --local explicitly loads that app's
 * local configuration and requires the owner's permission under the project's secret rules.
 * Credential formats are also checked with review gates projected in memory for the pure parser;
 * this never enables application routes or asserts that a live review passed.
 * --live additionally makes bounded read-only provider/SQL probes using local settings.
 * No setting, account, database row or review flag is changed. Exit 0 means parser-ready
 * with the login presentation review present; request/provider/database checks are still required.
 * Exit 1 means incomplete/invalid configuration; 2 means the diagnostic could not run.
 */
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkLiveAuthConnections, evaluateAuthConfiguration, staffAuthorityDiagnostics, staffFunctionPrivilegeDiagnostics } from "./auth-live-checks.mjs";

const workspace = fileURLToPath(new URL("../../", import.meta.url));
const [application, mode, ...extra] = process.argv.slice(2);
if (
  !["admin", "public"].includes(application) ||
  (mode && !["--local", "--live"].includes(mode)) ||
  extra.length
) {
  process.stderr.write(
    "Use admin|public and optionally --local or --live. No configuration was inspected.\n",
  );
  process.exitCode = 2;
} else {
  try {
    const root = resolve(
      workspace,
      application === "admin" ? "stratum" : "stratum-stem",
    );
    const require = createRequire(resolve(root, "package.json"));
    const ts = require("typescript");
    const foundationSource = await readFile(
      resolve(root, "src/lib/configuration.ts"),
      "utf8",
    );
    const runtimeSource = await readFile(
      resolve(
        root,
        `src/lib/${application === "admin" ? "staff" : "account"}-runtime-configuration.ts`,
      ),
      "utf8",
    );
    const fields = new Set();
    const inspect = (source) => {
      const file = ts.createSourceFile(
        "configuration.ts",
        source,
        ts.ScriptTarget.Latest,
        true,
      );
      const visit = (node) => {
        if (
          ts.isStringLiteral(node) &&
          /^(?:APP_ORIGIN|SUPABASE_[A-Z_]+|STAFF_[A-Z_]+|ACCOUNT_[A-Z_]+|NEXT_PUBLIC_[A-Z_]+)$/.test(
            node.text,
          )
        )
          fields.add(node.text);
        if (
          ts.isPropertyAccessExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === "environment"
        )
          fields.add(node.name.text);
        ts.forEachChild(node, visit);
      };
      visit(file);
    };
    inspect(foundationSource);
    inspect(runtimeSource);
    const compile = (source) =>
      ts.transpileModule(source, {
        compilerOptions: {
          module: ts.ModuleKind.ES2022,
          target: ts.ScriptTarget.ES2022,
        },
      }).outputText;
    const moduleUrl = (source) =>
      `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
    const foundationUrl = moduleUrl(compile(foundationSource));
    let compiledRuntime = compile(runtimeSource).replace(
      /from ["']\.\/configuration["']/g,
      `from "${foundationUrl}"`,
    );
    if (application === "admin") {
      fields.add("STAFF_PAGE_ADMISSION_REVIEWED");
      const databaseSource = await readFile(
        resolve(root, "src/lib/supabase-database-configuration.ts"),
        "utf8",
      );
      const databaseUrl = moduleUrl(compile(databaseSource));
      const boundarySource = await readFile(
        resolve(root, "src/lib/admin-runtime-boundary.ts"),
        "utf8",
      );
      const boundaryUrl = moduleUrl(
        compile(boundarySource).replace(
          /from ["']\.\/supabase-database-configuration["']/g,
          `from "${databaseUrl}"`,
        ),
      );
      compiledRuntime = compiledRuntime.replace(
        /from ["']\.\/admin-runtime-boundary["']/g,
        `from "${boundaryUrl}"`,
      );
      compiledRuntime = compiledRuntime.replace(
        /from ["']\.\/supabase-database-configuration["']/g,
        `from "${databaseUrl}"`,
      );
      fields.delete("STAFF_DATABASE_URL");
      fields.delete("STAFF_DATABASE_CA_PEM");
      for (const name of [
        "SUPABASE_DATABASE_URL",
        "SUPABASE_DATABASE_CA_PEM",
        "STAFF_DATABASE_USER",
        "STAFF_DATABASE_PASSWORD",
      ])
        fields.add(name);
    } else {
      const presentationSource = await readFile(
        resolve(root, "src/lib/account-initiation-presentation.ts"),
        "utf8",
      );
      if (
        !presentationSource.includes(
          "environment.ACCOUNT_INITIATION_PRESENTATION_REVIEWED",
        )
      )
        throw new Error("Login presentation review changed");
      fields.add("ACCOUNT_INITIATION_PRESENTATION_REVIEWED");
    }
    const runtime = await import(moduleUrl(compiledRuntime));
    let environment = {};
    if (mode === "--local" || mode === "--live") {
      const nextRequire = createRequire(require.resolve("next/package.json"));
      const quiet = {
        info() {},
        error() {
          throw new Error("Configuration loading failed");
        },
      };
      nextRequire("@next/env").loadEnvConfig(root, false, quiet, true);
      environment = process.env;
    }
    const reviewSource = await readFile(
      resolve(root, "src/lib/runtime-environment.ts"),
      "utf8",
    );
    const reviews = JSON.parse(
      await readFile(resolve(root, "src/lib/runtime-reviews.json"), "utf8"),
    );
    const projection = await import(
      moduleUrl(
        compile(reviewSource)
          .replace(/import ["']server-only["'];?/g, "")
          .replace(
            /import reviews from ["']\.\/runtime-reviews\.json["'];?/g,
            "const reviews = {};",
          )
          .replace(
            /import aliases from ["']\.\/runtime-aliases\.json["'];?/g,
            `const aliases = ${await readFile(resolve(root, "src/lib/runtime-aliases.json"), "utf8")};`,
          ),
      )
    );
    environment = projection.projectRuntimeEnvironment(environment, reviews);
    if (
      application === "admin" &&
      environment.ADMIN_RUNTIME_MODEL === "shared-private"
    ) {
      for (const name of [
        "ADMIN_SHARED_RUNTIME_REVIEWED",
        "ADMIN_DATABASE_TLS_REVIEWED",
        "ADMIN_PUBLIC_BOUNDARY_REVIEWED",
      ])
        fields.add(name);
    }
    const names = [...fields].sort();
    const pendingReviews = names.filter(
      (name) =>
        name.endsWith("_REVIEWED") &&
        environment[name] !== "true" &&
        !(
          application === "admin" &&
          environment.ADMIN_RUNTIME_MODEL === "shared-private" &&
          name === "STAFF_TLS_ISOLATION_REVIEWED"
        ),
    );
    const missingSettings = names.filter(
      (name) => !name.endsWith("_REVIEWED") && !environment[name],
    );
    let state = "invalid";
    let credentialValidationState = "invalid";
    let validatedConfiguration;
    let invalidSettings = [];
    try {
      const parse =
        application === "admin"
          ? runtime.readStaffRuntimeConfiguration
          : runtime.readAccountRuntimeConfiguration;
      // Review gates intentionally disable the application, but must not hide malformed
      // inputs from this configuration-only check. This parser constructs no clients.
      state = parse(environment).state;
      ({ state, credentialValidationState, validatedConfiguration } = evaluateAuthConfiguration(parse, environment, names));
    } catch (error) {
      // Only recognized field names may leave this process, even if an exception contains private input.
      invalidSettings = names.filter(
        (name) => error instanceof Error && error.message.includes(name),
      );
      if (application === "admin" && error instanceof Error) {
        if (error.message.includes("STAFF_DATABASE_URL"))
          invalidSettings.push(
            "SUPABASE_DATABASE_URL",
            "STAFF_DATABASE_USER",
            "STAFF_DATABASE_PASSWORD",
          );
        if (error.message.includes("STAFF_DATABASE_CA_PEM"))
          invalidSettings.push("SUPABASE_DATABASE_CA_PEM");
        invalidSettings = [...new Set(invalidSettings)];
      }
    }
    let liveChecks;
    if (mode === "--live" && credentialValidationState === "enabled") {
      const dependencies = {};
      if (application === "admin") {
        const sessionSource = await readFile(resolve(root, "src/lib/staff-session-database.ts"), "utf8");
        const file = ts.createSourceFile("staff-session-database.ts", sessionSource, ts.ScriptTarget.Latest, true);
        const visit = (node) => {
          if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === "authorityCheck" && ts.isNoSubstitutionTemplateLiteral(node.initializer))
            dependencies.authorityCheck = node.initializer.text;
          ts.forEachChild(node, visit);
        };
        visit(file);
        if (!dependencies.authorityCheck) throw new Error("Runtime authority check changed");
        dependencies.authorityDiagnostics = staffAuthorityDiagnostics(dependencies.authorityCheck);
        dependencies.functionPrivilegeDiagnostics = staffFunctionPrivilegeDiagnostics(dependencies.authorityCheck);
        dependencies.Client = require("pg").Client;
      }
      liveChecks = await checkLiveAuthConnections(validatedConfiguration, dependencies);
    }
    process.stdout.write(
      JSON.stringify(
        {
          application,
          mode: mode ?? "synthetic-empty",
          scope: mode === "--live" ? "read-only-provider-probes" : "configuration-only",
          state,
          credentialValidationState,
          missingSettings,
          pendingReviews,
          invalidSettings,
          ...(liveChecks ? { liveChecks } : {}),
        },
        null,
        2,
      ) + "\n",
    );
    process.exitCode =
      state === "enabled" && pendingReviews.length === 0 ? 0 : 1;
  } catch {
    process.stderr.write(
      "Authentication readiness diagnostic failed; details withheld. No settings were changed.\n",
    );
    process.exitCode = 2;
  }
}
