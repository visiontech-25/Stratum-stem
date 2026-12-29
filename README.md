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

Both applications include an `.env.example` with nonsecret local defaults and
blank credentials. Review decisions live in each site's `src/lib/runtime-reviews.json`;
the cleanup preserves existing decisions and security checks. Create real credentials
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
merchant/API setup and implementation. Supabase Auth uses Brevo SMTP for sign-in
and account creation. Inquiry, invitation and billing/payment notices use Brevo
transactional API keys configured in the private admin application. Their key
fields are retained; automatic delivery requires credentials and verified reviews.
Auth email delivery and
MQTT still require live verification. The hosted Supabase
SQL and permissions are installed and
match the local reference. The permanent superuser and application authenticator
are established, the owner-only exemption is installed, and bootstrap is closed.
Live application sign-in still requires configured credentials and genuine runtime reviews.

See [local workflows](docs/LOCAL_WORKFLOWS.md),
[activation checks](docs/VERIFICATION_NEXT_STEPS.md) and
[SQL installation order](docs/SUPABASE_REMAINING_INSTALLATION.md).
See [hosted Supabase status and remaining setup](docs/SUPABASE_HOSTED_STATUS.md)
and [the Upstash connection steps](stratum/redis-setup.md).
See [credential sources, login destinations, Brevo SMTP and owner/TOTP steps](docs/ENVIRONMENT_AND_OWNER_SETUP.md).
See [the complete admin/public environment variable reference](docs/ENV_VARIABLE_REFERENCE.md)
for every template field, its source, format and matching local file.
See [versioned review decisions](docs/RUNTIME_REVIEW_REFERENCE.md) for prerequisite
evidence. The environment inventories now contain 176 admin and 39 public fields.
For permanent-owner status, required sign-in variables,
Brevo confirmation keys and landing media placement, see
[the focused setup checklist](docs/OWNER_SIGNIN_MEDIA_CHECKLIST.md).
