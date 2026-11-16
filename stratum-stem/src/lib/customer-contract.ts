import { z } from "zod";
import { customerRightsDeliveryReply } from "../../contracts/customer-v1/rights-page";
import {
  customerCommand,
  customerHistoryReply,
  customerThreadReply,
  customerReply,
  customerWireReply,
  type CustomerCommand,
  type CustomerWireReply,
} from "../../contracts/customer-v1/customer";

export { customerCommand };
export type { CustomerCommand, CustomerWireReply };
export const CUSTOMER_ENDPOINTS = {
  read: "/api/account/customer/read",
  onboard: "/api/account/customer/onboard",
  profile: "/api/account/customer/profile",
  accept_terms: "/api/account/customer/accept-terms",
  consent: "/api/account/customer/consent",
  support: "/api/account/customer/support",
  rights: "/api/account/customer/rights",
  revoke_all: "/api/account/customer/revoke-all",
} as const;

// Publication expiry belongs only to the BFF, never the backend wire contract.
const account = customerReply.options[0].extend({
  expiresAt: z.number().int().positive().max(8.64e15),
});
export type CustomerAccount = z.infer<typeof account>;
const history = customerHistoryReply.safeExtend({
  expiresAt: z.number().int().positive().max(8.64e15),
});
/** Own bounded history presentation with BFF-only expiry, never customer/account authority. */
export type CustomerHistory = z.infer<typeof history>;
/** Validates a still-fresh own history page before private browser presentation. */
export function validateCustomerHistoryPublication(body: unknown): CustomerHistory {
  const page = history.parse(body);
  if (!Number.isSafeInteger(page.expiresAt) || page.expiresAt <= Date.now())
    throw new Error("Customer history unavailable.");
  return page;
}

const delivery = customerRightsDeliveryReply.safeExtend({
  expiresAt: z.number().int().positive().max(8.64e15),
});
/** One reviewed owned page with BFF-only expiry; never complete inventory or request fulfillment. */
export type CustomerRightsDelivery = z.infer<typeof delivery>;
/** Validates a fresh retained-page presentation; malformed or expired replies throw without displaying data. */
export function validateCustomerRightsDeliveryPublication(body: unknown): CustomerRightsDelivery {
  const page = delivery.parse(body);
  if (!Number.isSafeInteger(page.expiresAt) || page.expiresAt <= Date.now())
    throw new Error("Account release unavailable.");
  return page;
}

const thread = customerThreadReply.safeExtend({
  expiresAt: z.number().int().positive().max(8.64e15),
});
/** Owned support presentation only; staff identity/contact and rights fulfillment are excluded. */
export type CustomerThread = z.infer<typeof thread>;
/** Accepts only a still-fresh strict owned thread before browser publication. */
export function validateCustomerThreadPublication(body: unknown): CustomerThread {
  const page = thread.parse(body);
  if (!Number.isSafeInteger(page.expiresAt) || page.expiresAt <= Date.now())
    throw new Error("Customer thread unavailable.");
  return page;
}

/** A browser snapshot is display-only and must still be fresh at publication. */
export function validateCustomerAccountPublication(body: unknown): CustomerAccount {
  const snapshot = account.parse(body);
  if (!Number.isSafeInteger(snapshot.expiresAt) || snapshot.expiresAt <= Date.now())
    throw new Error("Customer response unavailable.");
  return snapshot;
}

// BFF-only cleanup receipt. Cookie issuance is claimed only after response construction.
const revocation = z
  .strictObject({
    state: z.literal("revocation"),
    operation: z.literal("revoke_all"),
    sql: z.literal("committed"),
    sharedFence: z.enum(["acknowledged", "unknown"]),
    provider: z.enum(["acknowledged", "unknown", "not_attempted"]),
    cookies: z.literal("expiry_issued"),
  })
  .refine((reply) => reply.sharedFence === "acknowledged" || reply.provider === "not_attempted");
export const customerPublicReply = z.union([
  account,
  history,
  thread,
  delivery,
  customerReply.options[1],
  customerWireReply.options[1],
  customerWireReply.options[2],
  revocation,
]);
export type CustomerPublicReply = z.infer<typeof customerPublicReply>;

export function validateCustomerReply(
  status: number,
  body: unknown,
  command: CustomerCommand,
  publicTransport: true,
): CustomerPublicReply;
export function validateCustomerReply(
  status: number,
  body: unknown,
  command: CustomerCommand,
  publicTransport?: false,
): CustomerWireReply;
export function validateCustomerReply(
  status: number,
  body: unknown,
  command: CustomerCommand,
  publicTransport = false,
): CustomerPublicReply | CustomerWireReply {
  const reply = (publicTransport ? customerPublicReply : customerWireReply).parse(body);
  if (reply.state === "denied") {
    const allowed = {
      conflict: [409],
      session: [401],
      budget: [429],
      validation: publicTransport ? [400, 405, 413] : [400, 413],
      unavailable: [503],
    };
    if (!allowed[reply.reason].includes(status)) throw new Error("Customer response unavailable.");
  } else if (reply.state === "unknown") {
    if (status !== 503 || reply.operation !== command.kind)
      throw new Error("Customer response unavailable.");
  } else if (reply.state === "account") {
    if (
      status !== 200 ||
      command.kind !== "read" ||
      command.history ||
      command.thread ||
      command.rightsDelivery
    )
      throw new Error("Customer response unavailable.");
    if (new Set(reply.consents.map((consent) => consent.purpose)).size !== reply.consents.length)
      throw new Error("Customer response unavailable.");
  } else if (reply.state === "history") {
    if (
      status !== 200 ||
      command.kind !== "read" ||
      !command.history ||
      reply.scope !== command.history.scope ||
      reply.entries.some(
        (entry) => entry.id.toLowerCase() === command.history!.after?.toLowerCase(),
      )
    )
      throw new Error("Customer history unavailable.");
  } else if (reply.state === "thread") {
    if (
      status !== 200 ||
      command.kind !== "read" ||
      !command.thread ||
      reply.id.toLowerCase() !== command.thread.id.toLowerCase() ||
      reply.entries.some((entry) => entry.id.toLowerCase() === command.thread!.after?.toLowerCase())
    )
      throw new Error("Customer thread unavailable.");
  } else if (reply.state === "rights_delivery") {
    if (
      status !== 200 ||
      command.kind !== "read" ||
      !command.rightsDelivery ||
      reply.id.toLowerCase() !== command.rightsDelivery.id.toLowerCase() ||
      (command.rightsDelivery.after !== null &&
        reply.release?.id.toLowerCase() === command.rightsDelivery.after.toLowerCase())
    )
      throw new Error("Account release unavailable.");
  } else if (status !== 200 || reply.operation !== command.kind)
    throw new Error("Customer response unavailable.");
  return reply;
}
