import { z } from "zod";
import { paymentReference } from "./payment-contract";
/** Fixed owned selection: initialize once, recover only a retained link, or independently verify; no financial facts. */
const selection = {
  reference: paymentReference,
  requestId: z
    .string()
    .uuid()
    .regex(/^[a-f0-9-]{36}$/),
  version: z.literal(1),
};
export const checkoutCommand = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("paystack_initialize"), ...selection }),
  z.strictObject({ kind: z.literal("paystack_recover"), ...selection }),
  z.strictObject({ kind: z.literal("paystack_verify"), ...selection }),
]);
/** Only the documented fixed provider checkout host; no arbitrary redirect or private provider identifier. */
const checkoutUrl = z
  .string()
  .max(512)
  .url()
  .refine((value) => {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.hostname === "checkout.paystack.com" &&
      !url.port &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      /^\/[A-Za-z0-9_-]{1,200}$/.test(url.pathname)
    );
  });
/** A checkout URL is not success; retained unknown attempts cannot be initialized again. */
export const checkoutReply = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("checkout"),
    reference: paymentReference,
    requestId: z.string().uuid(),
    checkoutUrl,
    providerState: z.literal("checkout_ready"),
  }),
  z
    .strictObject({
      state: z.literal("retained"),
      reference: paymentReference,
      requestId: z.string().uuid(),
      checkoutUrl: checkoutUrl.nullable(),
      providerState: z.enum(["attempted_unknown", "checkout_ready", "verified_transfer"]),
    })
    .refine((value) =>
      value.providerState === "attempted_unknown"
        ? value.checkoutUrl === null
        : value.providerState !== "checkout_ready" || value.checkoutUrl !== null,
    ),
  z.strictObject({
    state: z.literal("denied"),
    reason: z.enum(["session", "conflict", "budget", "validation", "unavailable"]),
  }),
  z.strictObject({
    state: z.literal("unknown"),
    operation: z.enum(["paystack_initialize", "paystack_recover", "paystack_verify"]),
  }),
]);
/** Exact owned checkout selector; amounts, recipient, provider reference and callback are native/server-only. */
export type CheckoutCommand = z.infer<typeof checkoutCommand>;
/** Owned no-store initialization outcome, never financial fulfillment. */
export type CheckoutReply = z.infer<typeof checkoutReply>;
/** Validates purpose/status/request/reference before displaying an explicit provider link.
 * @throws Error for mismatched or impossible receipts; ambiguity never permits blind initialization retry.
 */
export function validateCheckoutReply(
  status: number,
  body: unknown,
  command: CheckoutCommand,
): CheckoutReply {
  const reply = checkoutReply.parse(body);
  if (reply.state === "denied") {
    const expected = {
      session: 401,
      conflict: 409,
      budget: 429,
      validation: 400,
      unavailable: 503,
    };
    if (
      status !== expected[reply.reason] &&
      !(reply.reason === "validation" && [403, 413, 415].includes(status))
    )
      throw new Error("Checkout denial mismatch.");
  } else if (reply.state === "unknown") {
    if (status !== 503 || reply.operation !== command.kind)
      throw new Error("Checkout uncertainty mismatch.");
  } else if (
    status !== 200 ||
    reply.reference !== command.reference ||
    reply.requestId !== command.requestId ||
    (reply.state === "checkout" && command.kind !== "paystack_initialize") ||
    (command.kind === "paystack_verify" &&
      (reply.providerState !== "verified_transfer" || reply.checkoutUrl !== null))
  )
    throw new Error("Checkout receipt mismatch.");
  return reply;
}
