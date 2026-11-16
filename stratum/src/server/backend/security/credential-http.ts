import type { CredentialOperation } from "../contracts/credentials.js";

/** Sanitized boundary denial; driver/provider errors and request values must not escape. */
export class CredentialDenied extends Error {
  constructor(readonly status = 503) {
    super("Credential operation unavailable.");
  }
}
/** Lost SQL acknowledgment is not a dispatch permit or permission to retry. */
export class CredentialSqlUnknown extends Error {
  constructor(
    readonly operation: CredentialOperation,
    readonly phase: "claim" | "receipt",
  ) {
    super("Credential outcome unknown.");
  }
}
/** Returns only bounded public-safe state with no cacheable credential response. */
export function credentialJson(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "CDN-Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow, noarchive",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
/** Maps only fixed classifications; never returns raw error messages or SQL details. */
export function credentialDenial(error: unknown): Response {
  if (error instanceof CredentialSqlUnknown)
    return credentialJson(
      { state: "unknown", operation: error.operation, phase: error.phase },
      503,
    );
  const status = error instanceof CredentialDenied ? error.status : 503;
  return credentialJson(
    {
      state: "denied",
      reason:
        status === 401
          ? "session"
          : status === 409
            ? "conflict"
            : status === 429
              ? "budget"
              : status === 400 || status === 413
                ? "validation"
                : "unavailable",
    },
    status,
  );
}
/** Reads at most maximum bytes within one deadline. Cancellation never proves remote rollback.
 * @throws CredentialDenied for missing, oversized, aborted or timed-out streams.
 */
export async function credentialBytes(
  stream: ReadableStream<Uint8Array> | null,
  maximum: number,
  milliseconds: number,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const reader = stream?.getReader();
  if (!reader) throw new CredentialDenied(400);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(milliseconds)]);
  let abort = () => {};
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(new CredentialDenied());
    deadline.addEventListener("abort", abort, { once: true });
  });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      if (deadline.aborted) throw new CredentialDenied();
      const part = await Promise.race([reader.read(), cancelled]);
      if (part.done) return Buffer.concat(chunks, size);
      size += part.value.byteLength;
      if (size > maximum) throw new CredentialDenied(413);
      chunks.push(part.value);
    }
  } finally {
    deadline.removeEventListener("abort", abort);
    try {
      void reader.cancel().catch(() => undefined);
    } catch {
      /* Cleanup cannot change the outcome. */
    }
    try {
      reader.releaseLock();
    } catch {
      /* Cleanup cannot change the outcome. */
    }
  }
}
