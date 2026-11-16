import { AccountResponseInvalid } from "./account-response-contract";

const MAX_REPLY_BYTES = 16_384;

/** Fixed-endpoint callers only. Cancellation bounds waits even when fetch/read ignores AbortSignal. */
export async function accountBoundedJson(
  endpoint: string,
  options: RequestInit,
  signal: AbortSignal,
  milliseconds: number,
  maximum: 16_384 | 1_048_576 = MAX_REPLY_BYTES,
): Promise<{ status: number; body: unknown }> {
  const controller = new AbortController();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let response: Response | undefined;
  let cancelledBody: ReadableStream<Uint8Array> | undefined;
  const cancelBody = (body: ReadableStream<Uint8Array>) => {
    if (cancelledBody === body) return;
    cancelledBody = body;
    try {
      void body.cancel().catch(() => undefined);
    } catch {
      /* Cleanup cannot replace the outcome. */
    }
  };
  const abort = () => controller.abort();
  const cancelled = new Promise<never>((_, reject) => {
    controller.signal.addEventListener("abort", () => reject(new AccountResponseInvalid()), {
      once: true,
    });
  });
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  const timer = setTimeout(abort, milliseconds);
  const wait = <T>(promise: Promise<T>): Promise<T> => Promise.race([promise, cancelled]);
  try {
    if (controller.signal.aborted) throw new AccountResponseInvalid();
    const pending = fetch(endpoint, {
      ...options,
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
      signal: controller.signal,
    });
    // A fetch that ignores abort may settle after our wait has already ended.
    void pending.then(
      (lateResponse) => {
        if (controller.signal.aborted && lateResponse.body) cancelBody(lateResponse.body);
      },
      () => undefined,
    );
    response = await wait(pending);
    if (
      controller.signal.aborted ||
      response.redirected ||
      !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(
        response.headers.get("content-type") ?? "",
      )
    )
      throw new AccountResponseInvalid();
    const declared = response.headers.get("content-length");
    if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maximum))
      throw new AccountResponseInvalid();
    if (!response.body) throw new AccountResponseInvalid();
    reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const part = await wait(reader.read());
      if (controller.signal.aborted) throw new AccountResponseInvalid();
      if (part.done) break;
      length += part.value.byteLength;
      if (length > maximum) throw new AccountResponseInvalid();
      chunks.push(part.value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const body: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return { status: response.status, body };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    // Cleanup is best-effort and never awaited; it cannot replace success/failure or prove rollback.
    if (reader) {
      try {
        void reader.cancel().catch(() => undefined);
      } catch {
        /* No cleanup details escape. */
      }
      try {
        reader.releaseLock();
      } catch {
        /* Still dispose the owned timer/listener/abort state. */
      }
    } else if (response?.body) cancelBody(response.body);
    controller.abort();
    void cancelled.catch(() => undefined);
  }
}
