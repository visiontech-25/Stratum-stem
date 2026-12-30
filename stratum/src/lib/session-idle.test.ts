import { NextRequest, NextResponse } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import { idleBoundary, publishIdle } from "./session-idle";

const origin = "https://admin.example.invalid";
const base = "__Host-stratum-";
const secret = "synthetic-clock-setting";
afterEach(() => vi.useRealTimers());

function session() {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-30T12:00:00Z"));
  const response = NextResponse.next();
  publishIdle(
    response,
    `${base}auth`,
    new Map([
      [`${base}auth.0`, "first"],
      [`${base}auth.1`, "second"],
    ]),
    secret,
  );
  const idle = response.cookies.get(`${base}idle`)!.value;
  return `${base}auth.0=first; ${base}auth.1=second; ${base}idle=${idle}; ${base}session=workspace; ${base}account-auth=customer`;
}

it("removes expired staff access before routing, preserving the customer session", () => {
  const cookie = session();
  vi.advanceTimersByTime(900_000);
  const request = new NextRequest(`${origin}/settings`, { headers: { cookie } });
  const headers = new Headers(request.headers);
  const finish = idleBoundary(request, headers, "stratum-", origin, secret);
  expect(headers.get("cookie")?.trim()).toBe(`${base}account-auth=customer`);
  expect(headers.has("x-app-idle-remaining")).toBe(false);
  if (typeof finish !== "function") throw new Error("Expected a page response");
  const expired = finish(NextResponse.next()).cookies.getAll();
  expect(expired).toHaveLength(4);
  expect(expired.every((item) => item.maxAge === 0 && item.httpOnly && item.secure)).toBe(true);
});

it.each(["changed chunk", "missing deadline", "malformed deadline"])(
  "withholds the staff session with a %s",
  (reason) => {
    const cookie = session().replace(
      reason === "changed chunk" ? /second/ : /stratum-idle=[^;]+/,
      reason === "missing deadline"
        ? "other=1"
        : reason === "changed chunk"
          ? "rotated"
          : "stratum-idle=invalid",
    );
    const request = new NextRequest(`${origin}/settings`, {
      headers: { cookie, "x-app-idle-remaining": "900000" },
    });
    const headers = new Headers(request.headers);
    idleBoundary(request, headers, "stratum-", origin, secret);
    expect(headers.has("x-app-idle-remaining")).toBe(false);
    expect(headers.get("cookie")).not.toMatch(/stratum-(?:auth|session|idle)/);
  },
);

it.each([
  { origin: "https://public.example.invalid" },
  { host: "other.example.invalid" },
  { "sec-fetch-site": "same-site" },
  { "x-session-activity": "focus" },
])("rejects an invalid staff activity request: %j", (override) => {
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
  const response = idleBoundary(request, new Headers(request.headers), "stratum-", origin, secret);
  if (typeof response === "function") throw new Error("Expected a clock response");
  expect(response.status).toBe(403);
  expect(response.cookies.getAll()).toEqual([]);
});

it("renews a live staff deadline only for explicit input, not background checks", async () => {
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
      "stratum-",
      origin,
      secret,
    );
    if (typeof response === "function") throw new Error("Expected a clock response");
    expect(await response.json()).toEqual({ remaining: signal === "input" ? 900_000 : 300_000 });
    expect(response.cookies.has(`${base}idle`)).toBe(signal === "input");
  }
});
