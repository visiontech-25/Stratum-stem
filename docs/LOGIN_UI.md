# Login and registration presentation

The public `/login` and `/register` pages and private `/login` page show concise instructions, account navigation and actionable status messages. Technical setup and security guarantees belong in operator documentation.

All ordinary action buttons use teal `#087e8b` with white text in both themes and applications; their hover shade is `#096976`. The email and Google actions use the same button sizing. Google's multicolor G is a decorative 18px SVG with a transparent background, placed below email submission. The two applications own independent local copies so neither imports from the sibling application. Deletion/redaction buttons use red with dark text; `text-link-danger` makes a deletion link red without adding a filled button background.

## Runtime and identity boundaries

Showing editable fields does not activate Auth. When the server-inspected runtime or nonce-bound document policy is unavailable, explicit actions clear drafts and send no authentication/provider request. Mounting, returning to the page and changing theme do not authenticate, read an identity or create a customer/staff account. Passwords are neither stored locally nor normalized. Signup passwords require 12–1024 characters; existing passwords are not subject to the signup minimum. Confirmation resend reads email only.

Customer email signup needs confirmation; Google uses provider identity. Neither establishes course enrollment, payment, staff authority, customer eligibility or accepted legal terms. Customer onboarding and required-document acceptance are separate guarded operations. Staff access additionally requires protected membership, MFA, current staff terms and a valid private session. The login page cannot create an owner, grant membership, enroll a factor or implement lost-factor recovery.

Configured credentials and enabled review switches are prerequisites, not evidence that hosted Auth, provider redirects, signed identity, isolated backend/database authority, TLS, CAPTCHA, shared abuse controls or session revocation work. Production readiness requires independently exercising these services and failure paths. Aborting an attempted request does not establish its outcome; interrupted operations must not retry automatically.

The local verification campaign records actual results and remaining work in `BUILD_PROGRESS.md`. Passing local previews and synthetic tests does not establish that only hosting and Supabase setup remain.
