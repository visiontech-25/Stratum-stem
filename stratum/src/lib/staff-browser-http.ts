const MAX_REPLY_BYTES = 65_536;

function invalidReply(): Error {
  return new Error("The protected response could not be accepted.");
}

/** App-local fixed-endpoint transport. Abort bounds waits, not server effects or rollback.
 * @param maximum Fixed maximum UTF-8 reply bytes: contact settings32 KiB, ordinary replies64 KiB, media/inquiries1 MiB, exports/policy2 MiB, FAQ4000000 bytes or team profiles16 MiB.
 * @returns Parsed object and HTTP status; callers must validate exact workflow evidence.
 * @throws Error for cancellation, oversized/malformed JSON or unsupported content type.
 */
export async function staffBoundedJson(
  endpoint: string,
  options: RequestInit,
  signal: AbortSignal,
  maximum: 32_768 | 65_536 | 1_048_576 | 2_097_152 | 4_000_000 | 16_777_216 = MAX_REPLY_BYTES,
): Promise<{ status: number; body: Record<string, unknown> }> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let response: Response | undefined;
  let cancelledBody: ReadableStream<Uint8Array> | undefined;
  const cancelBody = (body: ReadableStream<Uint8Array>) => {
    if (cancelledBody === body) return;
    cancelledBody = body;
    void body.cancel().catch(() => undefined);
  };
  let rejectCancellation!: (reason: Error) => void;
  const cancelled = new Promise<never>((_, reject) => {
    rejectCancellation = reject;
  });
  const abort = () => rejectCancellation(invalidReply());
  signal.addEventListener("abort", abort, { once: true });
  const wait = <T>(promise: Promise<T>): Promise<T> => Promise.race([promise, cancelled]);
  try {
    if (signal.aborted) throw invalidReply();
    const pending = fetch(endpoint, {
      ...options,
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
      signal,
    });
    // A late response must not retain an unread body after the caller stopped waiting.
    void pending.then(
      (response) => {
        if (signal.aborted && response.body) cancelBody(response.body);
      },
      () => undefined,
    );
    response = await wait(pending);
    if (
      signal.aborted ||
      response.redirected ||
      !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(
        response.headers.get("content-type") ?? "",
      )
    )
      throw invalidReply();
    const declared = response.headers.get("content-length");
    if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maximum))
      throw invalidReply();
    if (!response.body) throw invalidReply();
    reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const part = await wait(reader.read());
      if (part.done) break;
      length += part.value.byteLength;
      if (length > maximum) throw invalidReply();
      chunks.push(part.value);
    }
    if (signal.aborted) throw invalidReply();
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const body: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!body || typeof body !== "object" || Array.isArray(body)) throw invalidReply();
    return { status: response.status, body: body as Record<string, unknown> };
  } finally {
    signal.removeEventListener("abort", abort);
    // Never await potentially nonsettling cleanup. Attempt cancellation/release once.
    if (reader) {
      void reader.cancel().catch(() => undefined);
      reader.releaseLock();
    } else if (response?.body) cancelBody(response.body);
  }
}
