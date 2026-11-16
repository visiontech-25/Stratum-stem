import { accountBoundedJson } from "./account-browser-http";
import { validateAccountPreparation } from "./account-response-contract";
import {
  CUSTOMER_ENDPOINTS,
  customerCommand,
  validateCustomerReply,
  type CustomerCommand,
} from "./customer-contract";

export class CustomerRequestFailed extends Error {
  constructor(
    readonly requestAttempted: boolean,
    readonly validation = false,
  ) {
    super("The customer request could not be completed.");
  }
}

/** Fixed commands only; no identity input, token access, retry or implicit follow-up read. */
export async function requestCustomerOperation(
  input: CustomerCommand,
  signal: AbortSignal,
  onAttempt: () => void = () => undefined,
) {
  let attempted = false;
  let command: CustomerCommand;
  try {
    command = customerCommand.parse(input);
    // The server bounds URL-encoded bytes, not character counts or raw JSON bytes.
    const preview = new URLSearchParams({
      csrf: "a".repeat(43) + "." + "a".repeat(43),
      command: JSON.stringify(command),
    });
    if (new TextEncoder().encode(preview.toString()).byteLength > 16_384) throw new Error();
  } catch {
    throw new CustomerRequestFailed(false, true);
  }
  try {
    const preparation = await accountBoundedJson(
      "/api/account/csrf",
      { method: "GET" },
      signal,
      8000,
    );
    const { csrf } = validateAccountPreparation(preparation.status, preparation.body);
    const body = new URLSearchParams({ csrf, command: JSON.stringify(command) });
    if (new TextEncoder().encode(body.toString()).byteLength > 16_384)
      throw new CustomerRequestFailed(false, true);
    if (signal.aborted) throw new CustomerRequestFailed(false);
    onAttempt();
    attempted = true;
    const response = await accountBoundedJson(
      CUSTOMER_ENDPOINTS[command.kind],
      { method: "POST", body },
      signal,
      45_000,
      1_048_576,
    );
    return validateCustomerReply(response.status, response.body, command, true);
  } catch (error) {
    if (error instanceof CustomerRequestFailed) throw error;
    throw new CustomerRequestFailed(attempted);
  }
}
