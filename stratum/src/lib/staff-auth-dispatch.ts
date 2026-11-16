import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";
import { RequestDenied } from "./request-security";

/** Closed, request-local Auth allowlist; enrollment permits only the fixed initial TOTP body. */
export type StaffAuthDispatch =
  | Readonly<{ kind: "factors" }>
  | Readonly<{ kind: "enroll" }>
  | Readonly<{ kind: "challenge"; factorId: string }>
  | Readonly<{ kind: "verify"; factorId: string; challengeId: string; code: string }>;
export type StaffAuthDispatchKind = StaffAuthDispatch["kind"];

/** Independent of SDK errors: attempted means fetch was invoked, not provider acceptance. */
export class StaffAuthDispatchFailure extends Error {
  constructor(
    readonly operation: StaffAuthDispatchKind,
    readonly dispatch: "not_dispatched" | "attempted",
  ) {
    super("The guarded Auth operation was not confirmed.");
    this.name = "StaffAuthDispatchFailure";
  }
}

type Allowance = {
  operation: StaffAuthDispatchKind;
  token: string;
  url: string;
  method: "GET" | "POST";
  body: string | undefined;
  requireFresh: () => void;
  controller: AbortController;
  active: boolean;
  attempted: boolean;
  violated: boolean;
};

/** One instance per originating SSR adapter; never a module-global allowance/token.
 * @param readOnly Page admission allows only fixed Auth user/JWKS GETs; refresh and all mutations fail before dispatch.
 */
export function createStaffAuthDispatchGuard(
  request: Request,
  supabaseUrl: string,
  suppressCookies: () => void,
  readOnly = false,
) {
  const scope = new AsyncLocalStorage<Allowance>();
  let running = false;
  let current: Allowance | undefined;
  let closed = false;
  let poisoned = false;
  const endpoint = `${supabaseUrl.replace(/\/$/, "")}/auth/v1`;
  const deny = (allowance: Allowance): never => {
    allowance.violated = true;
    poisoned = true;
    allowance.controller.abort();
    suppressCookies();
    throw new StaffAuthDispatchFailure(
      allowance.operation,
      allowance.attempted ? "attempted" : "not_dispatched",
    );
  };

  return {
    close() {
      closed = true;
    },
    requireUsable() {
      if (closed || poisoned || request.signal.aborted) throw new RequestDenied(401);
    },
    canPublishCookies(): boolean {
      const allowance = scope.getStore();
      if (closed || poisoned || request.signal.aborted || (allowance && !allowance.active)) {
        poisoned = true;
        suppressCookies();
        return false;
      }
      return true;
    },
    async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const allowance = scope.getStore();
      if (closed || poisoned || request.signal.aborted) {
        if (allowance) return deny(allowance);
        throw new RequestDenied(401);
      }
      const callerSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
      if (
        readOnly &&
        (allowance ||
          typeof input !== "string" ||
          init?.method !== "GET" ||
          init?.body !== undefined ||
          (input !== `${endpoint}/user` && input !== `${endpoint}/.well-known/jwks.json`))
      ) {
        // Poison the whole render adapter: the SDK may fall back to a stored token after a refused refresh.
        poisoned = true;
        suppressCookies();
        // A nonretryable local response prevents the SDK refresh backoff; no provider request occurred.
        return Response.json(
          { msg: "Render-time Auth mutation is not permitted." },
          { status: 401 },
        );
      }
      if (allowance) {
        try {
          allowance.requireFresh();
          // Pinned Auth SDK sends URL + init, not streams/Request objects. Reject other shapes.
          const headers = new Headers(init?.headers);
          if (
            !allowance.active ||
            allowance.controller.signal.aborted ||
            allowance.attempted ||
            typeof input !== "string" ||
            input !== allowance.url ||
            init?.method !== allowance.method ||
            init?.body !== allowance.body ||
            callerSignal?.aborted ||
            headers.get("authorization") !== `Bearer ${allowance.token}` ||
            (allowance.method === "POST" &&
              headers.get("content-type") !== "application/json;charset=UTF-8")
          )
            return deny(allowance);
        } catch {
          return deny(allowance);
        }
      } else if (running && current) {
        // Unscoped concurrent SDK work cannot borrow the active operation's authority.
        return deny(current);
      }
      const signal = AbortSignal.any([
        request.signal,
        AbortSignal.timeout(8000),
        ...(callerSignal ? [callerSignal] : []),
        ...(allowance ? [allowance.controller.signal] : []),
      ]);
      if (signal.aborted) {
        if (allowance) return deny(allowance);
        throw new RequestDenied(401);
      }
      if (allowance) allowance.attempted = true;
      // No token replacement, refresh, retry or redirect is performed by this seam.
      return fetch(input, { ...init, cache: "no-store", redirect: "error", signal });
    },
    async run<Result>(
      operation: StaffAuthDispatch,
      token: string,
      requireFresh: () => void,
      work: () => Promise<Result>,
    ): Promise<Result> {
      requireFresh();
      if (closed || poisoned || running || request.signal.aborted || !token)
        throw new RequestDenied(401);
      const path =
        operation.kind === "factors"
          ? "/user"
          : operation.kind === "enroll"
            ? "/factors"
            : `/factors/${operation.factorId}/${operation.kind}`;
      const body =
        operation.kind === "factors"
          ? undefined
          : JSON.stringify(
              operation.kind === "enroll"
                ? { factor_type: "totp" }
                : operation.kind === "challenge"
                  ? { factorId: operation.factorId }
                  : { challenge_id: operation.challengeId, code: operation.code },
            );
      const allowance: Allowance = {
        operation: operation.kind,
        token,
        requireFresh,
        url: `${endpoint}${path}`,
        method: operation.kind === "factors" ? "GET" : "POST",
        body,
        controller: new AbortController(),
        active: true,
        attempted: false,
        violated: false,
      };
      running = true;
      current = allowance;
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(10000)]);
      let onAbort: () => void = () => {};
      try {
        const interrupted = new Promise<never>((_, reject) => {
          onAbort = () => {
            allowance.controller.abort();
            reject(
              new StaffAuthDispatchFailure(
                operation.kind,
                allowance.attempted ? "attempted" : "not_dispatched",
              ),
            );
          };
          signal.addEventListener("abort", onAbort, { once: true });
          if (signal.aborted) onAbort();
        });
        const result = await Promise.race([scope.run(allowance, work), interrupted]);
        requireFresh();
        if (signal.aborted || allowance.violated || !allowance.attempted) return deny(allowance);
        return result;
      } catch {
        return deny(allowance);
      } finally {
        // ALS propagates to inherited async work: explicitly invalidate it after settlement.
        allowance.active = false;
        allowance.controller.abort();
        allowance.token = "";
        signal.removeEventListener("abort", onAbort);
        running = false;
        current = undefined;
      }
    },
  };
}
