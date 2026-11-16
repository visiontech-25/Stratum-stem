import type { CredentialConfiguration } from "../security/credential-configuration.js";
import { credentialIngress, readCredentialCommand } from "../security/credential-ingress.js";
import {
  verifyCredentialIdentity,
  requireCredentialIdentity,
} from "../security/credential-identity.js";
import { issueCredentialReceipt, verifyCredentialReceipt } from "../security/credential-receipt.js";
import { credentialBudget, requireUnfencedCredential } from "../security/credential-budget.js";
import {
  credentialDenial,
  credentialJson,
  CredentialDenied,
  CredentialSqlUnknown,
} from "../security/credential-http.js";
import { runCredentialOperation } from "../database/credential-operations.js";

/** Credential-only fixed handler. Claim requires exact live bearer; receipt requires signed evidence permit.
 * No provider mutations occur in this process. Permit issuance follows acknowledged SQL COMMIT only.
 */
export async function handleCredential(
  request: Request,
  configuration: CredentialConfiguration,
): Promise<Response> {
  try {
    const ingress = credentialIngress(request, configuration);
    await credentialBudget(configuration, request, {
      network: ingress.network,
      phase: ingress.phase,
    });
    const command = await readCredentialCommand(request);
    if (
      (command.kind === "recovery_password" ||
        (command.kind === "receipt" && command.operation === "recovery_password")) &&
      !configuration.recoveryReviewed
    )
      throw new CredentialDenied();
    if (ingress.phase === "receipt") {
      if (command.kind !== "receipt") throw new CredentialDenied(400);
      const binding = verifyCredentialReceipt(
        request,
        configuration,
        command.receiptPermit,
        command,
      );
      await credentialBudget(configuration, request, { subject: binding.userId, phase: "receipt" });
      return credentialJson(await runCredentialOperation(configuration, request, binding, command));
    }
    if (command.kind === "receipt" || !ingress.token) throw new CredentialDenied(400);
    const identity = await verifyCredentialIdentity(
      request,
      ingress.token,
      configuration,
      command.kind === "recovery_password",
    );
    await credentialBudget(configuration, request, { subject: identity.userId, phase: "claim" });
    requireCredentialIdentity(request, identity);
    await requireUnfencedCredential(configuration, request, identity);
    const reply = await runCredentialOperation(configuration, request, identity, command);
    if (reply.state !== "claimed") throw new CredentialDenied();
    // Internal BFF-only permit. Even a late committed reply cannot authorize an expired dispatch.
    try {
      return credentialJson({
        ...reply,
        receiptPermit: issueCredentialReceipt(configuration, identity, reply),
      });
    } catch {
      throw new CredentialSqlUnknown(command.kind, "claim");
    }
  } catch (error) {
    return credentialDenial(error);
  }
}
