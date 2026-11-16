# Stratum Stem: Build Guide (Public Site + Admin Site)

This file is the **build manual**. The Word document (`Stratum_Stem_Netlify.docx`) is the plan and structure; this file has every detail and task needed to build the platform. Work through it in order, one milestone at a time, and commit after each milestone.

**Tags used below:** **MVP** = build before launch. **Later** = add after launch once there is real demand. If something feels too complex, build the MVP version only.

**How to use this with an AI coding tool (Claude Code, Windsurf, Cursor, Antigravity):**
1. Put this file in the repo at `docs/BUILD_GUIDE.md` and tell the tool to read it first.
2. Give it ONE milestone at a time (section 14). Do not ask for the whole app in one go.
3. After each milestone, run it, test it, commit it, then move on.
4. Never paste secrets into the AI tool. Keep them in `.env.local` and Netlify environment variables.

---

## 1. Goals

1. A **public advertising site**. The **landing page presents every service, course, video and image**, plus our team and technical skills. **No login is needed to browse or to send an inquiry.** Login / Sign up exists only for customers who want to enrol, pay and use their account area.
2. A **separate admin site** where partners update links (videos, pictures), text, courses and their own profiles **without coding and without redeploying**.
3. **One superuser** (the platform owner) who alone controls settings, integrations, pricing, payment settings, partner access and anything that can affect performance.
4. A live hardware demo (ESP32 in the workshop controlled from the website) that is safe against abuse.
5. **Free-first:** start on free tiers, upgrade only when limits are reached.
6. **Links, not uploads:** images, videos and documents are added as links (YouTube, Vimeo, an image host, a share link). Nothing heavy is stored in the database. The site plays videos inside the page and also offers an "Open in YouTube" link.
7. **Payments that fit Kenya:** Paystack as the default (M-Pesa and Visa/Mastercard), plus a manual M-Pesa Till option that a partner confirms in the admin.

**Founder structure:** all six partners are equal co-founders. Admin roles below are **access levels**, not job titles. Nobody is called CEO anywhere on the site or in the admin.

**Kit policy:** Stratum Stem does **not** give kits away. Students bring their own ESP32/Arduino hardware, or ask us to source and sell them a kit (paid, separate from class fees). No plan or price includes a free kit.

---

## 2. Architecture

Two separate apps, one shared database.

```
Visitors ──► Public site (Netlify site #1) ──reads published content──┐
Customers ─► Login / Sign up (Supabase Auth) ─► /account              │
                                                                      ▼
Partners ──► Admin site  (Netlify site #2) ──reads/writes──► Supabase (Postgres + Auth)
                      │
                      └─ on Publish: calls public site /api/revalidate → pages refresh (no redeploy)

Visitors ──► Netlify Function ──► MQTT broker ──► ESP32 in workshop
Media: stored as LINKS (YouTube, Vimeo, image host) – the database holds only the URL
```

**Key idea:** content lives in the database, not in code. The public site fetches it and caches it. When an admin presses **Publish**, the admin calls a revalidate endpoint on the public site, which refreshes just the affected pages. Redeploying is only needed when **code** changes.

### 2.1 Repo layout (monorepo, pnpm workspaces)

```
stratum-stem/
  apps/
    web/                 # public site (Next.js + TypeScript)
    admin/               # admin site (Next.js + TypeScript)
  packages/
    db/                  # generated Supabase types + shared queries
    ui/                  # shared components (buttons, cards) - optional
    config/              # shared tsconfig, eslint, tailwind preset
  supabase/
    migrations/          # SQL migrations (version controlled)
    seed.sql
  firmware/
    demo-esp32/          # PlatformIO or Arduino sketch for the workshop demo
  docs/
    BUILD_GUIDE.md       # this file
  netlify.toml           # shared headers/redirects (per-site config below)
  pnpm-workspace.yaml
```

### 2.2 Why separate apps
- The admin can be locked down, hidden from search engines and deployed independently.
- A bug in the admin cannot break the public site.
- The public site stays fast and mostly static; the admin can be heavy and interactive.

---

## 3. Language and stack

**Primary language: TypeScript** for the public site, admin site, Netlify Functions and shared packages. It is to web what Dart/Flutter is to mobile apps: one language across the whole stack, strong typing (fewer bugs when six people edit), the largest ecosystem and the best AI-coding-tool support.

| Layer | Choice | Notes |
|---|---|---|
| Language | **TypeScript** | strict mode on |
| Framework (both sites) | **Next.js (App Router)** | Netlify supports it via its adapter; pin the version and test on Deploy Preview |
| Alternative for marketing pages | Astro (TypeScript) | lighter and faster if you later split the marketing site; not needed at the start |
| Styling | **Tailwind CSS** | |
| Admin UI kit | **shadcn/ui** + TanStack Table | fast to build forms/tables |
| Forms and validation | **react-hook-form + zod** | share zod schemas between site, admin and functions |
| Rich text editor (admin) | **Tiptap** | store sanitized HTML or JSON |
| Database | **Supabase Postgres** (SQL) | migrations in `supabase/migrations` |
| Auth | **Supabase Auth** | customers sign up on the public site; staff only by invite (section 5.1a) |
| Media | **Links only** | YouTube/Vimeo for video, an image host for pictures; no uploads (section 5.8) |
| Serverless | **Netlify Functions** (TypeScript) | project brief, hardware command, payment webhook, scheduled reminders |
| Hosting | **Netlify first, Cloudflare Pages as free fallback** | section 8.5 |
| Payments | **Paystack (default)**: M-Pesa and Visa/Mastercard; **manual M-Pesa Till** confirmed in admin | section 11; Stripe is not planned |
| Scheduling | **Cal.com** embed | link stored in admin settings |
| Email | **Resend** free tier (or Brevo) | notify partners and customers |
| Spam protection | **Cloudflare Turnstile** (free) | on signup, forms and the demo |
| Firmware | **C/C++** (Arduino framework or ESP-IDF); **MicroPython** optional for classes | not part of the web stack |
| Package manager | **pnpm** | |
| Tests | Vitest (unit), Playwright (end-to-end) | at least smoke tests for login, publish, brief form, payment confirmation |
| Team tools (free) | **Bitwarden** (shared passwords), **GitHub Projects** (task board) | section 17 |

---

## 4. Who is who, roles and permissions

There are **two kinds of accounts**, kept in separate tables so they can never be mixed up:

- **Staff (the cofounders):** the superuser and the other five partners. They log into the **admin site** and can also use the **customer site** to see what customers see.
- **Customers (registered users of the platform):** parents, students and clients who created an account on the public site. They can only use the **customer site** (`/account`) and the services provided or activated for them. They can never enter the admin.

Visitors with no account see the public advertisement and can send inquiries. Nobody has to log in just to look.

| Who | Account | Logs in at | What they can do |
|---|---|---|---|
| **Visitor** | none | nothing to log into | landing page, all advertisements, services, courses, videos, simulations, pricing summary, team and skills; send an inquiry; submit a project brief; book a workshop visit |
| **Customer** (registered user) | `customers` | public site, `/account` | enrol and pay, class materials, certificates, kit orders, project portal, and any private feature the team activates for them (for example dashboard access). Nothing in the admin |
| **Cofounder, viewer** | `profiles.role = viewer` | admin + customer site | edit own profile, see the dashboard; cannot edit site content |
| **Cofounder, editor** | `profiles.role = editor` | admin + customer site | edit the sections the superuser ticked (4.1); can activate customer access if given `customers` |
| **Superuser** (platform owner, exactly ONE) | `profiles.role = superuser` | admin + customer site | everything: members, roles, permissions, pricing, payment settings, integrations, deploy/cache, demo controls, delete, audit log |

How cofounders use the customer site: each cofounder keeps a **separate customer account** with a different email (or the superuser creates **test customers**, marked `is_test`) so they can sign up, pay in sandbox mode and experience the platform exactly like a customer.

### 4.1 Per-section permissions for editors

The superuser ticks which sections each editor may change:

- `site_content` (hero text, page copy, SEO, links and socials)
- `media` (add/replace picture and video links)
- `courses` (Academy course cards, schedule text, cohorts)
- `portfolio` (case studies, capabilities)
- `faq_testimonials`
- `team_page` (public team page ordering, visibility)
- `inquiries` (view project briefs and bookings, notifications)
- `customers` (view customer accounts, create test customers, **activate or revoke customer access** such as dashboard or class materials) **MVP list, Later grants**
- `billing` (confirm or reject payments; **superuser only by default**, delegate to a finance partner if you want) **MVP**
- `projects` (client project and milestone tracker) **Later**
- `inventory` (kit and component inventory, kit sourcing orders) **Later**
- `students` (student, enrollment and certificate management) **Later**

### 4.2 Superuser-only (never delegated)

These can affect performance, money or security:

- Add/invite/deactivate members; change roles and permissions
- **Pricing and plans** (what customers see and what gets billed)
- **Payment settings:** Till number, enabled payment methods, Paystack settings
- **Integrations** (Cal.com, analytics IDs, MQTT settings, stream URL, sender email, allowed media hosts, IoT dashboard link)
- **Deploy and cache:** trigger a redeploy, revalidate the whole site, clear caches
- **Demo controls:** enable/disable the live hardware demo, change rate limits, view device status
- **Bulk actions:** bulk delete, bulk import, data export
- **Audit log** and site-wide settings (domain, SEO defaults, maintenance mode)

Rule: anything that deletes data in bulk, touches money settings, or triggers builds is superuser-only. Confirming an individual payment is superuser by default and can be delegated only through the `billing` permission.

### 4.3 Enforcement
Permissions are enforced in **three places**, never only in the UI:
1. UI hides what a user cannot use (convenience only).
2. Server actions / route handlers check role and permission.
3. **Postgres Row Level Security (RLS)** blocks the write even if someone calls the API directly. This is the real lock.

