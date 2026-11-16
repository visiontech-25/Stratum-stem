import { RequestDenied } from "./request-security";
import { UUID } from "./staff-identity-validation";
import type { StaffSessionCommand } from "./staff-session-contract";

function exactFields(
  form: Record<string, string>,
  required: readonly string[],
  optional: readonly string[] = [],
) {
  if (
    required.some((key) => !Object.hasOwn(form, key)) ||
    Object.keys(form).some((key) => !required.includes(key) && !optional.includes(key))
  )
    throw new RequestDenied(400);
}

export function staffPasswordFields(form: Record<string, string>) {
  exactFields(form, ["csrf", "email", "password"]);
  const email = form.email.trim();
  // Do not normalize the password or apply signup complexity rules to sign-in.
  if (
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    email.length > 320 ||
    form.password.length < 1 ||
    form.password.length > 1024 ||
    form.password.includes("\0")
  )
    throw new RequestDenied(400);
  return { email, password: form.password };
}

export function staffTotpFields(form: Record<string, string>): { code: string; factorId: string } {
  exactFields(form, ["csrf", "code", "factor_id"]);
  if (!/^\d{6}$/.test(form.code) || !UUID.test(form.factor_id)) throw new RequestDenied(400);
  return { code: form.code, factorId: form.factor_id };
}

export function staffSessionFields(form: Record<string, string>): {
  command: StaffSessionCommand;
  code?: string;
  factorId?: string;
} {
  if (form.kind === "list" || form.kind === "logout") {
    exactFields(form, ["csrf", "kind"]);
    return { command: { kind: form.kind } };
  }
  if (form.kind === "revoke" || form.kind === "revoke_all") {
    exactFields(
      form,
      form.kind === "revoke"
        ? ["csrf", "kind", "session_id", "code", "factor_id"]
        : ["csrf", "kind", "code", "factor_id"],
    );
    if (
      !/^\d{6}$/.test(form.code) ||
      !UUID.test(form.factor_id) ||
      (form.kind === "revoke" && !UUID.test(form.session_id))
    )
      throw new RequestDenied(400);
    return {
      command:
        form.kind === "revoke"
          ? { kind: "revoke", sessionId: form.session_id }
          : { kind: "revoke_all" },
      code: form.code,
      factorId: form.factor_id,
    };
  }
  throw new RequestDenied(400);
}
