"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { coarseVisitRoute, visitReceipt } from "@/lib/visit-contract";

const choiceKey = "stratum-optional-visits-v1",
  activityKey = "stratum-optional-visit-activity-v1";
function optedOut() {
  return (
    navigator.doNotTrack === "1" ||
    (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl === true
  );
}
function currentConsent(digest: string) {
  try {
    const raw = sessionStorage.getItem(choiceKey);
    if (!raw || raw.length > 200 || optedOut()) return false;
    const choice: unknown = JSON.parse(raw);
    return (
      typeof choice === "object" &&
      choice !== null &&
      "digest" in choice &&
      choice.digest === digest &&
      "allowed" in choice &&
      choice.allowed === true
    );
  } catch {
    return false;
  } // Unavailable preference storage never grants consent.
}

/** Optional, default-off analytics preferences; no external script, fingerprint or persistent visitor ID.
 * @param privacyDigest Exact published/reviewed privacy SHA-256 digest; changing it requires a fresh tab-specific opt-in.
 * @returns Accessible consent controls and at most one observation per navigation while opted in and visible.
 * @remarks Tab consent/activity time survives reload, expires when the tab closes and is never sent as an identity.
 * Session estimates start after30 minutes without an observed page; tabs and browsers can overcount people.
 * Withdrawal aborts local work, clears preferences/activity and prevents future sends; retained aggregate counts cannot be recalled.
 */
export function VisitPreferences({ privacyDigest }: { privacyDigest: string }) {
  const pathname = usePathname(),
    [allowed, setAllowed] = useState(false),
    [notice, setNotice] = useState("");
  const pending = useRef<AbortController | null>(null),
    lastPath = useRef<string | null>(null),
    blocked = useRef(false);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) setAllowed(currentConsent(privacyDigest));
    });
    return () => {
      active = false;
      pending.current?.abort();
    };
  }, [privacyDigest]);

  useEffect(() => {
    const route = coarseVisitRoute(pathname);
    if (
      !allowed ||
      !route ||
      blocked.current ||
      document.visibilityState !== "visible" ||
      !currentConsent(privacyDigest) ||
      lastPath.current === pathname
    )
      return;
    lastPath.current = pathname;
    const controller = new AbortController();
    pending.current = controller;
    const stop = () => {
      controller.abort();
    };
    const visibility = () => {
      if (document.visibilityState !== "visible") stop();
    };
    window.addEventListener("pagehide", stop);
    document.addEventListener("visibilitychange", visibility);
    const now = Date.now();
    let newVisit = true;
    try {
      const previous = sessionStorage.getItem(activityKey);
      if (previous && previous.length < 200) {
        const activity: unknown = JSON.parse(previous);
        if (
          typeof activity === "object" &&
          activity !== null &&
          "digest" in activity &&
          activity.digest === privacyDigest &&
          "at" in activity &&
          typeof activity.at === "number" &&
          Number.isSafeInteger(activity.at) &&
          activity.at <= now &&
          now - activity.at < 1800000
        )
          newVisit = false;
      }
      sessionStorage.setItem(activityKey, JSON.stringify({ digest: privacyDigest, at: now }));
    } catch {
      blocked.current = true;
      controller.abort();
    }
    if (!controller.signal.aborted && currentConsent(privacyDigest)) {
      const eventId = crypto.randomUUID();
      void (async () => {
        try {
          const response = await fetch("/api/visits", {
            method: "POST",
            cache: "no-store",
            redirect: "error",
            credentials: "same-origin",
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]),
            headers: {
              "Content-Type": "application/json",
              "x-stratum-analytics-consent": privacyDigest,
            },
            body: JSON.stringify({
              eventId,
              occurredAt: new Date(now).toISOString(),
              route,
              classification: "unknown",
              newVisit,
              privacyDigest,
            }),
          });
          // The receipt is tiny. Bound the stream before decoding; no response/error is logged or persisted.
          const reader = response.body?.getReader();
          if (!reader) throw new Error("Visit receipt unavailable.");
          const chunks: Uint8Array[] = [];
          let size = 0;
          try {
            for (;;) {
              if (controller.signal.aborted) throw new Error("Visit interrupted.");
              const part = await reader.read();
              if (part.done) break;
              size += part.value.byteLength;
              if (size > 2048) throw new Error("Visit receipt too large.");
              chunks.push(part.value);
            }
          } finally {
            void reader.cancel().catch(() => undefined);
            reader.releaseLock();
          }
          const bytes = new Uint8Array(size);
          let offset = 0;
          for (const chunk of chunks) {
            bytes.set(chunk, offset);
            offset += chunk.byteLength;
          }
          const receipt = visitReceipt.parse(
            JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
          );
          if (!response.ok || receipt.eventId !== eventId)
            throw new Error("Visit receipt unavailable.");
        } catch {
          if (!controller.signal.aborted) {
            blocked.current = true;
            setNotice(
              "Optional analytics is unavailable for this tab. You can keep browsing normally.",
            );
          }
          // No replay after a denied/lost reply; a delivered observation may already have committed.
        } finally {
          if (pending.current === controller) pending.current = null;
        }
      })();
    }
    return () => {
      controller.abort();
      window.removeEventListener("pagehide", stop);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [allowed, pathname, privacyDigest]);

  function choose(next: boolean) {
    pending.current?.abort();
    lastPath.current = null;
    blocked.current = false;
    try {
      sessionStorage.removeItem(activityKey);
      if (next && !optedOut())
        sessionStorage.setItem(choiceKey, JSON.stringify({ digest: privacyDigest, allowed: true }));
      else sessionStorage.removeItem(choiceKey);
      const accepted = next && currentConsent(privacyDigest);
      setAllowed(accepted);
      setNotice(
        accepted
          ? "Optional analytics is on for this tab."
          : "Optional analytics is off. Essential site features remain available.",
      );
    } catch {
      setAllowed(false);
      blocked.current = true;
      setNotice("Preferences could not be saved. Optional analytics stays off.");
    }
  }

  return (
    <aside className="page-gutter" aria-label="Privacy preferences">
      <details>
        <summary>Optional site analytics</summary>
        <p>
          With your permission, count coarse public page views and approximate visits to improve
          this site. We do not send account identities, contacts, page addresses or browsing
          histories.
        </p>
        <p>
          Your choice applies to this tab. We respect browser tracking opt-outs. Read the{" "}
          <a className="text-link" href="/privacy">
            privacy notice
          </a>
          .
        </p>
        <div className="button-row">
          <button
            type="button"
            className="button button-primary"
            disabled={allowed}
            onClick={() => choose(true)}
          >
            Allow optional analytics
          </button>
          <button type="button" className="button" onClick={() => choose(false)}>
            {allowed ? "Withdraw analytics consent" : "Keep analytics off"}
          </button>
        </div>
        <p role="status">{notice || "Optional analytics is off until you choose to allow it."}</p>
        <p>
          Withdrawing stops future collection. Counts already combined into totals cannot identify
          you and cannot be individually removed.
        </p>
      </details>
    </aside>
  );
}