### 4.4 What needs a login and what does not

| Action | Login needed? |
|---|---|
| See the landing page, services, courses, videos, simulations, pricing, team and skills | **No** |
| Choose a service and read its details | **No** |
| Send an inquiry, submit a project brief, book a workshop visit (email required) | **No** |
| Enrol in a class, pay, view `/account`, class materials, certificates, kit orders, project portal | **Yes, customer account** |
| See a private dashboard or live system data for their project | **Yes, and the team must activate it** (4.1, `customers`) |
| Edit content, courses, links, profile | **Yes, staff account (admin)** |
| Pricing, payment settings, integrations, deploys, roles | **Superuser only** |

---

## 5. Database schema (Supabase / Postgres)

Run these as migrations. Adjust names as you like.

### 5.1 Roles, profiles, permissions

```sql
create type app_role as enum ('superuser', 'editor', 'viewer');   -- STAFF roles (partners). Customers are a separate table.

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  full_name text,
  display_title text,            -- e.g. "Co-founder, IoT & Firmware Lead" (responsibility, not rank)
  bio text,
  photo_url text,                -- a LINK to the photo, not an upload
  skills text[] not null default '{}',
  links jsonb not null default '{}',   -- {"linkedin":"...","github":"..."}
  show_on_team_page boolean not null default false,
  role app_role not null default 'viewer',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Only ONE superuser can exist
create unique index one_superuser on public.profiles (role) where role = 'superuser';

create table public.member_permissions (
  user_id uuid not null references public.profiles(id) on delete cascade,
  section text not null check (section in
    ('site_content','media','courses','portfolio','faq_testimonials','team_page','inquiries','billing','customers','projects','inventory','students')),
  primary key (user_id, section)
);
```

### 5.1a Customer accounts (public sign up) and how they stay separate from staff

Customers (parents, students, clients) sign up on the **public site**. Staff (partners) are created **only by the superuser's invite** and live in `profiles`. They are different tables so a customer can never gain admin powers.

```sql
create table public.customers (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  full_name text,
  phone text,
  account_type text not null default 'parent' check (account_type in ('parent','student','client')),
  is_test boolean not null default false,   -- test accounts created by staff, excluded from analytics
  company_name text,                        -- for B2B clients
  consent_terms_at timestamptz,
  consent_privacy_at timestamptz,
  created_at timestamptz not null default now()
);

-- Every new auth user becomes a customer, unless created through the staff invite flow
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(new.raw_user_meta_data->>'staff_invite','false') <> 'true' then
    insert into customers(id, email, full_name)
    values (new.id, new.email, new.raw_user_meta_data->>'full_name');
  end if;
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
for each row execute function public.handle_new_user();

alter table public.customers enable row level security;
create policy "customer reads/updates own" on public.customers
  for all to authenticated using (id = auth.uid()) with check (id = auth.uid());
create policy "staff with students/billing permission read" on public.customers
  for select to authenticated using (public.can_edit('customers') or public.can_edit('students') or public.can_edit('billing') or public.can_edit('inquiries'));
```

Run this migration **after** section 5.2 (it uses `can_edit`).

Rules:
- The invite flow calls `auth.admin.inviteUserByEmail(email, { data: { staff_invite: 'true' } })` with the service role key, then creates the `profiles` row.
- **Staff access is decided only by an active row in `profiles`.** The `staff_invite` flag only stops a customer row being created; it grants nothing.
- The admin middleware rejects any logged-in user who has no active `profiles` row (customers land on "no access").
- Use different email addresses for a partner's staff account and any personal customer account.
- Customer sign-up requires email confirmation and a Turnstile check.

### 5.2 Helper functions (used by RLS)

```sql
create or replace function public.is_superuser()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles
                 where id = auth.uid() and role = 'superuser' and is_active);
$$;

create or replace function public.can_edit(sec text)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_superuser() or exists (
    select 1 from member_permissions mp
    join profiles p on p.id = mp.user_id
    where mp.user_id = auth.uid() and mp.section = sec
      and p.is_active and p.role = 'editor');
$$;
```

### 5.3 Protect role/active columns from self-editing

```sql
create or replace function public.protect_profile_columns()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not public.is_superuser() then
    if new.role is distinct from old.role
       or new.is_active is distinct from old.is_active
       or new.email is distinct from old.email then
      raise exception 'Only the superuser can change role, status or email';
    end if;
  end if;
  new.updated_at = now();
  return new;
end $$;

create trigger trg_protect_profile before update on public.profiles
for each row execute function public.protect_profile_columns();
```

### 5.4 Profile RLS

```sql
alter table public.profiles enable row level security;
alter table public.member_permissions enable row level security;

-- everyone logged in can read their own profile; superuser reads all
create policy "read own or all if superuser" on public.profiles
  for select to authenticated using (id = auth.uid() or public.is_superuser());

-- public team page: only active members who opted in (limited columns exposed via a view, see 5.6)
-- members update their own profile; superuser updates any
create policy "update own or superuser" on public.profiles
  for update to authenticated
  using (id = auth.uid() or public.is_superuser())
  with check (id = auth.uid() or public.is_superuser());

create policy "superuser inserts/deletes profiles" on public.profiles
  for all to authenticated using (public.is_superuser()) with check (public.is_superuser());

create policy "superuser manages permissions" on public.member_permissions
  for all to authenticated using (public.is_superuser()) with check (public.is_superuser());
create policy "read own permissions" on public.member_permissions
  for select to authenticated using (user_id = auth.uid());
```

### 5.5 Content tables

Every content table has `status` (`draft` / `published`), `updated_by`, `updated_at`.

```sql
create type content_status as enum ('draft', 'published');

-- Key/value blocks: hero text, footer, page copy, SEO, links, socials
create table public.site_settings (
  key text primary key,                 -- e.g. 'home.hero', 'links.social', 'demo.stream_url'
  value jsonb not null,
  is_public boolean not null default true,   -- false = admin only (e.g. rate limits)
  section text not null default 'site_content',
  status content_status not null default 'published',
  updated_by uuid references public.profiles(id),
  updated_at timestamptz not null default now()
);

create table public.courses (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,
  title text not null,
  summary text,
  description_html text,
  age_min int, age_max int,
  skill_level text,                      -- beginner / intermediate / advanced
  mode text,                             -- online / in_person / hybrid
  cover_image_url text,
  kit_policy text not null default 'bring_own' check (kit_policy in ('bring_own','we_source')),  -- kits are never free
  sort_order int default 0,
  status content_status not null default 'draft',
  updated_by uuid references public.profiles(id),
  updated_at timestamptz not null default now()
);

create table public.plans (            -- what customers SEE; billing lives in the payment provider
  id uuid primary key default gen_random_uuid(),
  audience text not null check (audience in ('academy','studio')),
  name text not null,
  description text,
  price_minor bigint not null,           -- smallest unit (cents / cents of KES)
  currency text not null default 'KES',
  billing_interval text check (billing_interval in ('month','year','one_time')),
  features jsonb not null default '[]',
  provider text,                         -- 'paystack' | 'mpesa_till'
  provider_price_id text,                -- id of the matching price in the provider
  sort_order int default 0,
  status content_status not null default 'draft',
  updated_by uuid references public.profiles(id),
  updated_at timestamptz not null default now()
);

create table public.portfolio_items (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,
  title text not null,
  client_name text,
  summary text,
  body_html text,
  tech_tags text[] default '{}',
  hero_image_url text,
  gallery jsonb default '[]',
  video_url text,
  sort_order int default 0,
  status content_status not null default 'draft',
  updated_by uuid references public.profiles(id),
  updated_at timestamptz not null default now()
);

create table public.faqs (
  id uuid primary key default gen_random_uuid(),
  audience text check (audience in ('academy','studio','general')),
  question text not null, answer_html text not null,
  sort_order int default 0,
  status content_status not null default 'draft',
  updated_by uuid references public.profiles(id), updated_at timestamptz default now()
);

create table public.testimonials (
  id uuid primary key default gen_random_uuid(),
  author_name text not null, author_role text,
  quote text not null, photo_url text,
  audience text check (audience in ('academy','studio')),
  status content_status not null default 'draft',
  updated_by uuid references public.profiles(id), updated_at timestamptz default now()
);

create table public.media_links (       -- media library = a list of LINKS, nothing is uploaded
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('image','video','simulation','document')),
  url text not null,                     -- https only, host must be on the allowlist
  provider text,                         -- 'youtube' | 'vimeo' | 'wokwi' | 'cloudinary' | 'drive' | 'other'
  title text, alt_text text,
  added_by uuid references public.profiles(id),
  created_at timestamptz default now()
);

create table public.inquiries (        -- project briefs and booking requests
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('project_brief','booking','contact')),
  name text, email text, phone text,
  payload jsonb not null,                -- full multi-step form answers (attachments are LINKS)
  status text not null default 'new' check (status in ('new','in_progress','won','closed')),
  assigned_to uuid references public.profiles(id),
  created_at timestamptz default now()
);

create table public.audit_log (
  id bigint generated always as identity primary key,
  actor_id uuid, action text not null, table_name text not null,
  row_id text, old_data jsonb, new_data jsonb,
  at timestamptz not null default now()
);
```

### 5.5a Payments (MVP) and other money tables

