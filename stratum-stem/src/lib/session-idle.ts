import { createHmac, timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";

const lifetime = 15 * 60_000;
const clockHeader = "x-app-idle-remaining";
type Jar = ReadonlyMap<string, string>;

function binding(auth: string, jar: Jar) {
  return [...jar].filter(([key]) => key === auth || key.startsWith(`${auth}.`)).sort();
}

function stamp(secret: string, auth: string, jar: Jar, end: number) {
  const mac = createHmac("sha256", secret)
    .update(JSON.stringify(["idle-v1", auth, end, binding(auth, jar)]))
    .digest("base64url");
  return `${end}.${mac}`;
}

/** Bind the idle deadline to the exact Auth chunks on sign-in, rotation or deletion.
 * The enclosing response retains any shorter cookie or absolute session deadlines.
 */
export function publishIdle(
  response: NextResponse,
  auth: string,
  jar: Jar,
  secret: string,
  end = Date.now() + lifetime,
) {
  const active = binding(auth, jar).length > 0;
  response.cookies.set(`${auth.slice(0, -4)}idle`, active ? stamp(secret, auth, jar, end) : "", {
    secure: auth.startsWith("__Host-"),
    path: "/",
    sameSite: "lax",
    httpOnly: true,
    maxAge: active ? Math.ceil((end - Date.now()) / 1000) : 0,
  });
}

/** Restrict this app's cookie namespace before routing. Never authenticates a user.
 * Only a same-origin explicit input signal extends a live deadline. Expired or pre-upgrade
 * cookies cannot reach a handler, including after sleep or when JavaScript is disabled.
 * @returns A clock response, or a finalizer for the ordinary hardened proxy response.
 */
export function idleBoundary(
  request: NextRequest,
  headers: Headers,
  prefix: string,
  origin?: string,
  secret?: string,
) {
  headers.delete(clockHeader);
  const secure = origin?.startsWith("https://") ?? false;
  const base = `${secure ? "__Host-" : ""}${prefix}`;
  const auth = `${base}auth`,
    idle = `${base}idle`,
    handle = `${base}session`;
  const jar = new Map(request.cookies.getAll().map(({ name, value }) => [name, value]));
  const stored = jar.get(idle) ?? "";
  const end = Number(stored.split(".")[0]);
  const now = Date.now();
  const active = binding(auth, jar).length > 0;
  const valid =
    active &&
    !!secret &&
    /^\d{13}\.[\w-]{43}$/.test(stored) &&
    end > now &&
    end <= now + lifetime &&
    timingSafeEqual(Buffer.from(stored), Buffer.from(stamp(secret, auth, jar, end)));
  const expired = !valid && (active || jar.has(handle) || jar.has(idle));
  const remove = new Set([idle, handle, ...binding(auth, jar).map(([key]) => key)]);
  if (valid) headers.set(clockHeader, String(end - now));
  if (expired) {
    const kept = headers
      .get("cookie")
      ?.split(";")
      .filter((part) => !remove.has(part.trim().split("=", 1)[0]));
    if (kept?.length) headers.set("cookie", kept.join(";"));
    else headers.delete("cookie");
  }
  function finish(response: NextResponse) {
    if (expired) {
      for (const name of remove) {
        if (jar.has(name) && /^[\w.-]+$/.test(name))
          response.cookies.set(name, "", {
            path: "/",
            secure,
            sameSite: "lax",
            httpOnly: true,
            maxAge: 0,
          });
      }
      response.headers.set("Cache-Control", "private, no-store");
    }
    return response;
  }
  if (request.nextUrl.pathname !== "/api/session-idle") return finish;
  const signal = request.headers.get("x-session-activity");
  if (
    !origin ||
    request.method !== "POST" ||
    request.headers.get("origin") !== origin ||
    headers.get("host") !== new URL(origin).host ||
    request.headers.get("sec-fetch-site") !== "same-origin" ||
    (signal !== "check" && signal !== "input")
  )
    return new NextResponse(null, { status: 403 });
  const refresh = valid && signal === "input";
  const response = NextResponse.json(
    { remaining: valid ? (refresh ? lifetime : end - now) : 0 },
    {
      headers: { "Cache-Control": "private, no-store" },
    },
  );
  if (refresh) publishIdle(response, auth, jar, secret!, now + lifetime);
  return finish(response);
}
