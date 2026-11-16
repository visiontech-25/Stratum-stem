import type { ComponentPropsWithoutRef } from "react";

/** Renders a native link so navigation obtains a new document and its CSP/form nonce.
 * @param props Caller-validated href and ordinary anchor attributes, including accessible content.
 * @returns An anchor with browser-owned navigation; rendering makes no identity or provider request.
 */
export function DocumentLink(props: ComponentPropsWithoutRef<"a"> & { href: string }) {
  return <a {...props} />;
}