```sql
create type payment_method as enum ('paystack_card','paystack_mpesa','mpesa_till');
create type payment_status as enum ('pending','submitted','confirmed','rejected','expired','refunded');

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  reference text unique not null,          -- our own reference shown to the customer, e.g. SS-000123
  customer_id uuid not null references public.customers(id),
  purpose text not null check (purpose in ('subscription','kit_order','milestone','other')),
  plan_id uuid references public.plans(id),
  milestone_id uuid,                       -- links to milestones(id) once that table exists (Later)
  kit_order_id uuid,                       -- links to kit_orders(id) once that table exists (Later)
  amount_minor bigint not null,
  currency text not null default 'KES',
  method payment_method not null,
  mpesa_code text,                         -- transaction code the customer submits (Till flow)
  mpesa_phone text,                        -- phone number used to pay
  customer_note text,
  proof_url text,                          -- optional LINK to a screenshot
  status payment_status not null default 'pending',
  provider_reference text,                 -- Paystack reference
  confirmed_by uuid references public.profiles(id),
  confirmed_at timestamptz,
  rejection_reason text,
  expires_at timestamptz,                  -- pending/submitted payments expire (for example after 48h)
  created_at timestamptz not null default now()
);

-- an M-Pesa transaction code can only be used once
create unique index payments_mpesa_code_unique on public.payments (upper(mpesa_code))
  where mpesa_code is not null and status in ('submitted','confirmed');

create table public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers(id),
  plan_id uuid not null references public.plans(id),
  status text not null default 'pending' check (status in ('pending','active','past_due','cancelled')),
  current_period_end date,
  provider_customer_id text,
  created_at timestamptz not null default now()
);

alter table public.payments enable row level security;
alter table public.subscriptions enable row level security;
create policy "customer reads own payments" on public.payments
  for select to authenticated using (customer_id = auth.uid());
create policy "billing reads all payments" on public.payments
  for select to authenticated using (public.can_edit('billing'));
create policy "billing updates payments" on public.payments
  for update to authenticated using (public.can_edit('billing')) with check (public.can_edit('billing'));
create policy "customer reads own subscriptions" on public.subscriptions
  for select to authenticated using (customer_id = auth.uid());
create policy "billing manages subscriptions" on public.subscriptions
  for all to authenticated using (public.can_edit('billing')) with check (public.can_edit('billing'));
-- Customers have NO insert/update policy on payments. Customer actions (start payment, submit M-Pesa code)
-- go through server code with the service role after validation, so a customer can never mark their own payment "confirmed".
```

**Later (after launch), same pattern (customers read own rows, staff via `can_edit(section)`):**

| Table | Purpose | Key columns |
|---|---|---|
| `students` | children/students under a parent account | `customer_id`, `full_name`, `birth_year`, `notes` (minimal data) |
| `cohorts` | a run of a course | `course_id`, `starts_on`, `capacity`, `mode`, `status` |
| `enrollments` | student in a cohort | `student_id`, `cohort_id`, `status`, `payment_id` |
| `certificates` | class completion certificates | `student_id`, `course_id`, `issued_at`, `verify_code` (unique) |
| `projects` | client projects (Studio) | `customer_id`, `title`, `status`, `inquiry_id` |
| `milestones` | 50/30/20 payment milestones | `project_id`, `label`, `percent`, `amount_minor`, `due_on`, `status` |
| `kit_catalog` | kits/parts we can source | `name`, `supplier_link`, `our_price_minor`, `active` |
| `kit_orders` | customer requests to source a kit | `customer_id`, `items jsonb`, `quoted_price_minor`, `status` (requested, quoted, paid, sourced, delivered) |
| `components_inventory` | our own parts stock | `part`, `qty`, `reorder_level`, `location`, `unit_cost_minor` |
| `notifications` | in-app alerts for staff | `section`, `message`, `link`, `read_by` |

### 5.5b Services, customer access (entitlements)

```sql
alter table public.inquiries drop constraint if exists inquiries_kind_check;
alter table public.inquiries add constraint inquiries_kind_check
  check (kind in ('project_brief','booking','contact','workshop_visit'));

create table public.services (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,
  audience text not null check (audience in ('studio','academy')),
  title text not null,
  summary text not null,                  -- one or two sentences for the card
  who_its_for text,
  outcomes jsonb not null default '[]',   -- bullet list: what the customer gets
  body_html text,
  media_url text,                         -- hero video, image or Wokwi simulation link (validated, section 5.8)
  media_kind text check (media_kind in ('video','image','simulation')),
  cta_type text not null default 'inquiry' check (cta_type in ('inquiry','brief','enrol','workshop_visit')),
  requires_account boolean not null default false,   -- true only when the action (enrol, pay, portal) needs login
  sort_order int default 0,
  status content_status not null default 'draft',
  updated_by uuid references public.profiles(id),
  updated_at timestamptz not null default now()
);
alter table public.services enable row level security;
create policy "public reads published" on public.services
  for select to anon, authenticated using (status = 'published');
create policy "editors read all" on public.services
  for select to authenticated using (public.can_edit('site_content'));
create policy "editors write" on public.services
  for all to authenticated using (public.can_edit('site_content')) with check (public.can_edit('site_content'));

-- Private features the team switches on for a specific customer
create table public.entitlements (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers(id) on delete cascade,
  feature text not null check (feature in
    ('class_materials','project_portal','iot_dashboard','simulation_access','workshop_visit')),
  note text,
  granted_by uuid not null references public.profiles(id),
  granted_at timestamptz not null default now(),
  expires_at timestamptz,
  revoked_at timestamptz
);
alter table public.entitlements enable row level security;
create policy "customer reads own" on public.entitlements
  for select to authenticated using (customer_id = auth.uid());
create policy "staff manage" on public.entitlements
  for all to authenticated using (public.can_edit('customers')) with check (public.can_edit('customers'));

create or replace function public.has_entitlement(f text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from entitlements
    where customer_id = auth.uid() and feature = f and revoked_at is null
      and (expires_at is null or expires_at > now()));
$$;
```

- **Viewing a service is always public.** `requires_account` only controls the *action* after reading: enrolling, paying, portal access.
- Entitlements are **time-limited, revocable and audited** (attach the audit trigger). The IoT dashboard is a separate project (section 12); a customer only ever sees its link in `/account` when an `iot_dashboard` entitlement is active. The public site never mentions it.

### 5.5c Landing page showcase (videos and images as links)

```sql
create table public.showcase_items (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('video','image','simulation')),
  url text not null,                      -- YouTube/Vimeo link or image link, validated (section 5.8)
  title text not null,
  caption text,
  audience text not null default 'general' check (audience in ('studio','academy','general')),
  placement text not null default 'landing' check (placement in ('hero','landing','studio','academy')),
  sort_order int default 0,
  status content_status not null default 'draft',
  updated_by uuid references public.profiles(id),
  updated_at timestamptz not null default now()
);
alter table public.showcase_items enable row level security;
create policy "public reads published" on public.showcase_items
  for select to anon, authenticated using (status = 'published');
create policy "editors read all" on public.showcase_items
  for select to authenticated using (public.can_edit('site_content'));
create policy "editors write" on public.showcase_items
  for all to authenticated using (public.can_edit('site_content')) with check (public.can_edit('site_content'));
```

Permission section for this table: `site_content`. Add the audit trigger (5.7) as for the other content tables.

### 5.6 Content RLS pattern (repeat for each table with its own section name)

```sql
alter table public.courses enable row level security;

-- anonymous visitors: published rows only
create policy "public reads published" on public.courses
  for select to anon, authenticated using (status = 'published');

-- editors with the 'courses' permission can see everything and write
create policy "editors read all" on public.courses
  for select to authenticated using (public.can_edit('courses'));
create policy "editors write" on public.courses
  for all to authenticated
  using (public.can_edit('courses')) with check (public.can_edit('courses'));
```

Section mapping: `courses`→`courses`, `portfolio_items`→`portfolio`, `faqs`/`testimonials`→`faq_testimonials`, `site_settings`→`site_content`, `media_links`→`media`.

**Exceptions:**
- `plans`: writes are `public.is_superuser()` only.
- `site_settings` rows with `section = 'integrations'` or `is_public = false`: superuser only, never readable by anon.
- `inquiries`: **no anon access at all**. Inserts happen only in a Netlify Function using the service role key. Editors with `inquiries` permission can read/update.
- `audit_log`: select for superuser only; inserts only via trigger.

**Public team page:** create a view exposing only safe columns of opted-in, active members:

```sql
create view public.team_public as
  select id, full_name, display_title, bio, photo_url, skills, links
  from public.profiles
  where show_on_team_page and is_active;
grant select on public.team_public to anon, authenticated;
```

### 5.7 Audit trigger (attach to every content table)

```sql
create or replace function public.audit_row()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into audit_log(actor_id, action, table_name, row_id, old_data, new_data)
  values (auth.uid(), tg_op, tg_table_name,
          coalesce((new).id::text, (old).id::text),
          case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) end,
          case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) end);
  return coalesce(new, old);
end $$;

create trigger audit_courses after insert or update or delete on public.courses
for each row execute function public.audit_row();
-- repeat for plans, portfolio_items, faqs, testimonials, profiles, member_permissions
-- (site_settings uses 'key' not 'id': adapt the function or add an id column)
```

### 5.8 Media: links only (no uploads)

Images, videos and documents are **links**. The database stores only the URL text, so it stays tiny and free.

| Media | Where it lives | What the admin pastes |
|---|---|---|
| Videos | YouTube (unlisted or public) or Vimeo | the normal watch link |
| Pictures | an image host with free tier such as Cloudinary or ImageKit (check current limits), or any stable HTTPS image link | the direct image URL |
| Simulations | Wokwi (shared project link) | the Wokwi share link; shown with a "Simulation" badge |
| Documents (PDF, kit safety sheet, brochure) | a share link (for example Google Drive "anyone with the link") | the share link, opened in a new tab |
| Team photos | the same image host | the direct image URL |

