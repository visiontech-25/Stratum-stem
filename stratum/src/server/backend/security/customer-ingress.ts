import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import type { CustomerConfiguration } from "./customer-configuration.js";
import { boundedBytes, CustomerDenied } from "./http.js";
import { customerCommand, type CustomerCommand } from "../contracts/customer.js";

export function customerIngress(
  request: Request,
  configuration: CustomerConfiguration,
): { token: string; network: string } {
  const url = new URL(request.url),
    key = request.headers.get("x-stratum-ingress") ?? "";
  const expected = Buffer.from(configuration.ingressKey),
    received = Buffer.from(key);
  if (
    url.origin !== configuration.origin ||
    url.pathname !== "/v1/customer" ||
    url.search ||
    url.hash ||
    request.headers.get("host") !== new URL(configuration.origin).host ||
    request.method !== "POST" ||
    request.headers.get("origin") !== configuration.appOrigin ||
    expected.length !== received.length ||
    !timingSafeEqual(expected, received) ||
    request.headers.has("cookie") ||
    request.headers.has("content-encoding") ||
    request.headers.get("content-type") !== "application/json"
  )
    throw new CustomerDenied(403);
  // Accepted only from the authenticated BFF through reviewed ingress that strips caller copies.
  const network = request.headers.get("x-stratum-network") ?? "";
  const authorization = request.headers.get("authorization") ?? "";
  if (
    !isIP(network) ||
    network.length > 45 ||
    !/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(authorization) ||
    authorization.length > 16384
  )
    throw new CustomerDenied(403);
  const length = request.headers.get("content-length");
  if (length !== null && (!/^\d{1,6}$/.test(length) || Number(length) > 16384))
    throw new CustomerDenied(413);
  return { network, token: authorization.slice(7) };
}
export async function readCustomerCommand(request: Request): Promise<CustomerCommand> {
  const bytes = await boundedBytes(request, 16384, 3000);
  try {
    return customerCommand.parse(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
    );
  } catch {
    throw new CustomerDenied(400);
  }
}
