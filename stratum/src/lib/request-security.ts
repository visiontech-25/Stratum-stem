import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export class RequestDenied extends Error {
  constructor(readonly status: number = 403) {
    super("This request could not be accepted.");
    this.name = "RequestDenied";
  }
}

export const SAFE_RETURNS = ["/sessions"] as const;
export function safeReturn(value: string | null | undefined): string {
  return SAFE_RETURNS.find((path) => path === value) ?? "/sessions";
}

/** Ignore forwarded headers: the deployed ingress must preserve the reviewed Host. */
export function requireHost(request: Request, appOrigin: string): void {
  const expected = new URL(appOrigin);
  if (
    new URL(request.url).origin !== expected.origin ||
    request.headers.get("host") !== expected.host
  )
    throw new RequestDenied();
}

export function requireMutationOrigin(request: Request, appOrigin: string): void {
  requireHost(request, appOrigin);
  if (request.method !== "POST" || request.headers.get("origin") !== appOrigin)
    throw new RequestDenied();
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") throw new RequestDenied();
}

function signature(nonce: string, secret: string): string {
  return createHmac("sha256", secret).update(`stratum-csrf-v1:${nonce}`).digest("base64url");
}

export function newCsrfToken(secret: string): string {
  const nonce = randomBytes(32).toString("base64url");
  return `${nonce}.${signature(nonce, secret)}`;
}

export function validCsrfToken(token: string, secret: string): boolean {
  if (!/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/.test(token)) return false;
  const [nonce, mac] = token.split(".");
  return timingSafeEqual(Buffer.from(mac), Buffer.from(signature(nonce, secret)));
}

export function requireCsrf(cookie: string | undefined, submitted: string, secret: string): void {
  if (!cookie || !validCsrfToken(cookie, secret) || submitted.length !== cookie.length)
    throw new RequestDenied();
  if (!timingSafeEqual(Buffer.from(cookie), Buffer.from(submitted))) throw new RequestDenied();
}

/** Reads an allowlisted URL-encoded form under one stream-wide deadline and Request cancellation.
 * @param request Form request; cancellation does not confirm any downstream outcome.
 * @param allowed Exact accepted field names; duplicate or unknown fields are rejected.
 * @param maximum Maximum encoded body bytes: default 8 KiB, inquiry 64 KiB, large editor forms 128 KiB.
 * Decoded commands retain independent SQL/schema limits even when Unicode expands during encoding.
 * @returns Decoded fields only after the complete bounded body has been accepted.
 * @throws {RequestDenied} For unsupported media type, invalid fields/encoding, oversized body, timeout or cancellation.
 */
export async function boundedForm(
  request: Request,
  allowed: readonly string[],
  maximum: 4096 | 8192 | 16384 | 65536 | 131072 = 8192,
): Promise<Record<string, string>> {
  if (
    request.headers.get("content-type")?.split(";")[0].trim() !==
    "application/x-www-form-urlencoded"
  )
    throw new RequestDenied(415);
  const declared = request.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maximum))
    throw new RequestDenied(413);
  if (!request.body || request.signal.aborted) throw new RequestDenied(400);
  let reader: ReadableStreamDefaultReader<Uint8Array>;
  try {
    reader = request.body.getReader();
  } catch {
    throw new RequestDenied(400);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(new RequestDenied(400));
    request.signal.addEventListener("abort", abort, { once: true });
  });
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new RequestDenied(408)), 5000);
  });
  try {
    for (;;) {
      if (request.signal.aborted) throw new RequestDenied(400);
      const result = await Promise.race([reader.read(), deadline, cancelled]);
      if (request.signal.aborted) throw new RequestDenied(400);
      if (result.done) break;
      size += result.value.byteLength;
      if (size > maximum) throw new RequestDenied(413);
      chunks.push(result.value);
    }
    const parameters = new URLSearchParams(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
    );
    const output: Record<string, string> = {};
    for (const [key, value] of parameters) {
      if (!allowed.includes(key) || Object.hasOwn(output, key)) throw new RequestDenied(400);
      output[key] = value;
    }
    return output;
  } catch (error) {
    // Do not wait for stalled cleanup or expose cancellation failure details.
    try {
      void reader.cancel().catch(() => undefined);
    } catch {
      /* Cleanup is best-effort. */
    }
    if (error instanceof RequestDenied) throw error;
    throw new RequestDenied(400);
  } finally {
    if (timer) clearTimeout(timer);
    request.signal.removeEventListener("abort", abort);
    try {
      reader.releaseLock();
    } catch {
      /* Cleanup is best-effort. */
    }
    void cancelled.catch(() => undefined);
  }
}
