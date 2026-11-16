import "server-only";

import { RequestDenied } from "./request-security";
import type { StaffRuntimeConfiguration } from "./staff-runtime-configuration";

/** One bounded shared-store attempt; callers interpret 0, never transport failures. */
export async function staffRedisCommand(
  configuration: StaffRuntimeConfiguration,
  command: readonly (string | number)[],
): Promise<0 | 1> {
  try {
    const response = await fetch(configuration.rateLimitUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${configuration.rateLimitToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(command),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(2500),
    });
    if (!response.ok) throw new RequestDenied(503);
    const reader = response.body?.getReader();
    if (!reader) throw new RequestDenied(503);
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.byteLength;
        if (size > 2048) throw new RequestDenied(503);
        chunks.push(part.value);
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
    const result: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
    );
    if (!result || typeof result !== "object" || !("result" in result) || "error" in result)
      throw new RequestDenied(503);
    if (result.result !== 0 && result.result !== 1) throw new RequestDenied(503);
    return result.result;
  } catch {
    // No retry/fallback or upstream diagnostic disclosure, even for lost replies.
    throw new RequestDenied(503);
  }
}
