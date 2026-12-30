"use client";

import { useEffect } from "react";

/** Hide private content at expiry and recheck the cookie shared by this site's tabs.
 * @param remaining Initial server time left in milliseconds; zero means no session.
 */
export function SessionIdle({ remaining }: { remaining: number }) {
  useEffect(() => {
    if (!remaining) return;
    let deadline = Date.now() + remaining;
    let timer: ReturnType<typeof setTimeout>, trailing: ReturnType<typeof setTimeout> | undefined;
    let lastSent = 0,
      stopped = false,
      checking = false;
    const controller = new AbortController();
    function schedule() {
      clearTimeout(timer);
      timer = setTimeout(check, Math.max(0, deadline - Date.now()));
    }
    let pendingInput = false;
    async function send(input: boolean) {
      if (stopped) return;
      if (checking) {
        pendingInput ||= input;
        return;
      }
      checking = true;
      const start = Date.now();
      if (input) lastSent = start;
      try {
        const response = await fetch("/api/session-idle", {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          headers: { "X-Session-Activity": input ? "input" : "check" },
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        });
        if (!response.ok) {
          if (response.status < 500) deadline = 0;
          throw new Error();
        }
        const { remaining: left } = await response.json();
        if (stopped) return;
        if (!Number.isInteger(left) || left <= 0 || left > 900_000) {
          deadline = 0;
          throw new Error();
        }
        deadline = start + left;
        if (deadline > Date.now()) document.body.hidden = false;
        schedule();
      } catch {
        // A temporary connection failure must never extend the last confirmed deadline.
        if (!stopped && Date.now() >= deadline) {
          stopped = true;
          document.body.hidden = true;
          window.location.replace("/login");
        }
      } finally {
        checking = false;
        // Coalesce input received while a clock request was in flight.
        if (pendingInput) {
          pendingInput = false;
          if (!stopped && Date.now() < deadline && document.visibilityState === "visible")
            void send(true);
        }
      }
    }
    function check() {
      if (Date.now() >= deadline) document.body.hidden = true;
      void send(false);
    }
    function activity(event: Event) {
      if (!event.isTrusted || document.visibilityState !== "visible") return;
      if (Date.now() >= deadline) return check();
      if (trailing) clearTimeout(trailing);
      // Coalesce typing and scrolling. Background fetches and focus never count as activity.
      if (Date.now() - lastSent >= 10_000) void send(true);
      else
        trailing = setTimeout(() => {
          if (document.visibilityState === "visible" && Date.now() < deadline) void send(true);
        }, 500);
    }
    function wake() {
      if (document.visibilityState === "visible") check();
    }
    function restore(event: PageTransitionEvent) {
      if (event.persisted) check();
    }
    schedule();
    const events = ["keydown", "pointerdown", "wheel", "touchmove", "input"];
    for (const event of events)
      window.addEventListener(event, activity, { passive: true, capture: true });
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("pageshow", restore);
    return () => {
      stopped = true;
      controller.abort();
      clearTimeout(timer);
      clearTimeout(trailing);
      for (const event of events) window.removeEventListener(event, activity, true);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("pageshow", restore);
    };
  }, [remaining]);
  return null;
}
