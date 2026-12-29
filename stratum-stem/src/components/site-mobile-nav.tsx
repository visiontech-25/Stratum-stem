"use client";

import { useEffect, useRef, useState } from "react";

export type MobileNavLink = {
  readonly href: string;
  readonly label: string;
  readonly current?: boolean;
};

/** Compact accessible mobile navigation drawer; closes on Escape, link tap, or outside click. */
export function SiteMobileNav({
  links,
  primaryAction,
}: {
  links: readonly MobileNavLink[];
  primaryAction?: { readonly href: string; readonly label: string };
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onPointer = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onPointer);
    };
  }, [open]);

  return (
    <div className="mobile-nav" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="mobile-nav-toggle"
        aria-expanded={open}
        aria-controls="site-mobile-menu"
        aria-label={open ? "Close navigation menu" : "Open navigation menu"}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="mobile-nav-bars" aria-hidden="true">
          <span />
          <span />
          <span />
        </span>
        <span>{open ? "Close" : "Menu"}</span>
      </button>
      {open && (
        <div
          id="site-mobile-menu"
          className="mobile-nav-panel"
          role="dialog"
          aria-label="Mobile navigation"
        >
          <nav aria-label="Mobile links">
            {links.map((item) => (
              <a
                key={item.href}
                href={item.href}
                aria-current={item.current ? "page" : undefined}
                onClick={() => setOpen(false)}
              >
                {item.label}
              </a>
            ))}
          </nav>
          <div className="mobile-nav-actions">
            {primaryAction && (
              <a
                className="button button-primary button-small"
                href={primaryAction.href}
                onClick={() => setOpen(false)}
              >
                {primaryAction.label}
              </a>
            )}
            <a
              className="button button-outline button-small"
              href="/login"
              onClick={() => setOpen(false)}
            >
              Login
            </a>
            <a
              className="button button-primary button-small"
              href="/register"
              onClick={() => setOpen(false)}
            >
              Get started
            </a>
            <a
              className="text-link"
              href="/account/settings"
              onClick={() => setOpen(false)}
            >
              Account &amp; settings
            </a>
          </div>
        </div>
      )}
    </div>
  );
}
