import { describe, expect, it, vi } from "vitest";
import {
  accountInitiationMessages,
  createAccountInitiationController,
  type AccountInitiationAccess,
  type AccountInitiationView,
} from "./account-initiation-controller";
import {
  AccountInitiationFailed,
  type AccountCredentials,
  type AccountInitiation,
} from "./account-initiation-request";
import type { AccountCaptchaContainers } from "./account-captcha-challenge";
import type { AccountReply } from "./account-response-contract";
import type { AccountTurnstileApi } from "./account-turnstile-contract";

type Services = NonNullable<Parameters<typeof createAccountInitiationController>[2]>;
const preparation = {
  csrf: `${"c".repeat(43)}.${"m".repeat(43)}`,
  captchaSiteKey: "s".repeat(24),
  captchaBinding: "a".repeat(64),
};
const originalOrigins = {
  appOrigin: "https://public.example",
  supabaseOrigin: "https://project.supabase.co",
};
const originalPolicy = { reviewed: true, nonce: "n".repeat(32) };
const originalCredentials = {
  email: " person@example.invalid ",
  password: "  existing password  ",
};
function readyAccess() {
  return {
    state: "ready" as const,
    origins: { ...originalOrigins },
    policy: { ...originalPolicy },
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function harness(
  access: AccountInitiationAccess = readyAccess(),
  command: AccountInitiation = "password",
) {
  const order: string[] = [];
  const views: AccountInitiationView[] = [];
  const fields = { ...originalCredentials };
  // Synthetic identity-only nodes: the injected acquire boundary never touches a real DOM/provider.
  const application = {} as HTMLElement;
  const hosted = {} as HTMLElement;
  const containers: AccountCaptchaContainers =
    command === "signup" || command === "resend"
      ? { application, hosted }
      : command === "google"
        ? { application }
        : { hosted };
  const tokens =
    command === "signup" || command === "resend"
      ? { application: "application-token", hosted: "hosted-token" }
      : command === "google"
        ? { application: "application-token" }
        : { hosted: "hosted-token" };
  const api: AccountTurnstileApi = {
    ready: vi.fn(),
    render: vi.fn(() => "widget"),
    execute: vi.fn(),
    reset: vi.fn(),
    remove: vi.fn(),
  };
  const lease = {
    take: vi.fn(() => {
      order.push("take");
      return tokens;
    }),
    dispose: vi.fn(() => {
      order.push("dispose");
    }),
  };
  const services = {
    prepare: vi.fn<Services["prepare"]>(async () => {
      order.push("prepare");
      return preparation;
    }),
    load: vi.fn<Services["load"]>(async () => {
      order.push("load");
      return api;
    }),
    acquire: vi.fn<Services["acquire"]>(async () => {
      order.push("acquire");
      return lease;
    }),
    submit: vi.fn<Services["submit"]>(
      async (_command, _preparation, _credentials, _tokens, _origins, _signal, mark) => {
        order.push("submit");
        mark();
        return { state: "denied" };
      },
    ),
  };
  const deliver = vi.fn((view: AccountInitiationView) => {
    order.push(`view:${view.state}`);
    views.push(view);
  });
  const controller = createAccountInitiationController(access, deliver, services);
  const input = {
    readEmail: vi.fn(() => {
      order.push("read-email");
      return fields.email;
    }),
    readCredentials: vi.fn(() => {
      order.push("read");
      return fields;
    }),
    clearPassword: vi.fn(() => {
      order.push("clear");
      fields.password = "";
    }),
    containers: vi.fn(() => {
      order.push("containers");
      return containers;
    }),
  };
  return {
    controller,
    services,
    input,
    fields,
    order,
    views,
    deliver,
    lease,
    tokens,
    containers,
    api,
  };
}

describe("account initiation controller (injected synthetic boundaries; execution deferred)", () => {
  it("captures the signup display name before asynchronous preparation and omits it for sign-in", async () => {
    for (const command of ["signup", "password"] as const) {
      const h = harness(readyAccess(), command);
      const fields = { ...originalCredentials, fullName: "Ada Student" };
      h.input.readCredentials.mockImplementation(() => fields);
      const pending = deferred<typeof preparation>();
      h.services.prepare.mockReturnValueOnce(pending.promise);
      h.controller.activate();
      const work = h.controller.start(command, h.input);
      fields.fullName = "Changed after preparation";
      pending.resolve(preparation);
      await work;
      expect(h.services.submit.mock.calls[0][2]).toEqual({
        ...originalCredentials,
        ...(command === "signup" ? { fullName: "Ada Student" } : {}),
      });
    }
  });
  it("does no request/provider/field work at creation, activation or deactivation", async () => {
    const h = harness();
    expect(h.controller.available).toBe(true);
    expect(h.controller.canStart()).toBe(false);
    await h.controller.start("password", h.input);
    h.controller.activate();
    expect(h.controller.canStart()).toBe(true);
    h.controller.deactivate();
    await h.controller.start("password", h.input);
    expect(h.order).toEqual(["view:ready"]);
    for (const service of Object.values(h.services)) expect(service).not.toHaveBeenCalled();
    for (const method of Object.values(h.api)) expect(method).not.toHaveBeenCalled();
  });

  it("captures disabled/unreviewed/invalid-nonce access once and never exposes ready controls", async () => {
    const cases: AccountInitiationAccess[] = [
      { state: "disabled" },
      { ...readyAccess(), policy: { ...originalPolicy, reviewed: false } },
      ...["", "n".repeat(31), "n".repeat(33), "_".repeat(32)].map((nonce) => ({
        ...readyAccess(),
        policy: { reviewed: true, nonce },
      })),
    ];
    for (const access of cases) {
      const h = harness(access);
      if (access.state === "ready") Object.assign(access.policy, originalPolicy);
      else Object.assign(access, readyAccess());
      h.controller.activate();
      expect(h.controller.available).toBe(false);
      expect(h.controller.canStart()).toBe(false);
      for (const command of ["password", "signup", "resend", "google"] as const)
        await h.controller.start(command, h.input);
      expect(h.order).toEqual(["view:ready"]);
      for (const service of Object.values(h.services)) expect(service).not.toHaveBeenCalled();
    }
  });

  it("copies and freezes only the initial public policy/origins, including across asynchronous waits", async () => {
    const access = {
      ...readyAccess(),
      secret: "never-copy-extra-fields",
      origins: { ...originalOrigins, extra: "never-copy-origin-extra" },
      policy: { ...originalPolicy, extra: "never-copy-policy-extra" },
    };
    const h = harness(access);
    const pending = deferred<typeof preparation>();
    h.services.prepare.mockReturnValueOnce(pending.promise);
    h.controller.activate();
    const work = h.controller.start("password", h.input);
    access.origins.appOrigin = "https://changed.example";
    access.origins.supabaseOrigin = "https://changed.supabase.co";
    access.policy.reviewed = false;
    access.policy.nonce = "x".repeat(32);
    pending.resolve(preparation);
    await work;
    const policy = h.services.load.mock.calls[0][0];
    const origins = h.services.submit.mock.calls[0][4];
    expect(policy).toEqual(originalPolicy);
    expect(origins).toEqual(originalOrigins);
    expect(policy).not.toBe(access.policy);
    expect(origins).not.toBe(access.origins);
    expect(Object.isFrozen(policy)).toBe(true);
    expect(Object.isFrozen(origins)).toBe(true);
    expect(h.controller.available).toBe(true);
    expect(h.controller.canStart()).toBe(false);
  });

  it("locks synchronously across all commands before reading/clearing credentials or preparing", async () => {
    const h = harness();
    const pending = deferred<typeof preparation>();
    h.services.prepare.mockReturnValueOnce(pending.promise);
    h.input.readCredentials.mockImplementationOnce(() => {
      expect(h.controller.canStart()).toBe(false);
      void h.controller.start("google", h.input);
      return h.fields;
    });
    h.controller.activate();
    const work = h.controller.start("password", h.input);
    await h.controller.start("signup", h.input);
    await h.controller.start("google", h.input);
    expect(h.input.readCredentials).toHaveBeenCalledTimes(1);
    expect(h.input.clearPassword).toHaveBeenCalledTimes(1);
    expect(h.services.prepare).toHaveBeenCalledTimes(1);
    pending.resolve(preparation);
    await work;
    expect(h.services.submit).toHaveBeenCalledTimes(1);
  });

  it("clears the visible password before preparation and preserves an independent exact-byte snapshot", async () => {
    const h = harness();
    const pending = deferred<typeof preparation>();
    h.services.prepare.mockImplementationOnce(() => {
      h.order.push("prepare");
      expect(h.fields.password).toBe("");
      return pending.promise;
    });
    h.controller.activate();
    const work = h.controller.start("password", h.input);
    expect(h.order).toEqual(["view:ready", "read", "clear", "view:working", "prepare"]);
    h.fields.email = "changed@example.invalid";
    h.fields.password = "changed visible password";
    pending.resolve(preparation);
    await work;
    expect(h.services.submit.mock.calls[0][2]).toEqual(originalCredentials);
    expect(h.services.submit.mock.calls[0][2]).not.toBe(h.fields);
    expect(h.order).toEqual([
      "view:ready",
      "read",
      "clear",
      "view:working",
      "prepare",
      "load",
      "containers",
      "acquire",
      "take",
      "submit",
      "view:denied",
      "dispose",
    ]);
    expect(h.lease.take).toHaveBeenCalledTimes(1);
    expect(h.lease.dispose).toHaveBeenCalledTimes(1);
  });

  it.each(["password", "signup", "resend", "google"] as const)(
    "hands off only the %s command's credentials/containers/tokens",
    async (command) => {
      const h = harness(readyAccess(), command);
      h.controller.activate();
      await h.controller.start(command, h.input);
      const signal = h.services.prepare.mock.calls[0][0];
      expect(h.services.load).toHaveBeenCalledWith(originalPolicy, signal);
      expect(h.services.acquire).toHaveBeenCalledWith(
        command,
        preparation,
        h.containers,
        h.api,
        signal,
      );
      expect(h.services.submit).toHaveBeenCalledWith(
        command,
        preparation,
        command === "google"
          ? undefined
          : command === "resend"
            ? { email: originalCredentials.email }
            : originalCredentials,
        h.tokens,
        originalOrigins,
        signal,
        expect.any(Function),
      );
      expect(h.input.clearPassword).toHaveBeenCalledTimes(1);
      if (command === "google" || command === "resend")
        expect(h.input.readCredentials).not.toHaveBeenCalled();
      else expect(h.input.readCredentials).toHaveBeenCalledTimes(1);
      if (command === "resend") expect(h.input.readEmail).toHaveBeenCalledTimes(1);
      else expect(h.input.readEmail).not.toHaveBeenCalled();
      expect(h.lease.take).toHaveBeenCalledTimes(1);
    },
  );

  it("resends from an independent email snapshot without reading credentials or password", async () => {
    const h = harness(readyAccess(), "resend");
    const pending = deferred<typeof preparation>();
    const readPassword = vi.fn(() => {
      throw new Error("password must never be read");
    });
    Object.defineProperty(h.fields, "password", {
      configurable: true,
      get: readPassword,
      set: vi.fn(),
    });
    h.input.readCredentials.mockImplementation(() => {
      throw new Error("credentials must never be read");
    });
    h.input.readEmail.mockImplementationOnce(() => {
      h.order.push("read-email");
      expect(h.controller.canStart()).toBe(false);
      void h.controller.start("password", h.input);
      return h.fields.email;
    });
    h.services.prepare.mockImplementationOnce(() => {
      h.order.push("prepare");
      expect(h.input.clearPassword).toHaveBeenCalledTimes(1);
      return pending.promise;
    });
    h.controller.activate();
    const work = h.controller.start("resend", h.input);
    expect(h.order).toEqual(["view:ready", "read-email", "clear", "view:working", "prepare"]);
    h.fields.email = "changed@example.invalid";
    await h.controller.start("signup", h.input);
    pending.resolve(preparation);
    await work;
    expect(h.services.submit.mock.calls[0][2]).toEqual({ email: originalCredentials.email });
    expect(h.input.readEmail).toHaveBeenCalledTimes(1);
    expect(h.input.readCredentials).not.toHaveBeenCalled();
    expect(readPassword).not.toHaveBeenCalled();
    expect(h.services.submit).toHaveBeenCalledTimes(1);
    expect(h.lease.take).toHaveBeenCalledTimes(1);
  });

  it("rejects invalid resend emails and permits only a new explicit pre-POST attempt", async () => {
    for (const email of ["", " ", "e".repeat(321), undefined]) {
      const h = harness(readyAccess(), "resend");
      h.input.readEmail.mockReturnValueOnce(email as string);
      h.controller.activate();
      await h.controller.start("resend", h.input);
      expect(h.views).toEqual([{ state: "ready" }, { state: "invalid" }]);
      expect(h.input.clearPassword).toHaveBeenCalledTimes(1);
      expect(h.input.readCredentials).not.toHaveBeenCalled();
      expect(h.services.prepare).not.toHaveBeenCalled();
      expect(h.controller.canStart()).toBe(true);
      await h.controller.start("resend", h.input);
      expect(h.services.submit).toHaveBeenCalledTimes(1);
      expect(h.services.submit.mock.calls[0][2]).toEqual({ email: originalCredentials.email });
    }
  });

  it("clears the visible password after a failed email read and before a safe explicit restart", async () => {
    const h = harness(readyAccess(), "resend");
    h.input.readEmail.mockImplementationOnce(() => {
      throw new Error("private-email-read-detail");
    });
    h.controller.activate();
    await h.controller.start("resend", h.input);
    expect(h.views).toEqual([{ state: "ready" }, { state: "prepare_failed" }]);
    expect(h.input.clearPassword).toHaveBeenCalledTimes(1);
    expect(h.fields.password).toBe("");
    expect(h.input.readCredentials).not.toHaveBeenCalled();
    expect(h.services.prepare).not.toHaveBeenCalled();
    expect(h.controller.canStart()).toBe(true);
    await h.controller.start("resend", h.input);
    expect(h.services.submit).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(h.views)).not.toContain("private-email-read-detail");
  });

  it.each(["marker", "typed-error"] as const)(
    "keeps attempted resend terminal after %s failure and lifecycle restart",
    async (source) => {
      const h = harness(readyAccess(), "resend");
      h.services.submit.mockImplementationOnce(
        async (_command, _preparation, _credentials, _tokens, _origins, _signal, mark) => {
          if (source === "marker") {
            mark();
            throw new Error("private-resend-detail");
          }
          throw new AccountInitiationFailed(true);
        },
      );
      h.controller.activate();
      await h.controller.start("resend", h.input);
      expect(h.views.at(-1)).toEqual({ state: "unknown" });
      h.controller.deactivate();
      h.controller.activate();
      for (const command of ["password", "signup", "resend", "google"] as const)
        await h.controller.start(command, h.input);
      expect(h.controller.canStart()).toBe(false);
      expect(h.input.readEmail).toHaveBeenCalledTimes(1);
      expect(h.input.readCredentials).not.toHaveBeenCalled();
      expect(h.services.submit).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(h.views)).not.toContain("private-resend-detail");
    },
  );

  it("rejects invalid credential bounds without preparation and clears even invalid passwords", async () => {
    const cases: [AccountInitiation, AccountCredentials][] = [
      ["password", { ...originalCredentials, email: " " }],
      ["password", { ...originalCredentials, email: "e".repeat(321) }],
      ["password", { ...originalCredentials, password: "" }],
      ["password", { ...originalCredentials, password: "p".repeat(1025) }],
      ["signup", { ...originalCredentials, password: "p".repeat(11) }],
    ];
    for (const [command, credentials] of cases) {
      const h = harness();
      Object.assign(h.fields, credentials);
      h.controller.activate();
      await h.controller.start(command, h.input);
      expect(h.views).toEqual([{ state: "ready" }, { state: "invalid" }]);
      expect(h.fields.password).toBe("");
      expect(h.services.prepare).not.toHaveBeenCalled();
      expect(h.controller.canStart()).toBe(true);
    }
  });

  it("clears the password even if credential reading fails, with only a generic safe view", async () => {
    const h = harness();
    h.input.readCredentials.mockImplementationOnce(() => {
      throw new Error("private-credential-read-detail");
    });
    h.controller.activate();
    await h.controller.start("password", h.input);
    expect(h.input.clearPassword).toHaveBeenCalledTimes(1);
    expect(h.fields.password).toBe("");
    expect(h.services.prepare).not.toHaveBeenCalled();
    expect(h.views).toEqual([{ state: "ready" }, { state: "prepare_failed" }]);
    expect(JSON.stringify(h.views)).not.toContain("private-credential-read-detail");
    expect(h.controller.canStart()).toBe(true);
  });

  it.each(["prepare", "load", "acquire", "take"] as const)(
    "permits only a new explicit attempt after safe %s failure",
    async (stage) => {
      const h = harness();
      const failure = new AccountInitiationFailed(false);
      if (stage === "take")
        h.lease.take.mockImplementationOnce(() => {
          throw failure;
        });
      else h.services[stage].mockRejectedValueOnce(failure);
      h.controller.activate();
      await h.controller.start("password", h.input);
      expect(h.views.at(-1)).toEqual({ state: "prepare_failed" });
      expect(h.services.submit).not.toHaveBeenCalled();
      expect(h.controller.canStart()).toBe(true);
      const preparations = h.services.prepare.mock.calls.length;
      expect(preparations).toBe(1); // No automatic retry after failure.
      h.fields.password = originalCredentials.password;
      await h.controller.start("password", h.input);
      expect(h.services.prepare).toHaveBeenCalledTimes(preparations + 1);
      expect(h.input.clearPassword).toHaveBeenCalledTimes(2);
      expect(h.services.submit).toHaveBeenCalledTimes(1);
      expect(h.controller.canStart()).toBe(false);
    },
  );

  it("allows an explicit retry after transport validation reports no attempted POST", async () => {
    const h = harness();
    h.services.submit.mockRejectedValueOnce(new AccountInitiationFailed(false));
    h.controller.activate();
    await h.controller.start("password", h.input);
    expect(h.views.at(-1)).toEqual({ state: "prepare_failed" });
    expect(h.controller.canStart()).toBe(true);
    expect(h.services.submit).toHaveBeenCalledTimes(1);
    h.fields.password = originalCredentials.password;
    await h.controller.start("password", h.input);
    expect(h.services.submit).toHaveBeenCalledTimes(2);
    expect(h.controller.canStart()).toBe(false);
  });

  it.each(["marker", "typed-error"] as const)(
    "permanently locks an uncertain POST identified by %s",
    async (source) => {
      const h = harness();
      h.services.submit.mockImplementationOnce(
        async (_command, _preparation, _credentials, _tokens, _origins, _signal, mark) => {
          if (source === "marker") {
            mark();
            throw new Error("private-network-detail");
          }
          throw new AccountInitiationFailed(true);
        },
      );
      h.controller.activate();
      await h.controller.start("password", h.input);
      expect(h.views.at(-1)).toEqual({ state: "unknown" });
      h.controller.deactivate();
      h.controller.activate();
      for (const command of ["password", "signup", "resend", "google"] as const)
        await h.controller.start(command, h.input);
      expect(h.controller.canStart()).toBe(false);
      expect(h.services.submit).toHaveBeenCalledTimes(1);
      expect(h.input.readCredentials).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(h.views)).not.toContain("private-network-detail");
    },
  );

  it("locks any completed submission even when an injected transport omits the attempt marker", async () => {
    const h = harness();
    h.services.submit.mockResolvedValueOnce({ state: "denied" });
    h.controller.activate();
    await h.controller.start("password", h.input);
    h.controller.deactivate();
    h.controller.activate();
    await h.controller.start("password", h.input);
    expect(h.controller.canStart()).toBe(false);
    expect(h.services.submit).toHaveBeenCalledTimes(1);
  });

  it("maps only command-specific success and distinguishes acknowledged cleanup from unknown cleanup", async () => {
    const cases: [AccountInitiation, AccountReply, AccountInitiationView][] = [
      [
        "password",
        { state: "identity_verified", next: "/account" },
        { state: "identity_verified" },
      ],
      ["signup", { state: "confirmation_requested" }, { state: "confirmation_requested" }],
      ["resend", { state: "confirmation_requested" }, { state: "resend_requested" }],
      ["resend", { state: "cleanup", provider: "provider_acknowledged" }, { state: "cleanup" }],
      ["resend", { state: "cleanup", provider: "unknown" }, { state: "unknown" }],
      ["resend", { state: "identity_verified", next: "/account" }, { state: "unknown" }],
      [
        "google",
        { state: "provider_redirect", url: "https://project.supabase.co/auth/v1/authorize" },
        { state: "provider_redirect", url: "https://project.supabase.co/auth/v1/authorize" },
      ],
      ["password", { state: "cleanup", provider: "provider_acknowledged" }, { state: "cleanup" }],
      ["password", { state: "cleanup", provider: "unknown" }, { state: "unknown" }],
      ["password", { state: "denied" }, { state: "denied" }],
      ["password", { state: "confirmation_requested" }, { state: "unknown" }],
      ["signup", { state: "identity_verified", next: "/account" }, { state: "unknown" }],
      [
        "password",
        { state: "provider_redirect", url: "https://project.supabase.co/auth/v1/authorize" },
        { state: "unknown" },
      ],
    ];
    for (const [command, reply, expected] of cases) {
      const h = harness(readyAccess(), command);
      // Reply destination validation belongs to the separately tested transport contract.
      h.services.submit.mockResolvedValueOnce(reply);
      h.controller.activate();
      await h.controller.start(command, h.input);
      expect(h.views.at(-1)).toEqual(expected);
      expect(h.controller.canStart()).toBe(false);
      await h.controller.start(command, h.input);
      expect(h.services.submit).toHaveBeenCalledTimes(1);
    }
    expect(accountInitiationMessages.resend_requested).toContain("Delivery is not confirmed.");
    expect(accountInitiationMessages.resend_requested).toContain("Do not repeat this request.");
    expect(accountInitiationMessages.provider_redirect).toContain("explicit link");
    expect(accountInitiationMessages.identity_verified).toContain("separate requirements");
    expect(accountInitiationMessages.unknown).toContain("Cancellation cannot undo a POST");
  });

  it.each(["prepare", "load", "acquire"] as const)(
    "aborts at %s, ignores late completion and disposes any late lease",
    async (stage) => {
      const h = harness();
      const entered = deferred<void>();
      const pending = deferred<Awaited<ReturnType<Services[typeof stage]>>>();
      if (stage === "prepare")
        h.services.prepare.mockImplementationOnce(() => {
          entered.resolve();
          return pending.promise as ReturnType<Services["prepare"]>;
        });
      if (stage === "load")
        h.services.load.mockImplementationOnce(() => {
          entered.resolve();
          return pending.promise as ReturnType<Services["load"]>;
        });
      if (stage === "acquire")
        h.services.acquire.mockImplementationOnce(() => {
          entered.resolve();
          return pending.promise as ReturnType<Services["acquire"]>;
        });
      h.controller.activate();
      const work = h.controller.start("password", h.input);
      await entered.promise;
      const signal = h.services.prepare.mock.calls[0][0];
      h.controller.deactivate();
      expect(signal.aborted).toBe(true);
      pending.resolve(stage === "prepare" ? preparation : stage === "load" ? h.api : h.lease);
      await work;
      expect(h.views).toEqual([{ state: "ready" }, { state: "working" }]);
      expect(h.services.submit).not.toHaveBeenCalled();
      expect(h.lease.take).not.toHaveBeenCalled();
      if (stage === "prepare") expect(h.services.load).not.toHaveBeenCalled();
      if (stage !== "acquire") expect(h.services.acquire).not.toHaveBeenCalled();
      else expect(h.lease.dispose).toHaveBeenCalledTimes(1);
      h.controller.activate();
      expect(h.views.at(-1)).toEqual({ state: "interrupted" });
      expect(h.controller.canStart()).toBe(false);
    },
  );

  it("suppresses a late rejection and never restarts interrupted preparation", async () => {
    const h = harness();
    const old = deferred<typeof preparation>();
    h.services.prepare.mockReturnValueOnce(old.promise);
    h.controller.activate();
    const oldWork = h.controller.start("password", h.input);
    h.controller.deactivate();
    h.controller.activate();
    h.fields.password = originalCredentials.password;
    const currentWork = h.controller.start("password", h.input);
    old.reject(new Error("private-stale-detail"));
    await oldWork;
    expect(h.controller.canStart()).toBe(false);
    expect(h.views).toEqual([{ state: "ready" }, { state: "working" }, { state: "interrupted" }]);
    await currentWork;
    expect(h.services.prepare).toHaveBeenCalledTimes(1);
    expect(h.services.submit).not.toHaveBeenCalled();
    expect(h.views.at(-1)).toEqual({ state: "interrupted" });
  });

  it("cancels after the POST marker without claiming rollback or reopening on lifecycle restart", async () => {
    const h = harness();
    const entered = deferred<void>();
    const pending = deferred<AccountReply>();
    h.services.submit.mockImplementationOnce(
      (_command, _preparation, _credentials, _tokens, _origins, _signal, mark) => {
        mark();
        entered.resolve();
        return pending.promise;
      },
    );
    h.controller.activate();
    const work = h.controller.start("password", h.input);
    await entered.promise;
    const signal = h.services.submit.mock.calls[0][5];
    h.controller.deactivate();
    h.controller.activate();
    expect(signal.aborted).toBe(true);
    expect(h.controller.canStart()).toBe(false);
    await h.controller.start("google", h.input);
    pending.resolve({ state: "identity_verified", next: "/account" });
    await work;
    expect(h.views).toEqual([{ state: "ready" }, { state: "working" }, { state: "unknown" }]);
    expect(h.services.submit).toHaveBeenCalledTimes(1);
    expect(h.lease.dispose).toHaveBeenCalled();
    expect(h.controller.canStart()).toBe(false);
  });

  it("does not let uncertain lease cleanup reopen an attempted POST", async () => {
    const h = harness();
    h.lease.dispose.mockImplementation(() => {
      throw new Error("private-widget-cleanup-detail");
    });
    h.controller.activate();
    await h.controller.start("password", h.input);
    h.controller.deactivate();
    h.controller.activate();
    expect(h.controller.canStart()).toBe(false);
    expect(h.views.at(-1)).toEqual({ state: "denied" });
    expect(JSON.stringify(h.views)).not.toContain("private-widget-cleanup-detail");
  });
});
