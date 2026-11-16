import type { CustomerConfiguration } from "../security/customer-configuration.js";
import { customerIngress, readCustomerCommand } from "../security/customer-ingress.js";
import { customerBudget } from "../security/customer-budget.js";
import { verifyCustomerIdentity, requireCustomerIdentity } from "../security/customer-identity.js";
import { requireUnfencedCustomer } from "../security/customer-session-fence.js";
import { customerDenial, privateJson } from "../security/http.js";
import { runCustomerOperation } from "../database/customer-operations.js";

/** Customer-only handler. No ingestion, staff, invitation, payment or provider credentials. */
export async function handleCustomer(
  request: Request,
  configuration: CustomerConfiguration,
): Promise<Response> {
  try {
    const ingress = customerIngress(request, configuration);
    await customerBudget(configuration, request, { network: ingress.network });
    const command = await readCustomerCommand(request);
    if (
      command.kind === "rights" &&
      command.closeServices &&
      configuration.serviceClosureReviewed !== true
    )
      return customerDenial(new Error("Service closure unavailable."));
    // New history projection requires its own review without enabling/widening ordinary owned operations.
    if (command.kind === "read" && command.history && configuration.historyReviewed !== true)
      return customerDenial(new Error("History unavailable."));
    if (
      ((command.kind === "read" && command.thread) || (command.kind === "support" && command.id)) &&
      configuration.supportReviewed !== true
    )
      return customerDenial(new Error("Support thread unavailable."));
    if (
      command.kind === "read" &&
      command.history?.scope === "rights" &&
      configuration.rightsHistoryReviewed !== true
    )
      return customerDenial(new Error("Reviewed rights history unavailable."));
    if (
      command.kind === "read" &&
      command.rightsDelivery &&
      configuration.rightsDeliveryReviewed !== true
    )
      return customerDenial(new Error("Reviewed account release unavailable."));
    const identity = await verifyCustomerIdentity(request, ingress.token, configuration);
    await customerBudget(configuration, request, { subject: identity.userId });
    requireCustomerIdentity(request, identity);
    await requireUnfencedCustomer(configuration, request, identity);
    const reply = await runCustomerOperation(configuration, request, identity, command);
    // Read publication must still be fresh/unfenced. Never erase an acknowledged mutation
    // because a later store/cleanup check fails; revoke_all deliberately installs SQL denial.
    if (command.kind === "read") {
      await requireUnfencedCustomer(configuration, request, identity);
      requireCustomerIdentity(request, identity);
    }
    return privateJson(reply);
  } catch (error) {
    return customerDenial(error);
  }
}
