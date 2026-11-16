# Stratum Stem

One source repository containing two independently deployable Next.js applications
and the operator-owned Supabase SQL.

| Folder         | Purpose                                                             |
| -------------- | ------------------------------------------------------------------- |
| `stratum`      | Private administration and server-owned integrations                |
| `stratum-stem` | Public website and customer application                             |
| `supabase`     | Database migrations, permissions, bootstrap and synthetic SQL tests |
| `tools`        | Repository verification tools, outside both deployment roots        |
| `docs`         | Setup, security and integration documentation                       |

Use Node.js 24.11.1 or a supported Node 24 release and pnpm 12.16.1, as pinned in
each application's manifest. From either application folder, install with
`pnpm install --frozen-lockfile`, then run `pnpm check` and `pnpm build`.

Both applications include a blank `.env.example`. Create real configuration
locally or through the hosting provider's secret settings; real environment files,
credentials, installed dependencies, build output and local history are ignored.

Tests remain versioned for verification. They may run in the build environment;
the hosting configuration publishes production output and the Next.js server traces
explicitly exclude application test files, test configurations and SQL test runners.
After building both applications, run `node tools/check-production-artifacts.mjs`
to check server trace and artifact filenames for test material.

Configure each hosting site's base directory as its own application folder and use
its existing `netlify.toml`. This repository does not introduce a third backend site.

Live setup is still in progress. Google Pay uses the existing Paystack hosted card
checkout path. Daraja Till confirmation and phone payment prompts require the actual
merchant/API setup and implementation. Email delivery and MQTT configuration are
deferred by the owner. Supabase initialization is local; hosted SQL and permanent-owner
establishment still require verified identity, current TOTP and genuine reviews.

See [local workflows](docs/LOCAL_WORKFLOWS.md),
[activation checks](docs/VERIFICATION_NEXT_STEPS.md) and
[SQL installation order](docs/SUPABASE_REMAINING_INSTALLATION.md).
