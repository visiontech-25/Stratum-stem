import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";

import { NextResponse, type NextRequest } from "next/server";
import {
  readAccountRuntimeConfiguration,
  type AccountRuntimeConfiguration,
} from "./account-runtime-configuration";
import {
  accountCookieName,
  accountNoStore,
  createAccountAuthRequest,
  type AccountAuthRequest,
} from "./account-auth-request";
import {
  AccountRequestDenied,
  boundedAccountForm,
  newAccountCsrf,
  requireAccountCsrf,
  requireAccountHost,
  requireAccountPost,
  validAccountCsrf,
} from "./account-request-security";
import { accountNetworkAddress } from "./account-network";
import { accountCaptchaBinding } from "./account-captcha";

export function accountConfiguration(): AccountRuntimeConfiguration {
  const configuration = readAccountRuntimeConfiguration(runtimeEnvironment());
  if (configuration.state !== "enabled") throw new AccountRequestDenied(503);
  return configuration;
}

export function accountJson(body: unknown, status = 200): NextResponse {
  return accountNoStore(NextResponse.json(body, { status }));
}

export function accountDenial(error: unknown): NextResponse {
  const status = error instanceof AccountRequestDenied ? error.status : 503;
  return accountJson(
    {
      error:
        status === 503
          ? "Account access is unavailable."
          : "This account request could not be accepted.",
    },
    status,
  );
}

/** Explicit route rejection: HEAD must not invoke GET staging or prepare a cookie. */
export async function accountMethodNotAllowed(
  request: NextRequest,
  allow: string,
): Promise<NextResponse> {
  let response: NextResponse;
  try {
    const configuration = accountConfiguration();
    requireAccountHost(request, configuration.appOrigin);
    response = accountDenial(new AccountRequestDenied(405));
    response.headers.set("Allow", allow);
  } catch (error) {
    response = accountDenial(error);
  }
  if (request.method === "HEAD")
    return accountNoStore(
      new NextResponse(null, { status: response.status, headers: response.headers }),
    );
  return response;
}

export function setAccountCookie(
  response: NextResponse,
  configuration: AccountRuntimeConfiguration,
  suffix: string,
  value: string,
  maxAge = 600,
): void {
  response.cookies.set(accountCookieName(configuration, suffix), value, {
    path: "/",
    httpOnly: true,
    secure: configuration.secureCookies,
    sameSite: "lax",
    maxAge,
  });
}

/** No provider call. A hostile/disabled request cannot prepare account state. */
export async function accountCsrf(request: NextRequest): Promise<NextResponse> {
  try {
    const configuration = accountConfiguration();
    requireAccountHost(request, configuration.appOrigin);
    const site = request.headers.get("sec-fetch-site");
    if (request.method !== "GET" || (site !== null && site !== "same-origin" && site !== "none"))
      throw new AccountRequestDenied();
    const existing = request.cookies.get(accountCookieName(configuration, "csrf"))?.value;
    const csrf =
      existing && validAccountCsrf(existing, configuration.csrfSecret)
        ? existing
        : newAccountCsrf(configuration.csrfSecret);
    const response = accountJson({
      csrf,
      captchaSiteKey: configuration.turnstileSiteKey,
      captchaBinding: accountCaptchaBinding(configuration, csrf),
    });
    setAccountCookie(response, configuration, "csrf", csrf);
    return response;
  } catch (error) {
    return accountDenial(error);
  }
}

export async function accountPostContext(
  request: NextRequest,
  fields: readonly string[],
): Promise<{
  configuration: AccountRuntimeConfiguration;
  form: Record<string, string>;
  network: string;
  auth: AccountAuthRequest;
}> {
  const configuration = accountConfiguration();
  requireAccountPost(request, configuration.appOrigin);
  const form = await boundedAccountForm(request, ["csrf", ...fields]);
  requireAccountCsrf(
    request.cookies.get(accountCookieName(configuration, "csrf"))?.value,
    form.csrf ?? "",
    configuration.csrfSecret,
  );
  const network = accountNetworkAddress(request, configuration.networkHeader);
  return { configuration, form, network, auth: createAccountAuthRequest(request, configuration) };
}
