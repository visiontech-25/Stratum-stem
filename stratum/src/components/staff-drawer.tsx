"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { BackButton } from "./back-button";

/** Holds admitted navigation. Wide screens reserve space; narrow screens use native modal focus and Escape. */
export function StaffDrawer({
  children,
  accountCurrent,
}: {
  children: ReactNode;
  accountCurrent: boolean;
}) {
  const panel = useRef<HTMLDialogElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const dialog = panel.current!;
    const desktop = window.matchMedia("(min-width: 64rem)");
    function adapt() {
      dialog.close();
      let collapsed = false;
      try {
        collapsed = localStorage.getItem("staff-sidebar") === "closed";
      } catch {
        /* Optional layout preference. */
      }
      if (desktop.matches && !collapsed) dialog.setAttribute("open", "");
      setExpanded(dialog.open);
    }
    adapt();
    desktop.addEventListener("change", adapt);
    return () => desktop.removeEventListener("change", adapt);
  }, []);
  function change(open: boolean) {
    const dialog = panel.current!;
    if (!open) {
      dialog.close();
      toggle.current?.focus();
    } else if (window.matchMedia("(min-width: 64rem)").matches) {
      dialog.show();
    } else dialog.showModal();
    setExpanded(dialog.open);
    if (window.matchMedia("(min-width: 64rem)").matches) {
      try {
        localStorage.setItem("staff-sidebar", open ? "open" : "closed");
      } catch {
        /* Storage is optional. */
      }
    }
  }
  return (
    <div className="staff-chrome">
      <header className="staff-toolbar">
        <button
          type="button"
          className="staff-toggle"
          ref={toggle}
          aria-expanded={expanded}
          aria-controls="workspace-menu"
          onClick={() => change(!expanded)}
        >
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth="1.7"
            fill="none"
            aria-hidden="true"
          >
            <rect x="3" y="4" width="18" height="16" rx="3" />
            <path d="M10 4v16" />
          </svg>
          Menu
        </button>
        {!expanded && <BackButton />}
        <span>Stratum Stem</span>
        <a href="/sessions" aria-current={accountCurrent ? "page" : undefined}>
          My account
        </a>
      </header>
      <dialog
        id="workspace-menu"
        ref={panel}
        aria-label="Workspace navigation"
        onClose={(event) => {
          setExpanded(event.currentTarget.open);
          if (!event.currentTarget.open && !window.matchMedia("(min-width: 64rem)").matches)
            toggle.current?.focus();
        }}
        onClick={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.clientX === 0 && event.clientY === 0) return;
          const rect = event.currentTarget.getBoundingClientRect();
          const outside =
            event.clientX < rect.left ||
            event.clientX > rect.right ||
            event.clientY < rect.top ||
            event.clientY > rect.bottom;
          if (outside) change(false);
        }}
      >
        <div className="staff-mast">
          <strong>Stratum Stem</strong>
          <button
            type="button"
            className="staff-close"
            aria-label="Close menu"
            onClick={() => change(false)}
          >
            ×
          </button>
        </div>
        {children}
      </dialog>
    </div>
  );
}
