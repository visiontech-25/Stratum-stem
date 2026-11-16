import { randomBytes, createHmac, timingSafeEqual } from "node:crypto";

export class AccountRequestDenied extends Error {
  constructor(readonly status = 403) {
    super("This account request could not be accepted.");
    this.name = "AccountRequestDenied";
  }
}

/** No forwarded Host authority. The reviewed ingress must preserve the raw Host. */
export function requireAccountHost(request: Request, appOrigin: string): void {
  if (
    new URL(request.url).origin !== appOrigin ||
    request.headers.get("host") !== new URL(appOrigin).host
  )
    throw new AccountRequestDenied();
}

export function requireAccountPost(request: Request, appOrigin: string): void {
  requireAccountHost(request, appOrigin);
  if (request.method !== "POST" || request.headers.get("origin") !== appOrigin)
    throw new AccountRequestDenied();
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") throw new AccountRequestDenied();
}

function csrfMac(nonce: string, secret: string) {
  return createHmac("sha256", secret)
    .update(`stratum-account-csrf-v1:${nonce}`)
    .digest("base64url");
}

export function newAccountCsrf(secret: string): string {
  const nonce = randomBytes(32).toString("base64url");
  return `${nonce}.${csrfMac(nonce, secret)}`;
}

export function validAccountCsrf(token: string, secret: string): boolean {
  if (!/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/.test(token)) return false;
  const [nonce, mac] = token.split(".");
  return timingSafeEqual(Buffer.from(mac), Buffer.from(csrfMac(nonce, secret)));
}

export function requireAccountCsrf(
  cookie: string | undefined,
  submitted: string,
  secret: string,
): void {
  if (
    !cookie ||
    !validAccountCsrf(cookie, secret) ||
    submitted.length !== cookie.length ||
    !timingSafeEqual(Buffer.from(cookie), Buffer.from(submitted))
  )
    throw new AccountRequestDenied();
}

/** One deadline covers the stream; optional cancellation bounds local waits, not remote effects. */
export async function accountBodyBytes(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
  milliseconds: number,
  status = 400,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (!body || signal?.aborted) throw new AccountRequestDenied(status);
  let reader: ReadableStreamDefaultReader<Uint8Array>;
  try {
    reader = body.getReader();
  } catch {
    throw new AccountRequestDenied(status);
  }
  const chunks: Uint8Array[] = [];
  let length = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(new AccountRequestDenied(status));
    signal?.addEventListener("abort", abort, { once: true });
  });
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new AccountRequestDenied(status)), milliseconds);
  });
  try {
    for (;;) {
      if (signal?.aborted) throw new AccountRequestDenied(status);
      const part = await Promise.race([reader.read(), deadline, cancelled]);
      if (signal?.aborted) throw new AccountRequestDenied(status);
      if (part.done) break;
      length += part.value.byteLength;
      if (length > maxBytes) throw new AccountRequestDenied(status);
      chunks.push(part.value);
    }
    return Buffer.concat(chunks, length);
  } catch (error) {
    if (error instanceof AccountRequestDenied) throw error;
    throw new AccountRequestDenied(status);
  } finally {
    if (timer) clearTimeout(timer);
    if (abort) signal?.removeEventListener("abort", abort);
    // Do not await potentially nonsettling cleanup or expose its failure details.
    try {
      void reader.cancel().catch(() => undefined);
    } catch {
      /* Cleanup is best-effort. */
    }
    try {
      reader.releaseLock();
    } catch {
      /* Cleanup is best-effort. */
    }
    void cancelled.catch(() => undefined);
  }
}

/** Reads unique allowlisted form fields within a fixed encoded-byte ceiling.
 * @param maximum Default 16 KiB; reviewed multiline inquiry callers may explicitly allow 64 KiB.
 * @returns Decoded fields; duplicates, unsupported fields, malformed encoding and oversized bodies deny.
 */
export async function boundedAccountForm(
  request: Request,
  allowed: readonly string[],
  maximum: 16384 | 65536 = 16384,
): Promise<Record<string, string>> {
  if (
    !/^application\/x-www-form-urlencoded(?:\s*;\s*charset=utf-8)?$/i.test(
      request.headers.get("content-type") ?? "",
    )
  )
    throw new AccountRequestDenied(415);
  const declared = request.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maximum))
    throw new AccountRequestDenied(413);
  const bytes = await accountBodyBytes(request.body, maximum, 5000, 400, request.signal);
  const output: Record<string, string> = Object.create(null) as Record<string, string>;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (!text) throw new AccountRequestDenied(400);
    for (const pair of text.split("&")) {
      const separator = pair.indexOf("=");
      if (separator < 1) throw new AccountRequestDenied(400);
      const decode = (value: string) => decodeURIComponent(value.replace(/\+/g, " "));
      const key = decode(pair.slice(0, separator));
      const value = decode(pair.slice(separator + 1));
      if (
        ["__proto__", "constructor", "prototype"].includes(key) ||
        !allowed.includes(key) ||
        Object.hasOwn(output, key)
      )
        throw new AccountRequestDenied(400);
      output[key] = value;
    }
    return output;
  } catch {
    throw new AccountRequestDenied(400);
  }
}
