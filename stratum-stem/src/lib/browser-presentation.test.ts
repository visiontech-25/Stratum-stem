import { describe, expect, it, vi } from "vitest";
import { createBrowserPresentation } from "./browser-presentation";

describe("committed browser presentation binding", () => {
  it("does not clear before commit or after teardown", () => {
    const bridge = createBrowserPresentation(),
      clear = vi.fn();
    bridge.clear();
    expect(clear).not.toHaveBeenCalled();
    const detach = bridge.bind(clear);
    bridge.clear();
    expect(clear).toHaveBeenCalledOnce();
    detach();
    detach();
    bridge.clear();
    expect(clear).toHaveBeenCalledOnce();
  });
  it("ignores stale cleanup even when React rebinds the same callback", () => {
    const bridge = createBrowserPresentation(),
      clear = vi.fn();
    const stale = bridge.bind(clear),
      current = bridge.bind(clear);
    stale();
    bridge.clear();
    expect(clear).toHaveBeenCalledOnce();
    current();
    bridge.clear();
    expect(clear).toHaveBeenCalledOnce();
  });
  it("keeps separately owned panels independent", () => {
    const first = createBrowserPresentation(),
      second = createBrowserPresentation(),
      clear = vi.fn();
    first.bind(clear);
    second.clear();
    expect(clear).not.toHaveBeenCalled();
    first.clear();
    expect(clear).toHaveBeenCalledOnce();
  });
  it("does not hide a failed private DOM clear", () => {
    const bridge = createBrowserPresentation(),
      failure = new Error("Synthetic clear failed");
    bridge.bind(() => {
      throw failure;
    });
    expect(() => bridge.clear()).toThrow(failure);
  });
});
