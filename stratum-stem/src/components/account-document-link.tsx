import type { ReactNode } from "react";
import { DocumentLink } from "./document-link";

/** Full document navigation for nonce-bound identity forms; never prefetches or reads identity.
 * @param href Fixed login or registration destination, with optional confirmation fragment.
 * @param children Accessible link content; className selects existing presentation styles.
 */
export function AccountDocumentLink({
  href,
  children,
  className = "text-link",
}: {
  href: "/login" | "/register" | "/login#email-confirmation" | "/forgot-password";
  children: ReactNode;
  className?: string;
}) {
  // Client route navigation cannot establish the new document's CAPTCHA/CSP nonce binding.
  return (
    <DocumentLink className={className} href={href}>
      {children}
    </DocumentLink>
  );
}
