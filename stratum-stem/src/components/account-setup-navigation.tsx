const destinations = [
  { href: "/", label: "Home" },
  { href: "/login", label: "Sign in" },
  { href: "/register", label: "Create account" },
  { href: "/account", label: "Customer account" },
] as const;

type AccountSetupPage = "/login" | "/register" | "/account" | "/auth/continue";

/** Navigation only: no identity lookup, form preparation or account operation. */
export function AccountSetupNavigation({ current }: { current: AccountSetupPage }) {
  return (
    <nav className="account-setup-navigation" aria-label="Customer setup pages">
      {destinations.map(({ href, label }) => (
        <a
          key={href}
          className="text-link"
          href={href}
          aria-current={href === current ? "page" : undefined}
        >
          {label}
        </a>
      ))}
    </nav>
  );
}
