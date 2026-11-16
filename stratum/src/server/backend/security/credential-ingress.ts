import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { credentialCommand, type CredentialCommand } from "../contracts/credentials.js";
import type { CredentialConfiguration } from "./credential-configuration.js";
import { credentialBytes, CredentialDenied } from "./credential-http.js";

/** Fixed authenticated BFF ingress. Reviewed proxy strips caller copies and prevents bypass.
 * Receipt requests omit bearer/cookies and authorize only through a signed claim permit.
 */
export function credentialIngress(
  request: Request,
  configuration: CredentialConfiguration,
): { network: string; phase: "claim" | "receipt"; token?: string } {
  const url = new URL(request.url),
    expected = Buffer.from(configuration.ingressKey);
  const received = Buffer.from(request.headers.get("x-stratum-ingress") ?? "");
  if (
    url.origin !== configuration.origin ||
    !["/v1/credentials/claim", "/v1/credentials/receipt"].includes(url.pathname) ||
    url.search ||
    url.hash ||
    request.method !== "POST" ||
    request.headers.get("host") !== new URL(configuration.origin).host ||
    request.headers.get("origin") !== configuration.appOrigin ||
    expected.length !== received.length ||
    !timingSafeEqual(expected, received) ||
    request.headers.has("cookie") ||
    request.headers.has("content-encoding") ||
    request.headers.get("content-type") !== "application/json"
  )
    throw new CredentialDenied(403);
  const network = request.headers.get("x-stratum-network") ?? "";
  if (!isIP(network) || network.length > 45) throw new CredentialDenied(403);
  const length = request.headers.get("content-length");
  if (length !== null && (!/^\d{1,5}$/.test(length) || Number(length) > 4096))
    throw new CredentialDenied(413);
  const phase = url.pathname.endsWith("/claim") ? "claim" : "receipt";
  if (phase === "receipt") {
    if (request.headers.has("authorization")) throw new CredentialDenied(403);
    return { network, phase };
  }
  const authorization = request.headers.get("authorization") ?? "";
  if (
    !/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(authorization) ||
    authorization.length > 16384
  )
    throw new CredentialDenied(403);
  return { network, phase, token: authorization.slice(7) };
}
/** Parses at most 4096 secret-free bytes within 3 seconds; extra keys are rejected. */
export async function readCredentialCommand(request: Request): Promise<CredentialCommand> {
  const bytes = await credentialBytes(request.body, 4096, 3000, request.signal);
  try {
    return credentialCommand.parse(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
    );
  } catch {
    throw new CredentialDenied(400);
  }
}