Rules:
- **https only**, and the host must be on an **allowlist** (editable by the superuser in Integrations). The same list goes into the public site's `next.config` image settings.
- Validate on save with zod; the admin shows a **preview** before saving and a "test link" button.
- Google Drive pictures often do not hotlink reliably; prefer a real image host for pictures.
- Links can break if the owner deletes the file. Use accounts the company owns (not a partner's personal account) and add a simple **broken-link check** later.
- Do not use Supabase Storage for site media. If you ever need private uploads, add them deliberately and monitor storage size.
- Project briefs: clients paste a share link to any files. Warn them not to share sensitive material publicly.

### 5.9 First superuser

1. Create your account in Supabase Auth (dashboard).
2. Insert your row into `profiles` with `role = 'superuser'` (SQL editor, once). Delete the matching `customers` row if the trigger created one.
3. **Keep customer sign-up on** (customers need it) but require email confirmation and Turnstile. Staff come **only** through invites (section 7.3), and the admin accepts only users with an active `profiles` row.

---

## 6. Public site (`apps/web`)


### 6.1 Pages and routes

| Route | Purpose | Data source |
|---|---|---|
| `/` | **Landing page (public advertisement, no login):** services, videos and images, all courses, proof, pricing summary, inquiry form, team and technical skills at the end (section 6.1b) | `site_settings`, `showcase_items`, `courses`, `plans`, `portfolio_items`, `team_public` |
| `/studio` | B2B hub: capabilities grid (PCB, firmware, PLC, **Modbus, OPC UA, MQTT/Sparkplug**), tech stack, IoT security summary | `site_settings`, `portfolio_items` |
| `/studio/portfolio` and `/studio/portfolio/[slug]` | Case studies | `portfolio_items` |
| `/services` and `/services/[slug]` | **Choose a service**: each service has its own explanation page (who it is for, what you get, media, simulation, one clear next step) | `services` |
| `/workshop-visit` | Book a visit to the workshop to see real hardware working (no login) | Cal.com link from settings |
| `/studio/brief` | Multi-step project brief form (works without an account) | writes `inquiries` via Function |
| `/academy` | Academy hub, plans/pricing, FAQ, kit policy ("bring your own or we source one") | `plans`, `faqs`, `testimonials` |
| `/academy/classes` and `/academy/classes/[slug]` | Course catalog filtered by age/skill/mode | `courses` |
| `/academy/book` | Cal.com embed (link from settings) | `site_settings` |
| `/academy/kits` | Optional kit sourcing request form (**Later**) | `kit_catalog` |
| `/login`, `/signup`, `/forgot-password` | Customer authentication | Supabase Auth |
| `/account` | Customer area: profile, children/students, classes, payments and their status, kit orders, certificates | customer tables |
| `/pay/[reference]` | Payment page: Paystack checkout or M-Pesa Till instructions + code submission | `payments` |
| `/demo` | Live hardware demo | stream link from settings + MQTT |
| `/team` | Team page | `team_public` view |
| `/verify/[code]` | Certificate verification (**Later**) | `certificates` |
| `/privacy`, `/terms` | Legal pages | `site_settings` |
| `/api/revalidate` | Called by admin on Publish | secret header |

The IoT dashboard is a separate project and is **not** mentioned on the public site (see section 12).

### 6.1a Visitor journey: advertise first, login only when needed

The platform's main aim is **advertising**. A visitor can see everything, choose a service and contact us **without an account**. An account is only for customers who want to use services that need one.

```
Landing page ( / )  ── services, videos, images, simulations, courses, pricing, team, skills  (all public)
   │
   ├── Choose a service ──► /services/[slug]  (full explanation, media, simulation)
   │        ├── "Send inquiry"        ── no account (name + email + message)
   │        ├── "Start a project"     ── project brief form, no account
   │        ├── "See it working"      ── book a workshop visit, no account
   │        └── "Enrol / Pay"         ── Sign up or Login ──► pay ──► /account  (customer account)
   │
   └── Header: Login | Sign up   (optional, for customers)

Admin ( admin.<domain> )  ── cofounders only (superuser has full control)
Customer area ( /account ) ── registered customers + cofounders (for testing)
```

**Registration is not required to send an inquiry (recommended).** Requiring sign-up before a first message loses leads and the aim is advertising. Protect the form with Turnstile, a hidden honeypot, a per-IP and per-email rate limit and an auto-reply. See section 4.4 for the full "login or not" table.

Optional switch for the superuser later: "require an email verification link before we reply" if spam becomes a problem.

### 6.1b Landing page sections (top to bottom)

Everything below is public, statically generated and refreshed when the admin publishes. Videos, simulations and images come from **links** added in the admin and are shown through the `MediaEmbed` component (section 6.6): videos play inside the page (thumbnail first, "Open in YouTube/Vimeo" button), simulations show with a "Simulation" badge, images display as pictures, never as raw links.

| # | Section | What it shows | Data source / admin screen |
|---|---|---|---|
| 1 | Header | logo, menu (Services, Courses, Demo, Contact), **Send inquiry** button that scrolls to the form, Login / Sign up | `site_settings` |
| 2 | Hero | one-sentence promise, two buttons (Engineering Studio / Academy), hero video or image | `home.hero`, `showcase_items` (placement `hero`) |
| 3 | **Choose your service** | a card per service: icon/image, what it is, who it is for, one button to its page | `services` (Services screen) |
| 4 | Showcase | advertisement videos, images and Wokwi simulations, grouped by Studio / Academy | `showcase_items` |
| 5 | Courses | **all published courses**: cover, age, level, mode, kit policy, "Ask about this course" button that pre-fills the inquiry form | `courses` |
| 6 | Proof | featured portfolio items, testimonials, key numbers (real ones only) | `portfolio_items`, `testimonials` |
| 7 | Pricing summary | plans at a glance; "Sign up to enrol" | `plans` |
| 8 | See it working | how we prove our work: workshop visit, live session, simulation; button to book a visit | `home.proof`, `/workshop-visit` |
| 9 | FAQ | common questions | `faqs` |
| 10 | **Inquiry form** | name, email, interest (service or course), message; no account | writes `inquiries` via `submit-inquiry` |
| 11 | **Our team and technical skills** (end of page) | team photo(s) and member cards (photo links, title, short bio), then a skills grid | `team_public`, `home.team_photo`, `home.skills` |
| 12 | Footer | contact details, WhatsApp, socials, privacy/terms | `site_settings` |

Skills grid is data, not code. Example value for `home.skills`:

```json
[
  {"group": "Embedded and IoT", "items": ["ESP32", "Arduino", "MQTT", "OTA updates", "Sensors and actuators"]},
  {"group": "Industrial", "items": ["PLC programming", "Modbus", "OPC UA", "MQTT/Sparkplug"]},
  {"group": "Hardware", "items": ["PCB design", "Schematics", "Prototyping"]},
  {"group": "Software", "items": ["TypeScript", "Web dashboards", "Databases"]},
  {"group": "Teaching", "items": ["STEM curriculum", "Hands-on workshops", "Child safety"]}
]
```

### 6.1c Making the landing page look professional

**Design system (build once, reuse everywhere)**
- One brand palette: a primary colour (the teal used in the plan document), one accent, and neutral greys. Define them as design tokens in `packages/ui` so the public site and admin match.
- Two fonts at most (one for headings, one for body), loaded with `next/font` so they are self-hosted and fast. A clear type scale (for example 14/16/20/28/40/56).
- Consistent spacing scale (8px grid), a max content width around 1200px, generous white space, alternate section backgrounds.
- Reusable components (shadcn/ui as the base): button, card, section header, media frame, form field. No one-off styles.

**Content and trust**
- Lead with the outcome in one sentence ("Custom IoT and automation for businesses. STEM classes that build real devices."), then proof.
- Every service card answers three things: who it is for, what they get, what to do next.
- Use **real** photos of the workshop, team and projects. No stock-photo walls, no invented testimonials or numbers; if you have none yet, leave the section out.
- Show trust signals: company registration and contact details, workshop address, response-time promise, privacy and terms links, payment method logos (Paystack, M-Pesa, Visa/Mastercard) following each brand's usage rules.
- Plain, friendly English first; a Swahili version can come later.

**Media**
- Consistent aspect ratios (16:9 for video), compressed images, captions and alt text, no autoplay with sound. Limit the first screen to one hero media item.

**Experience**
- Mobile-first (most visitors are on phones with limited data): large tap targets, sticky "Send inquiry" and WhatsApp buttons, no heavy animation. Respect "reduce motion".
- Accessibility: AA colour contrast, keyboard navigation, visible focus, alt text, form labels and error messages.
- Performance budget: mobile Lighthouse 90+, LCP under 2.5s, no layout shift, lazy-load below the first screen, load video players on click.
- SEO: unique titles and descriptions per page, Open Graph images, structured data for courses and organisation, sitemap.

**Polish checklist before launch**
- [ ] No placeholder text, no broken links, every button goes somewhere
- [ ] Proofread by two partners; the same name, logo and wording everywhere
- [ ] Custom 404 and error pages, favicon, social share image
- [ ] Tested on a low-end Android phone and a slow connection
- [ ] Inquiry form tested end to end (submit, auto-reply, partner notification)

### 6.2 Data fetching and refresh
- Fetch published content in **server components** with the Supabase **anon** key.
- Tag every query (`courses`, `plans`, `portfolio`, `settings`, `team`, `faqs`).
- `/api/revalidate` accepts `POST` with header `x-revalidate-secret` and body `{ "tags": ["courses"] }`, checks the secret, then calls Next.js `revalidateTag` / `revalidatePath` (check the exact signature in the Next.js version you install).
- Result: an editor presses Publish and the live page updates in seconds, with no build.
- Use static generation for marketing pages; server rendering only for logged-in dashboards (keeps Netlify credit usage low).

### 6.3 Project brief form (Funnel A)
Steps: contact → project type (IoT / PCB / PLC / firmware / other) → technical constraints (ESP32 vs Arduino, MQTT/HTTP/BLE, Modbus/OPC UA, dimensions) → budget and timeline → optional links to files → review and submit.

Submit flow:
1. Client validates with the shared zod schema.
2. `POST /.netlify/functions/submit-brief` (or a Next.js route handler).
3. Function re-validates, checks a spam token (Cloudflare Turnstile or hCaptcha), rate-limits by IP, saves to `inquiries` with the service role key, emails the partners (Resend).
4. Show a confirmation page and send the client a receipt email.

### 6.3a Quick inquiry (no login needed)

Form on the landing page (and the Contact page). Fields: name, **email (required)**, phone/WhatsApp (optional), interest (Studio / Academy / a specific course), message, consent checkbox, optional link to a file.

Flow: client validation (shared zod schema) → `submit-inquiry` Function → Turnstile check, honeypot, rate-limit by IP and email → save in `inquiries` (service role) → auto-reply email to the sender ("we received your message") → email and dashboard notification to partners.

```sql
alter table public.inquiries
  add column interest text,
  add column course_id uuid references public.courses(id),
  add column source text not null default 'landing',
  add column consent_at timestamptz;
```

If the person later signs up with the same email, you can link their past inquiries to their account (optional, **Later**).

### 6.4 Academy booking (Funnel B)

- Cal.com embed; event link stored in `site_settings` as `integrations.calcom_link` so the superuser can change it without code.
- Class catalog filters by age, skill and mode. Each course shows its **kit policy**: bring your own board, or ask us to source one (paid separately).
- Customer area `/account` (Supabase Auth): children/students, class schedule, payments with live status, kit orders (**Later**), certificates (**Later**).

### 6.5 SEO and performance
- Per-page metadata from `site_settings` (editable).
- `sitemap.xml`, `robots.txt`, Open Graph images, structured data for courses.
- Use `next/image`, WebP, lazy-load the demo stream, keep JavaScript small on marketing pages.
- Target Lighthouse 90+ on mobile (many Kenyan users are on mobile data).

### 6.6 Media embeds: videos and images from links

Build one reusable `MediaEmbed` component used everywhere (portfolio, courses, demo page, landing page).

**Videos**
- Accept YouTube and Vimeo links; extract the video ID and build the embed URL (use the privacy-enhanced `youtube-nocookie.com` domain for YouTube).
- Show a **thumbnail with a play button** first and load the iframe only when clicked (saves mobile data and speeds up the page).
- Always show an **"Open in YouTube"** (or "Open in Vimeo") button that opens the original link in a new tab (`target="_blank" rel="noopener noreferrer"`); on phones this opens the app.
- If the video owner has disabled embedding, show the thumbnail plus the open-link button instead of a broken player.
- Allow-list only known providers; never embed an arbitrary URL in an iframe.

**Images**
- Render from the stored URL with `next/image` (host on the allowlist) or a plain `<img loading="lazy">`.
- Always require alt text in the admin; show a placeholder if the link fails to load.

**Simulations (Wokwi)**
- Allow-list `wokwi.com` as an embed provider. Show the simulation inside the page where Wokwi allows embedding; otherwise show a preview image and an **"Open in Wokwi"** button (check Wokwi's current embed options when you build this).
- Always label it **"Simulation, not real hardware"** so nobody mistakes it for a live test.

**Documents**
- Show an "Open document" button that opens the share link in a new tab.

---

## 7. Admin site (`apps/admin`)

Built **separately** from the public site, deployed as its own Netlify site (for example on an `admin.` subdomain).

### 7.1 Screens

| Screen | Who | What it does | Tag |
|---|---|---|---|
| Login | staff | email + password; superuser must use 2FA (TOTP) | MVP |
| Dashboard | all | recent changes, new inquiries, pending payments, quick links | MVP |
| My profile | all | name, title, bio, photo **link**, skills, links, "show on Team page" toggle | MVP |
| Site content | `site_content` | hero text, services list, skills grid, team photo link, page copy, SEO, footer, contact details | MVP |
| **Services** | `site_content` | write each service page: summary, who it is for, outcomes, media/simulation link, call-to-action type, order | MVP |
| **Landing page and showcase** | `site_content` | add/reorder advertisement **videos and images by link**, choose placement (hero, landing, studio, academy), preview exactly how visitors see it, publish | MVP |
| Links and socials | `site_content` | WhatsApp, LinkedIn, YouTube, Cal.com, social URLs | MVP |
| Media links | `media` | paste image/video/document links, preview, tag, alt text | MVP |
| Courses | `courses` | add/edit/reorder courses, kit policy, draft/published | MVP |
| Portfolio | `portfolio` | case studies, image and video links | MVP |
| FAQ and testimonials | `faq_testimonials` | add/edit/reorder | MVP |
| Team page | `team_page` | order and visibility of members | MVP |
| Inquiries and visits | `inquiries` | project briefs, inquiries, **workshop visit requests**, assign, status, notes; **email notification on new inquiry** | MVP |
| **Payments** | **superuser or `billing`** | list pending/submitted payments, **Confirm / Reject**, view M-Pesa code and amount, receipts | MVP |
| **Plans and pricing** | **superuser** | plans, prices, features, provider IDs | MVP |
| **Payment settings** | **superuser** | Till number, instructions text, enabled methods, Paystack public key | MVP |
| **Customers and access** | superuser or `customers` | list customer accounts, create test customers, **activate or revoke private access** (class materials, project portal, dashboard) with an expiry, see what a customer sees | list MVP, grants Later |
| **Members** | **superuser** | invite, set role, tick permissions, deactivate | MVP |
| **Integrations** | **superuser** | non-secret IDs/URLs (Cal.com, analytics, MQTT host, stream URL, sender email, notification recipients, allowed media hosts, IoT dashboard link) | MVP |
| **Demo controls** | **superuser** | enable/disable demo, rate limit, device status, emergency stop | MVP |
| **Deploy and cache** | **superuser** | revalidate all, redeploy (build hook) | MVP |
| **Audit log** | **superuser** | who changed what and when, before/after | MVP |
| Project and milestone tracker | `projects` | client projects, 50/30/20 milestones, link to payments | Later |
| Kit sourcing and inventory | `inventory` | kit catalog, kit orders (requested → delivered), component stock and reorder levels | Later |
| Students and orders | `students` | students, cohorts, enrollments, kit orders per customer | Later |
| Certificates | `students` | issue certificates with a verification code, public verify page | Later |
| Simple analytics | superuser | counts: signups, inquiries per week, payments total, popular courses; website traffic via a Plausible/Analytics link | Later |

### 7.2 Content workflow
- Every content item has **Draft → Preview → Publish**.
- **Preview** opens the public site in Next.js draft mode (secret-protected) so partners can see changes before they go live.
- **Publish** sets `status = 'published'`, then the admin server calls the public `/api/revalidate` with the right tags.
- **Unpublish** and **Revert** (restore from `audit_log` old_data) for mistakes.
- Optimistic UI, autosave drafts, confirmation before delete.

### 7.3 Member management (the "add member" feature)

**Add a member (superuser):**
1. Members → **Add member** → enter name, email, role (`editor` or `viewer`), tick section permissions.
2. Server action (superuser-checked) calls Supabase `auth.admin.inviteUserByEmail` using the **service role key**. The service key exists only in the admin app's server environment, never in the browser.
3. A `profiles` row and `member_permissions` rows are created.
4. The partner gets an email, sets their password, and lands on **My profile** to fill in details.

**Manage members (superuser):**
- Change role and permissions at any time (takes effect immediately because RLS reads the tables live).
- Deactivate (sets `is_active = false`; blocks access without deleting their content history).
- Reset a member's access (send password reset).
- Remove a member (soft delete preferred; keep audit history).

**Partner profile fields:** full name, responsibility title (for example "Co-founder, IoT & Firmware Lead"), short bio, photo link, skills (tags), links (LinkedIn, GitHub), phone (private), "show on Team page" toggle.

### 7.4 Admin security
- No self-registration into admin: only invited staff with an active `profiles` row can enter. Customers sign up on the public site and are rejected here.
- Superuser account: 2FA required, strong password, a second recovery method.
- Middleware blocks all admin routes unless logged in and `is_active`.
- `X-Robots-Tag: noindex` header and `robots.txt` disallow on the admin site.
- Session timeout (for example 8 hours idle).
- Server actions re-check role/permission; never trust the UI.
- Rate-limit login and invite actions.
- Sanitize rich text (DOMPurify or server-side) before saving or rendering.
- Media links: https only, host allowlist, preview before save; never render an unvalidated URL as an iframe.
- Log every superuser action in `audit_log`.

### 7.5 Notifications (MVP)

- New inquiry, new submitted payment, new kit order: send an **email** to the recipients set in Integrations (Resend) and show an in-app badge on the Dashboard.
- Customers receive an email receipt when a payment is confirmed or rejected, and see the new status in `/account` immediately.
- Keep it simple: one `notifications` helper function used by all Functions and server actions.

---

## 8. Netlify setup


### 8.1 Two sites from one repo
| | Public site | Admin site |
|---|---|---|
| Base directory | `apps/web` | `apps/admin` |
| Build command | `pnpm build` | `pnpm build` |
| Domain | `stratumstem.com` (your domain) | `admin.stratumstem.com` |
| Deploy Previews | on | on |

Connect the Git repo to both. Each pull request gets its own preview link for partner review.

### 8.2 Environment variables

**Public site (`apps/web`):**
```
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
REVALIDATE_SECRET=                 # shared with admin
SUPABASE_SERVICE_ROLE_KEY=         # only used inside Functions (brief submission), never exposed to browser
TURNSTILE_SECRET_KEY=
RESEND_API_KEY=
MQTT_URL=                          # broker URL for the command Function
MQTT_PUBLISH_USER=                 # publish-only credentials
MQTT_PUBLISH_PASSWORD=
NEXT_PUBLIC_MQTT_WSS_URL=          # read-only WSS URL for live readings
NEXT_PUBLIC_MQTT_READONLY_USER=
NEXT_PUBLIC_MQTT_READONLY_PASSWORD=
PAYSTACK_SECRET_KEY=               # server only; also used to verify Paystack webhook signatures
CRON_SECRET=                       # protects the scheduled reminder function
```

**Admin site (`apps/admin`):**
```
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=         # server only; used for invites
PUBLIC_SITE_URL=https://stratumstem.com
REVALIDATE_SECRET=
NETLIFY_BUILD_HOOK_URL=            # server only; superuser "Redeploy" button
```

Rules:
- Never prefix a secret with `NEXT_PUBLIC_`.
- Mark secrets as secret in Netlify and scope them to the right site.
- **Never store API keys in the database.** The Integrations screen stores only non-secret IDs and URLs. Secrets change in the Netlify dashboard.
- The read-only MQTT account is visible in the browser by design, so it must only be able to subscribe to the public demo topics.

### 8.3 `netlify.toml` essentials (per app)
- Security headers: `Content-Security-Policy` (start in report-only), `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`.
- CSP `frame-src` must list only the embed hosts you allow (for example `www.youtube-nocookie.com`, `player.vimeo.com`, `wokwi.com`); `img-src` lists the allowed image hosts.
- Admin: `X-Robots-Tag = "noindex, nofollow"`.
- Redirects: `www` to apex, force HTTPS.

### 8.4 Free-first stack and cost control

Start free, upgrade only when a limit is hit.

| Service | Use | Free-tier watch-outs (check current terms) |
|---|---|---|
| Netlify | hosting, Functions, Deploy Previews | credit-based usage; keep pages static, limit server rendering |
| Cloudflare Pages | fallback hosting | see 8.5 |
| Supabase | database + auth | free projects can pause after inactivity and have limited backups: upgrade or schedule your own backups before real customers |
| Resend | email | monthly send limit |
| Cloudflare Turnstile | spam protection | free |
| Cal.com | booking | free plan limits |
| HiveMQ Cloud / EMQX | MQTT broker | connection/message limits |
| GitHub | code, Projects task board, Actions | free |
| Bitwarden | shared password vault | free for basic sharing |
| Paystack | payments | per-transaction fees apply (not free) |

Cost habits: static pages, lazy-loaded embeds, links instead of uploads, small images, cache everything public.

### 8.5 Fallback hosting: Cloudflare Pages

Cloudflare Pages is the **free fallback** if Netlify limits are reached: generous free bandwidth and a monthly build allowance (confirm current limits). Next.js support there works through an adapter and is **not fully native**, so:

- Stay on **Netlify first**.
- Keep the code portable: avoid Netlify-only features in app code; keep Netlify-specific files (`netlify.toml`, Netlify Functions) thin and isolated.
- Test a Cloudflare deploy of the public site once in M9 so a switch is possible in an emergency.
- Because content and data live in Supabase, moving hosts does not move your data; only DNS and environment variables change.

---

## 9. Netlify Functions list

| Function | Purpose | Notes |
|---|---|---|
| `submit-brief` | Save project briefs | validate, Turnstile, rate-limit, save with service role, email partners |
| `submit-inquiry` / `submit-contact` | Quick inquiry from the landing page (no login) and booking requests | Turnstile, honeypot, rate-limit by IP and email, save, auto-reply, notify partners |
| `hardware-command` | Send demo command to MQTT | whitelist commands, rate-limit, Turnstile, kill-switch check |
| `start-payment` | Create a `payments` row and, for Paystack, an initialized transaction | amount comes from the `plans`/milestone row, never from the browser |
| `submit-payment-code` | Customer submits M-Pesa code for a Till payment | validate format, enforce unique code, set status `submitted`, notify billing |
| `paystack-webhook` | Receive Paystack events | verify the signature header with the secret key, then re-verify the transaction with Paystack before marking `confirmed` |
| `monthly-reminders` (scheduled) | Create next month's pending payment and email the customer | protected by `CRON_SECRET`; Netlify scheduled function or Supabase pg_cron |
| `revalidate` (or route handler) | Refresh cached pages | secret header required |

All functions: validate input with zod, return generic errors, never log secrets, and enforce a small body-size limit. Payment **confirmation by a partner** is a server action in the admin app (permission-checked), not a public function.

---

## 10. Live hardware demo (IoT)


### 10.1 MQTT topics
```
stratum/demo/<device-id>/cmd          # website → device
stratum/demo/<device-id>/state        # device → website (LED on/off, motor running)
stratum/demo/<device-id>/telemetry    # device → website (sensor readings)
stratum/demo/<device-id>/status       # device online/offline (retained, Last Will)
```

### 10.2 Broker accounts and ACLs (principle of least privilege)

| Account | Can publish | Can subscribe |
|---|---|---|
| `esp32-demo` (device) | `state`, `telemetry`, `status` | `cmd` |
| `fn-publisher` (Netlify Function) | `cmd` | nothing |
| `web-readonly` (browser) | nothing | `state`, `telemetry`, `status` |

For real customer deployments create **one account per device** (see 10.6).

Use TLS everywhere (port 8883 for the device, WSS for the browser).

### 10.3 Command flow
1. Visitor clicks a control → browser calls `hardware-command` with a Turnstile token.
2. Function checks: demo enabled (setting), command is in the whitelist (`led_on`, `led_off`, `motor_pulse`...), rate limit per IP and global, then publishes to `cmd`.
3. ESP32 receives the command and acts.
4. ESP32 publishes `state`/`telemetry`; the page updates over WSS.

### 10.4 Safety (important, this is a public physical system)
- **Firmware-side limits:** motors run for a fixed maximum (for example 3 seconds) then stop automatically; a watchdog turns everything off if the connection drops.
- Only low-voltage, enclosed outputs in the public demo. No mains voltage exposed.
- Global cooldown between commands so one visitor cannot monopolize it.
- **Emergency stop** in the admin (Demo controls) flips `demo.enabled = false`; the Function refuses commands immediately.
- Webcam: stream via an unlisted YouTube Live or similar; paste the embed URL in the admin. Keep the camera pointed only at the demo rig (privacy).
- OTA updates for the demo board with a signed/authenticated mechanism, or keep updates manual.

### 10.5 Firmware task list (`firmware/demo-esp32`)
- [ ] WiFi with auto-reconnect; TLS to the broker
- [ ] MQTT client with Last Will (`status = offline`)
- [ ] Command parser (reject unknown commands)
- [ ] Relay/LED/motor drivers with maximum on-time
- [ ] Sensor publishing (for example DHT22/BME280, current sensor) every N seconds
- [ ] Watchdog and brown-out handling
- [ ] Config via NVS or a config header (no secrets committed to Git)

### 10.6 IoT security standard (what companies will ask)

Treat this as a selling point and a checklist for every client project and the public demo.

1. **Per-device credentials.** Every device gets its own broker username/password (or client certificate), for example `dev-<id>`. Never ship one shared password in firmware. A compromised device is revoked alone.
2. **TLS everywhere.** Devices connect on the TLS port, browsers over WSS, servers over HTTPS. Verify the server certificate in firmware (do not disable certificate checking).
3. **Signed firmware updates.** The device only installs OTA images signed by the team's key; unsigned or tampered images are rejected. Use the ESP32 secure boot and signed OTA features (follow the current Espressif documentation), keep the signing key offline or in the password vault, and keep a rollback image.
4. **Least privilege.** Topic ACLs per device so it can only publish/subscribe to its own topics.
5. **Provisioning and rotation.** A repeatable way to create credentials per device (a script), store them securely (NVS, optionally encrypted flash), and rotate or revoke on request.
6. **No secrets in Git.** Credentials live in config files that are git-ignored and in the password manager.
7. **Fail safe.** Outputs go to a safe state on disconnect; watchdog enabled.
8. **Logging and monitoring.** Last Will/`status` topic, connection logs, alerts when a device goes offline.

Tasks:
- [ ] Write a one-page "IoT Security Practices" PDF/page for clients (link it from the Studio page)
- [ ] Provisioning script that creates a per-device broker account and flashes config
- [ ] Signed OTA proven on the demo board
- [ ] Credential revoke/rotate procedure in the runbook

### 10.7 Industrial protocols: Modbus, OPC UA, MQTT/Sparkplug

These matter for PLC and factory clients and are listed as capabilities on the Studio page.

| Protocol | What it is used for | Starter plan |
|---|---|---|
| **Modbus** (RTU over RS-485, and TCP) | reading PLCs, drives, energy meters | ESP32 + RS-485 transceiver as a Modbus master reading a meter or simulator; publish values to MQTT |
| **OPC UA** | secure, structured data exchange with industrial systems | a small gateway (for example Node.js/TypeScript or a C library) exposing device data as OPC UA nodes; test against a free OPC UA client |
| **MQTT with Sparkplug B** | plant-to-cloud telemetry with a standard topic and payload structure | publish a device's data using the Sparkplug topic namespace `spBv1.0/<group>/<message_type>/<edge_node>/<device>` and verify in a Sparkplug-aware client |

Tasks (assign the PLC and firmware leads, learn by building a reference project each):
- [ ] One tested reference project per protocol (even on simulators) with a short write-up for the portfolio
- [ ] Studio page capability cards for Modbus, OPC UA and MQTT/Sparkplug linking to those case studies
- [ ] A standard checklist for client PLC projects: protocol, addressing, polling rate, security, documentation
- [ ] Verify library choices and versions when you start (they change often)

### 10.8 Proving it works: workshop visit, live session, simulation (no blind testing)

Clients and parents must not be asked to trust hardware they have never seen working. Offer four ways to see it, from lightest to strongest:

| Option | What it is | Who can start it | Login? |
|---|---|---|---|
| **Simulation (Wokwi)** | a shared Wokwi project of the firmware and circuit, shown on the service page or showcase with a "Simulation, not real hardware" badge | public (a link added by staff) | No |
| **Live session** | a scheduled video call where a partner shows the real board, sensors and results on camera; or the public `/demo` page when the demo is enabled | visitor books, partner runs it | No |
| **Workshop visit** | the visitor comes to the workshop to see and test the real system | visitor books at `/workshop-visit` | No |
| **Private dashboard access** | after a visit or agreement, the superuser or a cofounder with `customers` **activates** an `iot_dashboard` entitlement; the customer sees the link in `/account` | staff activate | Yes |

**Workshop visit flow**
1. Visitor clicks "See it working" and books through Cal.com (event "Workshop visit"): name, email, phone, number of people, purpose. No account needed.
2. A confirmation email gives the address and map link, what to bring, arrival time and the safety rules. Partners get an email and see the request in Inquiries and visits.
3. On site, a partner follows an **acceptance checklist** (what will be demonstrated, expected result, pass/fail, signed or confirmed by the client) and records the result against the project.
4. If the client agrees, a partner activates dashboard access for their account (with an expiry) so they can keep watching their system.

**Rules**
- Never describe a simulation as a live system; label it clearly.
- Visitors are always accompanied; no unsupervised contact with mains voltage; children only with a guardian and under the supervision plan (section 13).
- Access grants are time-limited, revocable and written to the audit log.

Tasks:
- [ ] One Wokwi simulation per main service (ESP32 LED/sensor, MQTT publish, a small control loop), added as links in the admin
- [ ] "See it working" section and `/workshop-visit` page; Cal.com event created; confirmation email text written
- [ ] Acceptance checklist template (PDF/page) and a place to record results per project
- [ ] Entitlement grant/revoke screen (Customers and access) and `/account` showing the dashboard link only when active
- [ ] Workshop safety sheet for visitors

---

## 11. Payments, pricing and subscriptions

**Default provider: Paystack.** It covers **M-Pesa** and **Visa/Mastercard** cards. Alongside it the site supports a **manual M-Pesa Till** option that a partner confirms in the admin. Stripe is not planned.

**Confirm early (superuser task):** that Paystack is available for your registered business in Kenya, its current fees and payout times, and which M-Pesa and card methods it offers for your account. Also confirm how your Till number is set up and how you will read its statements.

### 11.1 Payment methods shown to the customer

| Method | How it works | Confirmation |
|---|---|---|
| Card (Visa/Mastercard) via Paystack | Paystack checkout | automatic, via verified webhook |
| M-Pesa via Paystack | Paystack prompts the customer's phone | automatic, via verified webhook |
| **M-Pesa Till (manual)** | customer pays our Till number, then submits the M-Pesa code | **a partner confirms in the admin** |

The superuser can switch each method on or off in **Payment settings**.

### 11.2 M-Pesa Till flow (customer submits, admin confirms, customer sees it)

1. Customer selects a plan/kit/milestone and chooses **M-Pesa Till**. The server creates a `payments` row: status `pending`, amount fixed from our own data, a reference like `SS-000123`, and an expiry (for example 48 hours).
2. The page shows the **Till number**, the exact **amount** and the **reference** (all from Payment settings, so the superuser can change them without code).
3. Customer pays on their phone, then returns to `/pay/SS-000123` and enters the **M-Pesa transaction code** and the phone number used (optionally a link to a screenshot). Status becomes `submitted`.
4. The server checks the code format and that the code was not used before (unique index). Billing staff receive an email and an in-app notification.
5. In admin **Payments**, the authorised partner compares the code, amount and date with the Till statement or M-Pesa SMS, then presses **Confirm** or **Reject** (with a reason).
6. **Confirm** sets `confirmed`, records who and when, activates the subscription/enrollment/milestone/kit order, and writes the audit log. **Reject** sets `rejected` with the reason.
7. The customer's `/account` updates in real time (Supabase Realtime or a short poll), and they get an email receipt or rejection notice.
8. Unconfirmed payments expire automatically; the customer can start again.

Protections: amount is never taken from the browser; one code can only be used once; only superuser or `billing` can confirm; everything is audited; a partner should not confirm their own payment (the admin warns if the payer email or phone matches the confirmer).

**Later (optional):** automate Till confirmation with Safaricom's Daraja API (C2B notifications) so partners no longer confirm by hand. Keep the manual flow as the fallback.

### 11.3 Paystack flow (automatic)

1. `start-payment` creates the `payments` row and initializes a Paystack transaction for the exact amount.
2. The customer pays on Paystack's page (card or M-Pesa).
3. `paystack-webhook` verifies the webhook signature with the secret key, **re-checks the transaction with Paystack**, matches reference and amount to our row, and only then marks `confirmed`.
4. The same activation, audit and email steps as the Till flow run.
5. Failed or abandoned payments stay `pending` and then `expired`.

### 11.4 Academy subscriptions and monthly cycle

- Plans are what customers see; set real prices yourself in the admin. **Kits are not included** in any plan; kits are separate paid orders.
- Card payers can use Paystack's recurring features (verify current support). M-Pesa and Till payments do **not** renew automatically, so the scheduled `monthly-reminders` function creates next month's `pending` payment and emails the customer a pay link.
- `subscriptions.status` goes `active` on confirmation, `past_due` when the due date passes unpaid, and `cancelled` when stopped.
- Show a clear message in `/account` for each payment state.

### 11.5 Studio milestone invoices (50/30/20) (Later)

- Admin **Project and milestone tracker**: create a project, add milestones (50% discovery and sourcing, 30% prototype/firmware, 20% handoff), each linked to a `payments` row.
- The client pays through the same Paystack or Till flow from their account; the milestone moves to paid on confirmation.
- Until the tracker exists, the superuser can create a one-off `payments` row with `purpose = 'milestone'`.

### 11.6 Pricing edits

- Pricing is **superuser-only**. A price change creates a new plan/price row (and a new Paystack plan if used) so old customers keep their agreed price and what is displayed always matches what is billed.
- Currency defaults to KES; store amounts in the smallest unit.

---

## 12. Other integrations (all configurable from the admin)

- **WhatsApp click-to-chat** link (very effective locally)
- **Cal.com** booking link
- **Email** (Resend/Brevo): sender address, notification recipients
- **Payment settings:** Till number, instruction text, enabled methods, Paystack public key (secrets stay in Netlify env vars)
- **Analytics:** Plausible or Google Analytics ID
- **Social links** and **YouTube** channel
- **Maps** link for the workshop/in-person venues
- **Zoom/Google Meet** link template for classes
- **Allowed media hosts** (the allowlist for image and video links)
- **IoT dashboard (separate project, hidden):** reserve `integrations.iot_dashboard_url` and `integrations.iot_dashboard_enabled` (default `false`). The dashboard is built as its own site. **Do not mention it on the public site** and show nothing in the UI until you decide to switch it on, for example as a link inside `/account` for specific customers later.

Each is a key in `site_settings` (non-secret) editable by the superuser; secrets stay in Netlify env vars.

---

## 13. Legal, compliance, privacy and safeguarding tasks

**Kenya compliance (check with the right authority or a lawyer before taking clients or selling hardware):**
- [ ] **EPRA:** does electrical installation work (as opposed to design, software and PCB work) require a licence or a licensed electrician to sign off?
- [ ] **Communications Authority (CA):** do any radio devices you build or sell (WiFi, BLE, LoRa, others) need type approval?
- [ ] **KEBS:** do any standards or marks apply to kits or electrical products you sell or source?

**Teaching and child safety:**
- [ ] Safeguarding policy (who supervises, who may be alone with children, how concerns are reported)
- [ ] Parent consent forms (participation, photos/videos, data) stored and linked to the customer account
- [ ] Supervision plan for children working with electronics (adult-to-child ratios, low-voltage rule, soldering rules, first aid)
- [ ] Safety sheet for kits and in-person classes (downloadable link on the Academy page)
- [ ] Lesson-planning skills: a lesson template (objectives, materials, safety, activity, assessment) for Partner 4 and anyone teaching

**Privacy and data:**
- [ ] Privacy policy and terms pages (editable from admin)
- [ ] Cookie/analytics notice
- [ ] Collect only the minimum about children. Kenya's Data Protection Act applies: check with a lawyer whether you must register with the data protection regulator and how to handle minors' data
- [ ] Data retention rule for inquiries (for example delete old unconverted briefs after a set time)

**Client work:**
- [ ] Client NDA/terms template for the Studio
- [ ] Liability wording on quotes and contracts

---

## 14. Build milestones (do in order)

Each milestone has tasks and a **Done when** check. Give your AI tool one milestone at a time.

### M0. Project setup

- [ ] Create GitHub repo, pnpm workspace, TypeScript strict, ESLint, Prettier
- [ ] Create two Next.js apps (`web`, `admin`) with Tailwind
- [ ] Create Supabase project; install CLI; set up `supabase/migrations`
- [ ] Connect both apps to Netlify (two sites), enable Deploy Previews
- [ ] Add `.env.example` files (no secrets committed)
- [ ] Team tools: shared **Bitwarden** vault, **GitHub Projects** board with one card per milestone task, `docs/RUNBOOK.md` skeleton (section 17)
- [ ] Agree the review rule: security rules and payment code need two partners' review (section 17)

**Done when:** both apps show a hello page on their Netlify URLs and the board/vault exist.

### M1. Database, auth and roles

- [ ] Migrations for sections 5.1 to 5.4 (profiles, permissions, helpers, RLS)
- [ ] Customer accounts and separation (5.1a): `customers`, signup trigger, RLS
- [ ] Create superuser (5.9); customer sign-up on with email confirmation + Turnstile
- [ ] Admin login page, session handling, middleware that requires an active `profiles` row
- [ ] Generate TypeScript types from the database into `packages/db`
- [ ] RLS tests: an editor cannot write outside their sections; a viewer cannot change their role; **a customer cannot read or write any staff or admin table and cannot enter the admin**

**Done when:** you can log into the admin as superuser, and test accounts (editor, viewer, customer) prove the permission rules.

### M2. Member management
- [ ] Members list, Add member (invite email), edit role/permissions, deactivate
- [ ] My profile page for every user (photo is a link, with preview)
- [ ] Audit trigger on profiles and permissions

**Done when:** you invite a second email, they set a password, fill their profile, and cannot see superuser screens.

### M3. Content tables and admin editors

- [ ] Migrations for 5.5 to 5.8 (content tables, `media_links`, RLS, audit)
- [ ] Admin screens: Site content, Links, **Media links**, Courses (with kit policy), Portfolio, FAQ/Testimonials
- [ ] Link validation (https only, host allowlist) with preview and test button
- [ ] Draft/Publish with confirm dialogs; reorder
- [ ] Rich text editor with sanitizing

**Done when:** a partner can create a course with an image link and a video link and save it as draft.

### M4. Public site (landing page, content, login and sign up)

- [ ] Layout, navigation (Send inquiry, Login / Sign up), footer from `site_settings`
- [ ] `MediaEmbed` component (thumbnail-first video, "Open in YouTube/Vimeo" button, image fallback)
- [ ] **Landing page with all 12 sections (6.1b):** hero, services, showcase videos and images, all courses, proof, pricing summary, FAQ, inquiry form, **team and technical skills at the end**; everything visible without login
- [ ] `showcase_items` table and the admin **Landing page and showcase** screen
- [ ] `services` table, admin **Services** screen, `/services` and `/services/[slug]` pages with the right call-to-action (inquiry, brief, workshop visit, enrol)
- [ ] Landing page polish checklist (6.1c) and design tokens in `packages/ui`
- [ ] Studio hub (with Modbus, OPC UA, MQTT/Sparkplug capabilities), Academy hub, class catalog and detail, portfolio, team
- [ ] **Login, Sign up, forgot password, `/account`** for customers
- [ ] Tagged fetching + `/api/revalidate`; admin Publish calls revalidate with correct tags
- [ ] Draft preview mode

**Done when:** a visitor who is not logged in can see every service, course, video and image on the landing page; a pasted YouTube link plays in the page and the open-in-YouTube button works; you edit a headline in the admin, press Publish, and the live page changes within seconds with no redeploy; a test parent can sign up and see an empty `/account`.

### M5. Forms and inquiries
- [ ] **Quick inquiry form on the landing page (no login)** with Turnstile, honeypot, rate-limit and auto-reply email
- [ ] Multi-step project brief form + `submit-brief` function (validation, Turnstile, rate-limit)
- [ ] Contact/booking inquiry form
- [ ] Admin Inquiries screen with status and assignment
- [ ] Email notifications to partners

**Done when:** a test brief appears in the admin and an email arrives.

### M6. Plans, pricing and payments

- [ ] Decide provider details (section 11): Paystack test mode set up; Till number and instruction text ready
- [ ] `plans`, `subscriptions`, `payments` tables and RLS (5.5a)
- [ ] Superuser-only Plans and Payment settings screens; pricing shown on the Academy page
- [ ] `start-payment`, Paystack checkout, `paystack-webhook` (signature + re-verify)
- [ ] **M-Pesa Till flow:** `/pay/[reference]`, `submit-payment-code`, admin **Payments** screen with Confirm/Reject, real-time status for the customer, email receipts
- [ ] Expiry and `monthly-reminders` scheduled function
- [ ] Tests: customer cannot confirm own payment; duplicate M-Pesa code rejected; wrong amount rejected; webhook with a bad signature rejected

**Done when:** a Paystack test payment and a Till payment (submitted by a test customer and confirmed by the superuser) both end with an active subscription visible in `/account`.

### M7. Live hardware demo
- [ ] Set up broker, accounts and ACLs (10.2) with per-device credentials and TLS (10.6)
- [ ] ESP32 firmware (10.5) on the workshop board, including signed OTA (10.6)
- [ ] `hardware-command` function with whitelist, rate limit, kill-switch
- [ ] `/demo` page: stream embed, controls, live readings
- [ ] Admin Demo controls (enable/disable, limits, device status)
- [ ] Wokwi simulations as links, `/workshop-visit` booking and the "See it working" section (10.8)

**Done when:** a visitor toggles the LED from the website and sees the state and sensor values update, and the admin kill-switch stops it.

### M8. Superuser tools and hardening
- [ ] Deploy and cache screen (revalidate all, build-hook redeploy)
- [ ] Integrations screen
- [ ] Audit log viewer, revert from audit
- [ ] Notifications helper: email + dashboard badge for new inquiries, submitted payments and kit orders
- [ ] 2FA for superuser, session timeout, security headers/CSP
- [ ] Backups: enable Supabase backups on a paid plan when affordable, plus scheduled SQL exports

**Done when:** all superuser-only actions are blocked for editors (verified by tests).

### M9. Quality and launch

- [ ] Playwright tests: login, invite flow, publish flow, brief form, command function, payment confirmation
- [ ] Lighthouse mobile 90+; image and font optimization
- [ ] SEO: sitemap, robots, metadata, Open Graph
- [ ] Legal and compliance items (section 13): privacy/terms, consent forms, safeguarding policy, EPRA/CA/KEBS checks done or documented
- [ ] Test the Cloudflare Pages fallback deploy once (8.5)
- [ ] Runbook completed (section 17)
- [ ] Final security review (section 15), custom domains, HTTPS
- [ ] Seed real content through the admin (not through code)

**Done when:** the launch checklist below is fully ticked.

### M10. After launch (Later), one at a time, only if needed

Build these in the order demand appears. None is required to launch.

0. **Entitlements and Customers and access screen** (activate/revoke dashboard, materials, portal access) and optional read-only "view as customer" for the superuser (audited)
1. **Project and milestone tracker** (Studio 50/30/20 invoices)
2. **Kit sourcing** requests and **kit/component inventory** (`kit_catalog`, `kit_orders`, `components_inventory`)
3. **Students, cohorts and enrollments** (`students`, `cohorts`, `enrollments`)
4. **Class certificates** with a public verify page
5. **Simple analytics** view (counts from your own tables plus a Plausible link)
6. **Automatic M-Pesa Till confirmation** with Daraja
7. Broken-link checker for media links

---

## 15. Security checklist (before launch)

- [ ] RLS enabled on **every** table; no table readable by anon unless intended
- [ ] Service role key only in server env, never in client bundles (search the build output)
- [ ] Customer sign-up needs email confirmation + Turnstile; staff are invite only and recognised only by an active `profiles` row
- [ ] A customer account cannot open the admin or read any staff table (tested)
- [ ] Superuser 2FA on; only one superuser
- [ ] Admin site noindex, behind login, rate-limited
- [ ] Revalidate endpoint requires the secret
- [ ] Functions validate input, rate-limit, limit body size
- [ ] Turnstile on public forms and the demo
- [ ] Landing inquiry form: honeypot, per-IP and per-email rate limit, auto-reply sent only to the submitted address, no data shown back to the visitor
- [ ] MQTT ACLs tested: read-only account cannot publish
- [ ] Per-device credentials, TLS and signed OTA proven on the demo board
- [ ] Payments: amount never from the browser; M-Pesa codes unique; Paystack webhook signature verified and transaction re-checked; confirmations audited
- [ ] Media links: https only, host allowlist, iframe embeds only for known providers
- [ ] Rich text sanitized; media links validated (https, allowlist) with previews
- [ ] CSP header tested (start report-only, then enforce)
- [ ] Dependency audit (`pnpm audit`) and Dependabot on
- [ ] Backups tested by restoring once

## 16. Launch checklist

- [ ] All milestones M0 to M9 done
- [ ] Real content entered by partners via admin
- [ ] Payment provider live mode tested with a small real payment
- [ ] Demo board tested for 24 hours continuously
- [ ] Privacy/terms published; consent flows working
- [ ] Insurance and legal items from the plan completed
- [ ] Monitoring: uptime check (UptimeRobot or similar) on public site, admin and demo
- [ ] Runbook written: how to disable the demo, rotate secrets, restore a backup, remove a member

---

## 17. Working agreements, skills and team operations

**How we work**
- Content changes go through the admin; code changes go through pull requests with Deploy Previews.
- Only the superuser changes pricing, payment settings, integrations, deploys and member access.
- Each partner keeps their own profile up to date.
- Titles describe responsibilities, not rank; decisions follow the voting rules in the founders' agreement.

**Web skills and AI-assisted building**
- The team builds with AI coding tools, so a dedicated full-stack hire is not assumed. The core skills to share across partners are **TypeScript, SQL and Postgres security rules (RLS)**.
- **Pair two partners on the security rules** (RLS, auth, payments) and learn through the build.
- Review rule: AI-generated code is fine for screens and glue, but **every RLS policy, payment function and webhook is reviewed by two partners and covered by a test** before merge. The milestone "Done when" tests exist to catch AI mistakes.
- Work one milestone at a time; commit after each; never paste secrets into an AI tool.

**Team operations (free tools)**
- **Bitwarden** shared vault for all company logins (Supabase, Netlify, domain, broker, Paystack, email). No passwords in chat or Git.
- **GitHub Projects** board: one card per task from this guide, with an owner and a status.
- **Runbook** (`docs/RUNBOOK.md`), kept short and tested: how to disable the demo, switch off a payment method, rotate secrets, restore a backup, remove a member, revoke an IoT device, switch hosting to the Cloudflare fallback, who to call in an emergency.
