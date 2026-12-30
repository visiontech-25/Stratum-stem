import { NextRequest, NextResponse } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import { idleBoundary, publishIdle } from "./session-idle";

const origin = "https://public.example.invalid";
const base = "__Host-stratum-account-";
const secret = "synthetic-clock-setting";
afterEach(() => vi.useRealTimers());

function session() {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-30T12:00:00Z"));
  const response = NextResponse.next();
  publishIdle(response, `${base}auth`, new Map([[`${base}auth`, "customer"]]), secret);
  const idle = response.cookies.get(`${base}idle`)!.value;
  return `${base}auth=customer; ${base}idle=${idle}; __Host-stratum-auth=staff`;
}

it("preserves the staff cookie and a pending sign-in verifier when customer access expires", () => {
  const cookie = `${session()}; ${base}auth-code-verifier=pending`;
  vi.advanceTimersByTime(900_000);
  const request = new NextRequest(`${origin}/account`, { headers: { cookie } });
  const headers = new Headers(request.headers);
  const finish = idleBoundary(request, headers, "stratum-account-", origin, secret);
  expect(headers.get("cookie")?.trim()).toBe(
    `__Host-stratum-auth=staff; ${base}auth-code-verifier=pending`,
  );
  expect(headers.has("x-app-idle-remaining")).toBe(false);
  if (typeof finish !== "function") throw new Error("Expected a page response");
  const expired = finish(NextResponse.next()).cookies.getAll();
  expect(expired).toHaveLength(2);
  expect(expired.every((item) => item.maxAge === 0 && item.httpOnly && item.secure)).toBe(true);
});

it("clears the customer deadline on logout even with a pending sign-in verifier", () => {
  const response = NextResponse.next();
  publishIdle(response, `${base}auth`, new Map([[`${base}auth-code-verifier`, "pending"]]), secret);
  expect(response.cookies.get(`${base}idle`)).toMatchObject({
    value: "",
    maxAge: 0,
    httpOnly: true,
    secure: true,
  });
});

it("does not carry a deadline over to a rotated customer identity", () => {
  const cookie = session().replace("auth=customer", "auth=rotated");
  const request = new NextRequest(`${origin}/account`, {
    headers: { cookie, "x-app-idle-remaining": "900000" },
  });
  const headers = new Headers(request.headers);
  idleBoundary(request, headers, "stratum-account-", origin, secret);
  expect(headers.has("x-app-idle-remaining")).toBe(false);
  expect(headers.get("cookie")).toBe("__Host-stratum-auth=staff");
});

it.each([
  { origin: "https://admin.example.invalid" },
  { host: "other.example.invalid" },
  { "sec-fetch-site": "same-site" },
  { "x-session-activity": "focus" },
])("rejects an invalid customer activity request: %j", (override) => {
  const request = new NextRequest(`${origin}/api/session-idle`, {
    method: "POST",
    headers: {
      cookie: session(),
      origin,
      host: new URL(origin).host,
      "sec-fetch-site": "same-origin",
      "x-session-activity": "input",
      ...override,
    },
  });
  const response = idleBoundary(
    request,
    new Headers(request.headers),
    "stratum-account-",
    origin,
    secret,
  );
  if (typeof response === "function") throw new Error("Expected a clock response");
  expect(response.status).toBe(403);
  expect(response.cookies.getAll()).toEqual([]);
});

it("checks remaining time without extending it, then renews only on customer input", async () => {
  const cookie = session();
  vi.advanceTimersByTime(600_000);
  for (const signal of ["check", "input"]) {
    const request = new NextRequest(`${origin}/api/session-idle`, {
      method: "POST",
      headers: {
        cookie,
        origin,
        host: new URL(origin).host,
        "sec-fetch-site": "same-origin",
        "x-session-activity": signal,
      },
    });
    const response = idleBoundary(
      request,
      new Headers(request.headers),
      "stratum-account-",
      origin,
      secret,
    );
    if (typeof response === "function") throw new Error("Expected a clock response");
    expect(await response.json()).toEqual({ remaining: signal === "input" ? 900_000 : 300_000 });
    expect(response.cookies.has(`${base}idle`)).toBe(signal === "input");
  }
});
