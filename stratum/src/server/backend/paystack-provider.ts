import "server-only";
import { z } from "zod";
import { boundedResponseBytes } from "./security/http";

/** Internal provider reference, separate from the nonauthorizing owned pay_ selector. */
export const paystackReference = z.string().regex(/^ps-[a-f0-9]{48}$/);
const instant = z.string().datetime({ offset: true }).max(64);
/** Native-bound initialization facts. No customer-selected price, email, callback or provider plan. */
export const paystackExpectation = z.strictObject({
  reference: paystackReference,
  amountMinor: z.number().int().min(1).max(100000000),
  email: z.string().email().max(254),
  domain: z.enum(["live", "test"]),
  channels: z
    .array(z.enum(["card", "mobile_money"]))
    .min(1)
    .max(2)
    .refine((value) => new Set(value).size === value.length),
  createdAt: instant,
  dueAt: instant,
});
/** Minimal independent provider success evidence. Card authorization, phone, log and metadata are discarded. */
export const paystackSuccess = z.strictObject({
  reference: paystackReference,
  transactionId: z
    .string()
    .regex(/^[1-9][0-9]{0,19}$/)
    .refine((value) => BigInt(value) <= 18446744073709551615n),
  amountMinor: z.number().int().min(1).max(100000000),
  currency: z.literal("KES"),
  email: z.string().email().max(254),
  domain: z.enum(["live", "test"]),
  channel: z.enum(["card", "mobile_money"]),
  paidAt: instant,
});
/** Exact native-bound initialization input; possession of these facts is not customer authorization. */
export type PaystackExpectation = z.infer<typeof paystackExpectation>;
/** Minimal independently verified provider success, never subscription or booking authority. */
export type PaystackSuccess = z.infer<typeof paystackSuccess>;
/** Only the documented fixed checkout origin with one opaque path is accepted. */
export const paystackCheckoutUrl = z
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
async function providerJson(response: Response, signal: AbortSignal): Promise<unknown> {
  if (
    response.status !== 200 ||
    response.redirected ||
    !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(
      response.headers.get("content-type") ?? "",
    )
  )
    throw new Error("Provider response unavailable.");
  const bytes = await boundedResponseBytes(response, 262144, 3000, signal);
  // JSON numbers outside the safe integer range cannot establish exact unsigned-64-bit evidence.
  // Reject such numeric IDs rather than silently round them; a documented decimal-string ID is supported.
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}
/** One provider initialization after a durable native attempt COMMIT. This function never retries.
 * @param secret Isolated account API secret matching the independently reviewed domain.
 * @param expected Native obligation/recipient/reference facts.
 * @param callback Fixed configured owned-return URL, never a browser query value.
 * @param signal Same invocation lifetime; timeout/abort is not absence of a provider transaction.
 * @returns Verified fixed checkout URL and matching reference; these are NOT payment evidence.
 * @throws Error for any missing, ambiguous or mismatched response. The durable attempt stays unknown.
 */
export async function initializePaystack(
  secret: string,
  expected: PaystackExpectation,
  callback: string,
  signal: AbortSignal,
) {
  const facts = paystackExpectation.parse(expected);
  if (!new RegExp(`^sk_${facts.domain}_[A-Za-z0-9]{20,200}$`).test(secret))
    throw new Error("Provider configuration unavailable.");
  const returnUrl = new URL(callback);
  if (
    returnUrl.protocol !== "https:" ||
    returnUrl.username ||
    returnUrl.password ||
    returnUrl.search ||
    returnUrl.hash
  )
    throw new Error("Fixed callback required.");
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
  const response = await fetch("https://api.paystack.co/transaction/initialize", {
    method: "POST",
    cache: "no-store",
    redirect: "error",
    signal: deadline,
    headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      email: facts.email,
      amount: String(facts.amountMinor),
      currency: "KES",
      reference: facts.reference,
      callback_url: callback,
      channels: facts.channels,
    }),
  });
  const result = z
    .object({
      status: z.literal(true),
      data: z.object({
        authorization_url: paystackCheckoutUrl,
        access_code: z.string().min(1).max(200),
        reference: paystackReference,
      }),
    })
    .parse(await providerJson(response, deadline));
  if (result.data.reference !== facts.reference || deadline.aborted)
    throw new Error("Provider reference mismatch.");
  return { reference: result.data.reference, checkoutUrl: result.data.authorization_url };
}
/** Independently verifies one retained native reference using the fixed provider GET, outside SQL.
 * @param secret Isolated API credential for expected domain.
 * @param expected Native immutable reference/amount/customer/domain/method/time facts.
 * @param signal Invocation lifetime. Verification is read-only; no initialize or charge retry occurs.
 * @returns Exact minimal success evidence; late transfers are evidence, NOT automatic period activation.
 * @throws Error on nonsuccess/mismatch/unsafe numeric ID/unknown channel/future payment or unavailable provider.
 */
export async function verifyPaystack(
  secret: string,
  expected: PaystackExpectation,
  signal: AbortSignal,
): Promise<PaystackSuccess> {
  const facts = paystackExpectation.parse(expected);
  if (!new RegExp(`^sk_${facts.domain}_[A-Za-z0-9]{20,200}$`).test(secret))
    throw new Error("Provider configuration unavailable.");
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
  const response = await fetch(`https://api.paystack.co/transaction/verify/${facts.reference}`, {
    method: "GET",
    cache: "no-store",
    redirect: "error",
    signal: deadline,
    headers: { Authorization: `Bearer ${secret}` },
  });
  const envelope = z
    .object({
      status: z.literal(true),
      data: z.object({
        status: z.literal("success"),
        id: z.union([
          z.string().regex(/^[1-9][0-9]{0,19}$/),
          z.number().int().positive().refine(Number.isSafeInteger),
        ]),
        reference: paystackReference,
        amount: z.number().int().positive(),
        currency: z.literal("KES"),
        domain: z.enum(["live", "test"]),
        channel: z.enum(["card", "mobile_money"]),
        paid_at: instant,
        customer: z.object({ email: z.string().email().max(254) }),
      }),
    })
    .parse(await providerJson(response, deadline));
  const data = envelope.data;
  const evidence = paystackSuccess.parse({
    reference: data.reference,
    transactionId: String(data.id),
    amountMinor: data.amount,
    currency: data.currency,
    email: data.customer.email,
    domain: data.domain,
    channel: data.channel,
    paidAt: data.paid_at,
  });
  if (
    deadline.aborted ||
    evidence.reference !== facts.reference ||
    evidence.amountMinor !== facts.amountMinor ||
    evidence.email !== facts.email ||
    evidence.domain !== facts.domain ||
    !facts.channels.includes(evidence.channel) ||
    Date.parse(evidence.paidAt) < Date.parse(facts.createdAt) ||
    Date.parse(evidence.paidAt) > Date.now()
  )
    throw new Error("Independent provider facts mismatch.");
  return evidence;
}
