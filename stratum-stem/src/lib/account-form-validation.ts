import { z } from "zod";
import { AccountRequestDenied } from "./account-request-security";

const email = z.string().trim().min(3).max(320).email();
const captcha = z
  .string()
  .min(1)
  .max(2048)
  .regex(/^[A-Za-z0-9_.-]+$/);
const password = z.string().min(1).max(1024);
const passwordInput = z.object({ email, password, auth_captcha: captcha });
const signupInput = z.object({
  email,
  password: password.min(12),
  captcha,
  auth_captcha: captcha,
  full_name: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[^\u0000-\u001f\u007f]+$/)
    .optional(),
});
const resendInput = z.object({ email, captcha, auth_captcha: captcha });

export function accountPasswordFields(form: Record<string, string>) {
  const parsed = passwordInput.safeParse(form);
  if (!parsed.success) throw new AccountRequestDenied(400);
  // Existing-account passwords are not trimmed or subjected to new-password rules.
  return parsed.data;
}

/** Validates signup identity input and two independent CAPTCHA tokens.
 * @param form Bounded form fields; optional full_name is a display hint, never identity/role/eligibility evidence.
 * @returns Normalized email/name with the unchanged password and distinct tokens.
 * @throws AccountRequestDenied for malformed fields or token reuse.
 */
export function accountSignupFields(form: Record<string, string>) {
  const parsed = signupInput.safeParse(form);
  if (!parsed.success || parsed.data.captcha === parsed.data.auth_captcha)
    throw new AccountRequestDenied(400);
  // Two independent single-use tokens: application Siteverify and hosted Auth CAPTCHA.
  return parsed.data;
}

export function accountResendFields(form: Record<string, string>) {
  const parsed = resendInput.safeParse(form);
  if (!parsed.success || parsed.data.captcha === parsed.data.auth_captcha)
    throw new AccountRequestDenied(400);
  // Email only; the HTTP allowlist rejects passwords and metadata before this projection.
  return parsed.data;
}
