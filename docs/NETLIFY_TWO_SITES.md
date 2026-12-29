# Deploy the admin and public sites from one branch

Connect **two separate Netlify projects (sites)** to the same GitHub repository
and the same production branch, `main`. Each project builds its own application
folder and has its own URL, environment settings, deployment history and domain.

| Setting                                   | Admin site                                         | Public site                                        |
| ----------------------------------------- | -------------------------------------------------- | -------------------------------------------------- |
| GitHub repository                         | `visiontech-25/Stratum-stem`                       | `visiontech-25/Stratum-stem`                       |
| Production branch                         | `main`                                             | `main`                                             |
| Base directory                            | `stratum`                                          | `stratum-stem`                                     |
| Package directory                         | Leave empty; the base is the application folder    | Leave empty; the base is the application folder    |
| Build command                             | `pnpm check && pnpm build && pnpm check:artifacts` | `pnpm check && pnpm build && pnpm check:artifacts` |
| Publish directory                         | `.next`                                            | `.next`                                            |
| Configuration read from the repository    | `stratum/netlify.toml`                             | `stratum-stem/netlify.toml`                        |
| Functions directory, relative to the base | `netlify/functions`                                | Next.js routes handled by Netlify's adapter        |
| Application origin variable               | `APP_ORIGIN`                                       | `NEXT_PUBLIC_APP_ORIGIN`                           |

The configuration files already contain the base directories, build commands,
publish directories, Node.js `24.11.1` and pnpm `12.16.1`. Select the matching base
in Netlify's import settings so Netlify can discover that application's file.
The configuration-file row above identifies the file Netlify reads automatically.

## 1. Connect GitHub

1. Sign in to Netlify and select the team that should own both sites.
2. Choose the dashboard option to import an existing project from GitHub.
3. Authorize Netlify to access `visiontech-25/Stratum-stem`. This repository is
   private, so it must be included in the GitHub integration's permitted repositories.
4. Select `visiontech-25/Stratum-stem` from the repository list.

## 2. Create the admin site

1. Choose an available project name, for example `stratum-admin`.
2. Select **`main`** as the production branch.
3. Enter **`stratum`** as the base directory.
4. Leave the package directory empty because the base already contains the app.
5. Confirm the build command is
   **`pnpm check && pnpm build && pnpm check:artifacts`**.
6. Confirm the publish directory is **`.next`**. Netlify resolves this inside
   `stratum`, so this site's production output is `stratum/.next`.
7. The admin configuration sets `netlify/functions` as the functions directory;
   Netlify resolves it inside `stratum` as well.
8. Add this site's environment configuration using the variable names from
   `stratum/.env.example`. Enter real values through Netlify's environment settings.
   Set `APP_ORIGIN` to the admin site's actual HTTPS origin, without a path.
9. Create/deploy this project. If its URL is assigned during creation, update
   `APP_ORIGIN` to that URL and deploy again after saving the setting.
10. Open its build log and confirm it builds from `stratum`, reads
    `stratum/netlify.toml`, and uses the supported Next.js runtime adapter.

## 3. Create the public site

1. Return to Netlify's dashboard and import **another** project from GitHub.
2. Select **the same** repository, `visiontech-25/Stratum-stem`.
3. Choose an available project name, for example `stratum-public`.
4. Select **`main`** as the production branch again.
5. Enter **`stratum-stem`** as the base directory.
6. Leave the package directory empty because the base already contains the app.
7. Confirm the build command is
   **`pnpm check && pnpm build && pnpm check:artifacts`**.
8. Confirm the publish directory is **`.next`**. Netlify resolves this inside
   `stratum-stem`, so this site's production output is `stratum-stem/.next`.
9. Add this site's environment configuration using the variable names from
   `stratum-stem/.env.example`. Set `NEXT_PUBLIC_APP_ORIGIN` to the public site's
   actual HTTPS origin, without a path. Variables prefixed `NEXT_PUBLIC_` are
   visible to browsers; only put public configuration in them.
