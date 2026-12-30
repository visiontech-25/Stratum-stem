"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

const trailKey = "workspace-return-paths";

function safePath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 160 &&
    /^\/(?:[a-z0-9-]+(?:\/[a-z0-9-]+)*)?$/.test(value) &&
    !/^\/(?:api|auth|invitation|login|mfa|staff-enrollment|staff-reconciliation)(?:\/|$)/.test(
      value,
    )
  );
}

function readTrail(): string[] {
  try {
    const paths: unknown = JSON.parse(sessionStorage.getItem(trailKey) ?? "[]");
    if (Array.isArray(paths) && paths.length <= 20 && paths.every(safePath)) return paths;
  } catch {
    /* Storage may be unavailable in private browsing. */
  }
  return [];
}

/** Return through this tab's workspace pages, or open the workspace if there is no safe previous path. */
export function BackButton() {
  const path = usePathname();
  useEffect(() => {
    // No-referrer hides cross-document history URLs. Store only plain route paths, never queries or fragments.
    function remember() {
      const trail = readTrail();
      if (path === "/" || path === "/login" || path.startsWith("/auth/")) trail.length = 0;
      if (safePath(path) && !location.search && !location.hash && trail.at(-1) !== path) {
        if (trail.at(-2) === path) trail.pop();
        else trail.push(path);
      }
      try {
        sessionStorage.setItem(trailKey, JSON.stringify(trail.slice(-20)));
      } catch {
        /* Fall back to workspace. */
      }
    }
    remember();
    window.addEventListener("pageshow", remember);
    return () => window.removeEventListener("pageshow", remember);
  }, [path]);

  if (!path || path === "/" || path.startsWith("/auth/")) return null;
  function back() {
    const trail = readTrail();
    if (trail.at(-1) === path) trail.pop();
    // Request a fresh document so membership and session checks run again.
    location.replace(trail.at(-1) ?? "/");
  }
  return (
    <div className="return-navigation">
      <button type="button" onClick={back}>
        ← Back
      </button>
    </div>
  );
}
