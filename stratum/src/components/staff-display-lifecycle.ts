"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { useStaffRequest } from "./staff-request";

type DisplayRequest = Pick<ReturnType<typeof useStaffRequest>, "canSubmit" | "suspend" | "resume">;
const noRecords = () => undefined;

/** Owns browser presentation only; cancellation is never revocation or permission to repeat a mutation. */
export function useStaffDisplayLifecycle(
  request: DisplayRequest,
  clearRecords: () => void = noRecords,
) {
  const [cleared, setCleared] = useState(true);
  const panel = useRef<HTMLDivElement>(null);
  const mounted = useRef(false);
  const visible = useRef(false);
  const generation = useRef(0);
  const { suspend, resume } = request;
  const resetForms = useCallback(() => {
    panel.current?.querySelectorAll("form").forEach((form) => form.reset());
  }, []);
  const clearDisplay = useCallback(() => {
    generation.current += 1;
    clearRecords();
    setCleared(true);
    resetForms();
  }, [clearRecords, resetForms]);
  useEffect(() => {
    mounted.current = true;
    generation.current += 1;
    clearRecords();
    resetForms();
    const hide = () => {
      visible.current = false;
      clearDisplay();
      suspend();
    };
    const visibility = () => {
      if (document.visibilityState !== "visible") hide();
      else {
        visible.current = true;
        resume();
      }
    };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", visibility);
    visibility();
    return () => {
      mounted.current = false;
      visible.current = false;
      generation.current += 1;
      resetForms();
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", visibility);
    };
  }, [clearDisplay, clearRecords, resetForms, resume, suspend]);
  function begin(): number | null {
    if (
      !mounted.current ||
      !visible.current ||
      document.visibilityState !== "visible" ||
      !request.canSubmit()
    )
      return null;
    setCleared(false);
    resetForms();
    return ++generation.current;
  }
  function owns(current: number) {
    return (
      mounted.current &&
      visible.current &&
      document.visibilityState === "visible" &&
      generation.current === current
    );
  }
  return { panel, cleared, begin, owns };
}
