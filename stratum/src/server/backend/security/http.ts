import type { CustomerCommand } from "../contracts/customer.js";

export class CustomerDenied extends Error {
  constructor(readonly status: number = 503) {
    super("Customer operation unavailable.");
  }
}
export class CustomerOutcomeUnknown extends Error {
  constructor(readonly operation: CustomerCommand["kind"]) {
    super("Customer outcome is unknown.");
  }
}
export function privateJson(body: unknown, status = 200): Response {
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
export function customerDenial(error: unknown): Response {
  if (error instanceof CustomerOutcomeUnknown)
    return privateJson({ state: "unknown", operation: error.operation }, 503);
  const status = error instanceof CustomerDenied ? error.status : 503;
  return privateJson(
    {
      state: "denied",
      reason:
        status === 409
          ? "conflict"
          : status === 401
            ? "session"
            : status === 429
              ? "budget"
              : status === 400 || status === 413
                ? "validation"
                : "unavailable",
    },
    status,
  );
}
export async function boundedBytes(
  request: Request,
  maximum: number,
  milliseconds: number,
): Promise<Uint8Array> {
  return readBoundedStream(request.body, maximum, milliseconds, request.signal);
}
export async function boundedResponseBytes(
  response: Response,
  maximum: number,
  milliseconds: number,
  signal: AbortSignal,
): Promise<Uint8Array> {
  return readBoundedStream(response.body, maximum, milliseconds, signal);
}
async function readBoundedStream(
  stream: ReadableStream<Uint8Array> | null,
  maximum: number,
  milliseconds: number,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const reader = stream?.getReader();
  if (!reader) throw new CustomerDenied(400);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(milliseconds)]);
  let abort: () => void = () => undefined;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(new CustomerDenied());
    deadline.addEventListener("abort", abort, { once: true });
  });
  const chunks: Uint8Array[] = [];
  let size = 0;
  let done = false;
  try {
    for (;;) {
      if (deadline.aborted) throw new CustomerDenied();
      const part = await Promise.race([reader.read(), cancelled]);
      if (part.done) {
        done = true;
        break;
      }
      size += part.value.byteLength;
      if (size > maximum) throw new CustomerDenied(413);
      chunks.push(part.value);
    }
    return Buffer.concat(chunks);
  } finally {
    deadline.removeEventListener("abort", abort);
    if (!done) void reader.cancel().catch(() => undefined);
    try {
      reader.releaseLock();
    } catch {
      /* No payload/error logging. */
    }
  }
}