10. Create/deploy this project. If its URL is assigned during creation, update
    `NEXT_PUBLIC_APP_ORIGIN` to that URL and deploy again after saving the setting.
11. Open its build log and confirm it builds from `stratum-stem`, reads
    `stratum-stem/netlify.toml`, and uses the supported Next.js runtime adapter.

Keep each site's environment settings separate. Server credentials for admin
integrations belong to the admin project. Both sites can connect to the same
Supabase project through their existing application configuration and permissions.
Set `SUPABASE_DATABASE_URL` and `SUPABASE_DATABASE_CA_PEM` once on the admin site;
selected SQL workflows supply only their own restricted `*_DATABASE_USER/PASSWORD`.
The public site uses the same project's HTTPS API URL and forwards private SQL
actions to admin; SQL login credentials belong only on the admin site.

Environment variable names are identical locally and on Netlify. In each Netlify
project, open its environment-variable settings and enter the names from that
application's example. The admin example already contains the shared,
credential-free PostgreSQL endpoint and public CA. Copy the certificate value
as PEM text; the example uses quoted escaped newlines for dotenv storage.
Add the existing restricted LOGIN credentials from the ignored local file to
the admin site's private settings; passwords are not in the versioned example.
Replace all local origins with the real HTTPS admin/public origins and redeploy
after saving. [The remaining-setting checklist](REMAINING_ENV_VALUES.md) explains
the still-blank values. Supabase Auth's Brevo SMTP login and SMTP key belong in
Supabase's custom SMTP panel; the applications do not read those SMTP settings
from Netlify.

## 4. Give each site its own domain

1. Open the admin project's domain settings and add the domain you own for it.
2. Open the public project's domain settings and add its separate domain.
3. Follow Netlify's DNS instructions for each domain and wait for HTTPS activation.
4. Set admin `APP_ORIGIN` and public `NEXT_PUBLIC_APP_ORIGIN` to their respective
   final HTTPS origins, then redeploy each site after saving its setting.
5. In Supabase Authentication, allow the exact approved application callback URLs
   for both sites. Each app implements `/auth/callback`; the public app also
   implements `/auth/recovery/callback` for account recovery. Use the actual
   chosen domains. Google's provider callback remains the callback supplied by
   Supabase for the existing Google integration.

For example, `https://admin.example.com` and `https://www.example.com` illustrate
two separate origins. These are placeholders, not configured production domains.

## 5. Understand updates from `main`

Commit and push changes to `main` as usual. Both Netlify projects watch that branch,
and each builds its own configured application folder when a deploy is scheduled.
They have independent deployment histories, build settings and rollback controls.

Netlify may skip a build when it detects no changes relevant to that project.
After a shared change, check the deployed Git commit on each project and trigger
a deploy for either project that needs the update. The branch stays `main` for both.

## 6. Check the result

1. Confirm Netlify shows two projects connected to the same repository and `main`.
2. Check their base directories: admin `stratum`, public `stratum-stem`.
3. Open both assigned URLs and confirm each displays its intended application.
4. Check each project's deployed commit and build result independently.
5. Verify authentication and protected admin access after the remaining Supabase
   setup and activation checks are complete. A successful hosting build alone
   does not establish working database permissions, owner access or payments.

Tests remain in GitHub and run during `pnpm check`. Production publishing uses
the app's `.next` output, with test files excluded by the existing Next.js tracing
configuration and production-artifact checks. Real environment files remain ignored;
the examples with nonsecret local defaults and blank credentials remain available in GitHub.
Replace local origins and namespaces with the correct production values before deployment.

See [activation checks](VERIFICATION_NEXT_STEPS.md) for the remaining live setup.
Netlify documents [monorepo configuration](https://docs.netlify.com/build/configure-builds/monorepos/)
and [configuration-file settings](https://docs.netlify.com/build/configure-builds/file-based-configuration/).
