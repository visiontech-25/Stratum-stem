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

Both applications include an `.env.example` with verified nonsecret local defaults,
blank credentials and explicitly disabled review switches. Create real credentials
locally or through the hosting provider's secret settings; real environment files,
credentials, installed dependencies, build output and local history are ignored.

Tests remain versioned for verification. They may run in the build environment;
the hosting configuration publishes production output and the Next.js server traces
explicitly exclude application test files, test configurations and SQL test runners.
After building both applications, run `node tools/check-production-artifacts.mjs`
to check server trace and artifact filenames for test material.

Create two Netlify sites connected to this repository's `main` branch:

| Site            | Base directory | Configuration file          |
| --------------- | -------------- | --------------------------- |
| Private admin   | `stratum`      | `stratum/netlify.toml`      |
| Public/customer | `stratum-stem` | `stratum-stem/netlify.toml` |

Each configuration also sets its base explicitly. Set the matching base directory
in Netlify when connecting the site so it can locate that configuration; a separate
package directory is unnecessary when it matches the base. Both publish `.next`
relative to their own base and use their own pinned dependencies and build command.
Assign each site its own domain and environment settings. Private admin credentials
belong only to the admin site. This repository does not introduce a third backend site.

Follow the [step-by-step Netlify guide](docs/NETLIFY_TWO_SITES.md) to create both
sites from `main`, configure each application's folder, and set up their domains.

Live setup is still in progress. Google Pay uses the existing Paystack hosted card
checkout path. Daraja Till confirmation and phone payment prompts require the actual
merchant/API setup and implementation. Brevo is the sole email provider; Auth uses
Brevo SMTP in Supabase, and private application notices use Brevo's transactional API.
Email delivery and MQTT still require live setup/verification. The hosted Supabase
SQL and permissions are installed and
match the local reference. Permanent-owner establishment and live sign-in still
require verified identity, current TOTP, credentials and genuine runtime reviews.

See [local workflows](docs/LOCAL_WORKFLOWS.md),
[activation checks](docs/VERIFICATION_NEXT_STEPS.md) and
[SQL installation order](docs/SUPABASE_REMAINING_INSTALLATION.md).
See [hosted Supabase status and remaining setup](docs/SUPABASE_HOSTED_STATUS.md)
and [the Upstash connection steps](stratum/redis-setup.md).
See [credential sources, login destinations, Brevo SMTP and owner/TOTP steps](docs/ENVIRONMENT_AND_OWNER_SETUP.md).
