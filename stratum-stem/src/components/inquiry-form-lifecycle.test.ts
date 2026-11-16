import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { InquiryForm } from "./inquiry-form";

// A synthetic hook/event seam for staging ownership, not browser, CAPTCHA or provider evidence.
const hooks = vi.hoisted(() => {
  const states: unknown[] = [],
    refs: { current: unknown }[] = [];
  let stateIndex = 0,
    refIndex = 0;
  let setup: (() => void | (() => void)) | undefined;
  return {
    reset() {
      states.length = 0;
      refs.length = 0;
      setup = undefined;
    },
    begin() {
      stateIndex = 0;
      refIndex = 0;
    },
    useId: () => "synthetic-inquiry",
    useState(initial: unknown) {
      const index = stateIndex++;
      if (index >= states.length) states.push(initial);
      return [
        states[index],
        (value: unknown) => {
          states[index] = value;
        },
      ];
    },
    useRef(initial: unknown) {
      const index = refIndex++;
      if (index >= refs.length) refs.push({ current: initial });
      return refs[index];
    },
    useEffect(next: () => void | (() => void)) {
      setup = next;
    },
    mount() {
      return setup?.();
    },
  };
});
vi.mock("react", () => ({
  useId: hooks.useId,
  useState: hooks.useState,
  useRef: hooks.useRef,
  useEffect: hooks.useEffect,
}));
vi.mock("react/jsx-runtime", () => ({
  Fragment: "synthetic-fragment",
  jsx: (type: unknown, props: unknown) => ({ type, props }),
  jsxs: (type: unknown, props: unknown) => ({ type, props }),
}));

type Node = { type: unknown; props: Record<string, unknown> };
function nodes(value: unknown): Node[] {
  if (Array.isArray(value)) return value.flatMap(nodes);
  if (!value || typeof value !== "object" || !("type" in value) || !("props" in value)) return [];
  const node = value as Node;
  return [node, ...nodes(node.props.children)];
}
function render() {
  hooks.begin();
  return InquiryForm({
    access: { state: "ready", nonce: "synthetic-document-nonce" },
    confirmation: true,
  });
}
function submitDisabled(tree: unknown) {
  const buttons = nodes(tree).filter(
    (node) => node.type === "button" && node.props.type === "submit",
  );
  expect(buttons).toHaveLength(1);
  return buttons[0].props.disabled;
}

let cleanup: (() => void) | undefined;
let browser: EventTarget & {
  location: { hash: string };
  history: { replaceState: ReturnType<typeof vi.fn> };
};
beforeEach(() => {
  hooks.reset();
  vi.useFakeTimers();
  const location = { hash: `#${"a".repeat(43)}` };
  browser = Object.assign(new EventTarget(), {
    location,
    history: {
      replaceState: vi.fn(() => {
        location.hash = "";
      }),
    },
  });
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
  vi.stubGlobal("fetch", vi.fn());
});
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("effect replay republishes a synchronously staged fragment without another URL read or request", () => {
  expect(submitDisabled(render())).toBe(true);
  cleanup = hooks.mount() || undefined;
  expect(browser.location.hash).toBe("");
  expect(browser.history.replaceState).toHaveBeenCalledExactlyOnceWith(
    null,
    "",
    "/inquiry/confirm",
  );
  cleanup?.();
  cleanup = hooks.mount() || undefined;
  vi.advanceTimersByTime(0);
  expect(submitDisabled(render())).toBe(false);
  expect(browser.history.replaceState).toHaveBeenCalledTimes(1);
  expect(fetch).not.toHaveBeenCalled();
});

test("pagehide clears the form and prevents a pending staging callback from reopening confirmation", () => {
  const tree = render();
  const form = nodes(tree).find((node) => node.type === "form");
  expect(form).toBeDefined();
  const reset = vi.fn();
  (form!.props.ref as { current: unknown }).current = { reset };
  cleanup = hooks.mount() || undefined;
  browser.dispatchEvent(new Event("pagehide"));
  expect(reset).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(0);
  expect(submitDisabled(render())).toBe(true);
  browser.dispatchEvent(new Event("pageshow"));
  expect(submitDisabled(render())).toBe(true);
  expect(fetch).not.toHaveBeenCalled();
});
