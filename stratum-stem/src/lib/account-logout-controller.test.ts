import { describe, expect, it, vi } from "vitest";
import {
  accountLogoutMessages,
  createAccountLogoutController,
  type AccountLogoutView,
} from "./account-logout-controller";
import { AccountLogoutFailed, type requestAccountLogout } from "./account-logout-request";

// Authored, NOT RUN. Injected request/lifecycle seam, not React/browser/provider behavior.
function fixture(enabled = true) {
  const views: AccountLogoutView[] = [];
  const request = vi.fn<typeof requestAccountLogout>(async (_signal, mark) => {
    mark();
    return { state: "denied" };
  });
  const deliver = vi.fn((view: AccountLogoutView) => {
    views.push(view);
  });
  const controller = createAccountLogoutController(enabled, deliver, request);
  return { controller, request, views, deliver };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

describe("explicit account logout controller", () => {
  it.each([true, false])(
    "does no request on enabled=%s creation/mount/unmount",
    async (enabled) => {
      const f = fixture(enabled);
      await f.controller.start();
      f.controller.activate();
      f.controller.deactivate();
      expect(f.request).not.toHaveBeenCalled();
      expect(f.views).toEqual(["ready"]);
      expect(f.controller.available).toBe(enabled);
    },
  );
  it("never enables a disabled controller", async () => {
    const f = fixture(false);
    f.controller.activate();
    await f.controller.start();
    expect(f.controller.canStart()).toBe(false);
    expect(f.request).not.toHaveBeenCalled();
  });
  it.each(["signed_out", "logout_unconfirmed", "denied"] as const)(
    "keeps %s terminal across lifecycle restart",
    async (state) => {
      const f = fixture();
      f.request.mockImplementationOnce(async (_signal, mark) => {
        mark();
        if (state === "signed_out")
          return { state, sessionDenied: true, provider: "acknowledged", next: "/login" };
        if (state === "logout_unconfirmed")
          return { state, sessionDenied: true, provider: "unknown" };
        return { state };
      });
      f.controller.activate();
      await f.controller.start();
      expect(f.views).toEqual([
        "ready",
        "working",
        state === "logout_unconfirmed" ? "provider_unconfirmed" : state,
      ]);
      expect(f.controller.canStart()).toBe(false);
      f.controller.deactivate();
      f.controller.activate();
      await f.controller.start();
      expect(f.request).toHaveBeenCalledTimes(1);
    },
  );
  it("permits only known pre-POST preparation retry", async () => {
    const f = fixture();
    f.request.mockRejectedValueOnce(new AccountLogoutFailed(false));
    f.controller.activate();
    await f.controller.start();
    expect(f.views).toEqual(["ready", "working", "prepare_failed"]);
    expect(f.controller.canStart()).toBe(true);
    await f.controller.start();
    expect(f.request).toHaveBeenCalledTimes(2);
    expect(f.controller.canStart()).toBe(false);
  });
  it.each([new AccountLogoutFailed(true), new Error("synthetic-private-detail")])(
    "keeps lost/unclassified outcomes terminal (%#)",
    async (error) => {
      const f = fixture();
      f.request.mockRejectedValueOnce(error);
      f.controller.activate();
      await f.controller.start();
      expect(f.views).toEqual(["ready", "working", "unknown"]);
      expect(f.controller.canStart()).toBe(false);
      await f.controller.start();
      expect(f.request).toHaveBeenCalledTimes(1);
      expect(accountLogoutMessages.unknown).not.toContain(error.message);
    },
  );
  it("does not reopen a completed transport that omitted its injected attempt marker", async () => {
    const f = fixture();
    f.request.mockResolvedValueOnce({ state: "denied" });
    f.controller.activate();
    await f.controller.start();
    await f.controller.start();
    expect(f.request).toHaveBeenCalledTimes(1);
    expect(f.controller.canStart()).toBe(false);
  });
  it("locks before delivery, suppresses concurrency and ignores late unmounted results", async () => {
    const f = fixture();
    const waiting = deferred<Awaited<ReturnType<typeof requestAccountLogout>>>();
    let signal!: AbortSignal;
    f.request.mockImplementationOnce((supplied, mark) => {
      signal = supplied;
      mark();
      return waiting.promise;
    });
    f.controller.activate();
    f.deliver.mockImplementationOnce((view) => {
      f.views.push(view);
      void f.controller.start();
    });
    const operation = f.controller.start();
    await f.controller.start();
    expect(f.request).toHaveBeenCalledTimes(1);
    f.controller.deactivate();
    expect(signal.aborted).toBe(true);
    f.controller.activate();
    waiting.resolve({
      state: "signed_out",
      sessionDenied: true,
      provider: "acknowledged",
      next: "/login",
    });
    await operation;
    expect(f.views).toEqual(["ready", "working", "unknown"]);
    expect(f.controller.canStart()).toBe(false);
  });
});
