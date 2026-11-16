import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountLogoutFailed, requestAccountLogout } from "./account-logout-request";

// Authored, NOT RUN. Real bounded protocol, synthetic fetch: no server/provider evidence.
const csrf = `${"c".repeat(43)}.${"m".repeat(43)}`;
const preparation = { csrf, captchaSiteKey: "s".repeat(24), captchaBinding: "a".repeat(64) };
const acknowledged = {
  state: "signed_out",
  sessionDenied: true,
  provider: "acknowledged",
  next: "/login",
};
const partial = {
  error: "Session access is denied, but provider logout is not confirmed.",
  sessionDenied: true,
  provider: "unknown",
};
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("explicit current-account logout transport", () => {
  it("prepares once and posts only signed CSRF with no credential or scope fields", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json(preparation))
      .mockResolvedValueOnce(json(acknowledged));
    vi.stubGlobal("fetch", fetch);
    const attempted = vi.fn();
    expect(await requestAccountLogout(new AbortController().signal, attempted)).toEqual(
      acknowledged,
    );
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(attempted).toHaveBeenCalledTimes(1);
    const [endpoint, options] = fetch.mock.calls[1] as [string, RequestInit];
    expect(endpoint).toBe("/api/account/logout");
    expect(String(options.body)).toBe(new URLSearchParams({ csrf }).toString());
    expect(options).toMatchObject({
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
    });
  });
  it("preserves shared-session denial with unknown provider acknowledgement", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(json(preparation)).mockResolvedValueOnce(json(partial, 503)),
    );
    expect(await requestAccountLogout(new AbortController().signal, vi.fn())).toEqual({
      state: "logout_unconfirmed",
      sessionDenied: true,
      provider: "unknown",
    });
  });
  it("preserves ordinary denial without claiming revocation", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(json(preparation))
        .mockResolvedValueOnce(json({ error: "This account request could not be accepted." }, 401)),
    );
    expect(await requestAccountLogout(new AbortController().signal, vi.fn())).toEqual({
      state: "denied",
    });
  });
  it.each([{}, { ...preparation, extra: true }])(
    "stops malformed preparation without logout (%#)",
    async (body) => {
      const fetch = vi.fn().mockResolvedValueOnce(json(body));
      vi.stubGlobal("fetch", fetch);
      const mark = vi.fn();
      await expect(requestAccountLogout(new AbortController().signal, mark)).rejects.toMatchObject({
        mutationAttempted: false,
      });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(mark).not.toHaveBeenCalled();
    },
  );
  it.each([
    { state: "signed_out", sessionDenied: false, provider: "acknowledged", next: "/login" },
    { ...acknowledged, next: "https://other.example.invalid" },
    { ...acknowledged, extra: true },
    { state: "identity_verified", next: "/account" },
    { error: "synthetic-private-detail" },
  ])(
    "treats contradictory/unrelated/malformed POST replies as unknown without retry (%#)",
    async (body) => {
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(json(preparation))
        .mockResolvedValueOnce(json(body));
      vi.stubGlobal("fetch", fetch);
      const operation = requestAccountLogout(new AbortController().signal, vi.fn());
      await expect(operation).rejects.toBeInstanceOf(AccountLogoutFailed);
      await expect(operation).rejects.toMatchObject({
        mutationAttempted: true,
        message: "Logout outcome is unknown. Do not repeat the submitted request.",
      });
      expect(fetch).toHaveBeenCalledTimes(2);
    },
  );
  it("bounds a nonsettling POST and reports unknown rather than rollback", async () => {
    vi.useFakeTimers();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json(preparation))
      .mockImplementationOnce(() => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetch);
    const attempted = vi.fn();
    const operation = requestAccountLogout(new AbortController().signal, attempted);
    const denied = expect(operation).rejects.toMatchObject({ mutationAttempted: true });
    await vi.advanceTimersByTimeAsync(30_000);
    await denied;
    expect(attempted).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("never fetches when already aborted", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const controller = new AbortController();
    controller.abort();
    await expect(requestAccountLogout(controller.signal, vi.fn())).rejects.toMatchObject({
      mutationAttempted: false,
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});
