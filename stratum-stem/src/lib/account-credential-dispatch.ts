import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";
import { AccountRequestDenied } from "./account-request-security";

export type AccountCredentialDispatch =
  | Readonly<{ kind: "reauthenticate" }>
  | Readonly<{ kind: "password"; password: string; nonce: string; currentPassword?: string }>
  | Readonly<{ kind: "recovery_password"; password: string }>;
export type AccountCredentialDispatchKind = AccountCredentialDispatch["kind"];

/** Dispatch evidence only. A native invocation is not provider settlement or credential authority. */
export class AccountCredentialDispatchFailure extends Error {
  constructor(
    readonly operation: AccountCredentialDispatchKind,
    readonly dispatch: "not_dispatched" | "attempted",
  ) {
    super("The credential operation was not confirmed.");
    this.name = "AccountCredentialDispatchFailure";
  }
}

type Allowance = {
  operation: AccountCredentialDispatchKind;
  token: string;
  url: string;
  method: "GET" | "PUT";
  body: string | undefined;
  requireFresh: () => void;
  controller: AbortController;
  active: boolean;
  attempted: boolean;
  violated: boolean;
};

/** Request-local confinement around supported SDK calls, never a grant or an alternative session store. */
export function createAccountCredentialDispatchGuard(
  request: Request,
  supabaseUrl: string,
  suppressCookies: () => void,
) {
  const scope = new AsyncLocalStorage<Allowance>();
  const endpoint = `${supabaseUrl.replace(/\/$/, "")}/auth/v1`;
  let current: Allowance | undefined;
  let closed = false;
  let poisoned = false;

  const deny = (allowance: Allowance): never => {
    allowance.violated = true;
    poisoned = true;
    allowance.controller.abort();
    suppressCookies();
    throw new AccountCredentialDispatchFailure(
      allowance.operation,
      allowance.attempted ? "attempted" : "not_dispatched",
    );
  };

  return {
    close() {
      closed = true;
      if (current) {
        current.violated = true;
        poisoned = true;
        current.controller.abort();
        suppressCookies();
      }
    },
    requireUsable() {
      if (closed || poisoned || request.signal.aborted) throw new AccountRequestDenied(401);
    },
    canPublishCookies(): boolean {
      const allowance = scope.getStore();
      if (
        closed ||
        poisoned ||
        request.signal.aborted ||
        (allowance && !allowance.active) ||
        (current && !allowance)
      ) {
        poisoned = true;
        current?.controller.abort();
        suppressCookies();
        return false;
      }
      return true;
    },
    async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const allowance = scope.getStore();
      if (closed || poisoned || request.signal.aborted) {
        if (allowance) return deny(allowance);
        throw new AccountRequestDenied(401);
      }
      const callerSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
      if (allowance) {
        try {
          allowance.requireFresh();
          const headers = new Headers(init?.headers);
          // Pinned SDK URL + init only; no refresh, alternate bearer, query, Request, stream or retry.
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
            (allowance.method === "PUT" &&
              headers.get("content-type") !== "application/json;charset=UTF-8")
          )
            return deny(allowance);
        } catch {
          return deny(allowance);
        }
      } else if (current) return deny(current);

      const signal = AbortSignal.any([
        request.signal,
        AbortSignal.timeout(8000),
        ...(callerSignal ? [callerSignal] : []),
        ...(allowance ? [allowance.controller.signal] : []),
      ]);
      if (signal.aborted) {
        if (allowance) return deny(allowance);
        throw new AccountRequestDenied(401);
      }
      if (allowance) allowance.attempted = true;
      // Outside a credential allowance this retains the existing general Auth transport, not a universal allowlist.
      return fetch(input, { ...init, cache: "no-store", redirect: "error", signal });
    },
    async run<Result>(
      operation: AccountCredentialDispatch,
      token: string,
      requireFresh: () => void,
      work: () => Promise<Result>,
    ): Promise<Result> {
      requireFresh();
      if (closed || poisoned || current || request.signal.aborted || !token)
        throw new AccountRequestDenied(401);
      if (
        operation.kind !== "reauthenticate" &&
        (operation.password.length < 12 || operation.password.length > 128)
      )
        throw new AccountRequestDenied(400);
      if (
        operation.kind === "password" &&
        (!/^[A-Za-z0-9]{6,128}$/.test(operation.nonce) ||
          (operation.currentPassword !== undefined &&
            (operation.currentPassword.length < 1 || operation.currentPassword.length > 128)))
      )
        throw new AccountRequestDenied(400);
      // Matches updateUser's exact attribute order and the two null PKCE fields in Auth JS 2.119.0.
      const body =
        operation.kind === "reauthenticate"
          ? undefined
          : JSON.stringify({
              password: operation.password,
              ...(operation.kind === "password"
                ? {
                    nonce: operation.nonce,
                    ...(operation.currentPassword === undefined
                      ? {}
                      : { current_password: operation.currentPassword }),
                  }
                : {}),
              code_challenge: null,
              code_challenge_method: null,
            });
      const allowance: Allowance = {
        operation: operation.kind,
        token,
        requireFresh,
        url: `${endpoint}/${operation.kind === "reauthenticate" ? "reauthenticate" : "user"}`,
        method: operation.kind === "reauthenticate" ? "GET" : "PUT",
        body,
        controller: new AbortController(),
        active: true,
        attempted: false,
        violated: false,
      };
      current = allowance;
      // Neither supported operation produces a replacement-session receipt. Do not publish saved old SDK state.
      suppressCookies();
      const signal = AbortSignal.any([
        request.signal,
        allowance.controller.signal,
        AbortSignal.timeout(10000),
      ]);
      let onAbort: () => void = () => {};
      try {
        const interrupted = new Promise<never>((_, reject) => {
          onAbort = () =>
            reject(
              new AccountCredentialDispatchFailure(
                allowance.operation,
                allowance.attempted ? "attempted" : "not_dispatched",
              ),
            );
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
        allowance.active = false;
        allowance.token = "";
        allowance.body = undefined;
        signal.removeEventListener("abort", onAbort);
        allowance.controller.abort();
        current = undefined;
      }
    },
  };
}
