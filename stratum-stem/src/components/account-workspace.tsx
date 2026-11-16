"use client";

import { useState } from "react";
import { createAccountPresentationBoundary } from "@/lib/account-presentation-boundary";
import { AccountSessionPanel } from "./account-session-panel";
import { CustomerAccountPanel } from "./customer-account-panel";
import { AccountCredentialPanel } from "./account-credential-panel";

/** Retained presentation reservation only; no identity lookup or mount-time request.
 * @param customerServiceClosureEnabled Default-off closure presentation review, never native access authority.
 */
export function AccountWorkspace({
  sessionEnabled,
  customerEnabled,
  credentialEnabled,
  customerHistoryEnabled = false,
  customerSupportEnabled = false,
  customerRightsHistoryEnabled = false,
  customerRightsDeliveryEnabled = false,
  customerServiceClosureEnabled = false,
}: {
  sessionEnabled: boolean;
  customerEnabled: boolean;
  credentialEnabled: boolean;
  customerHistoryEnabled?: boolean;
  customerSupportEnabled?: boolean;
  customerRightsHistoryEnabled?: boolean;
  customerRightsDeliveryEnabled?: boolean;
  customerServiceClosureEnabled?: boolean;
}) {
  const [boundary] = useState(createAccountPresentationBoundary);
  return (
    <div className="account-workspace">
      <AccountSessionPanel enabled={sessionEnabled} boundary={boundary} />
      <CustomerAccountPanel
        enabled={customerEnabled}
        historyEnabled={customerHistoryEnabled}
        supportEnabled={customerSupportEnabled}
        rightsHistoryEnabled={customerRightsHistoryEnabled}
        rightsDeliveryEnabled={customerRightsDeliveryEnabled}
        serviceClosureEnabled={customerServiceClosureEnabled}
        boundary={boundary}
      />
      <AccountCredentialPanel enabled={credentialEnabled} boundary={boundary} />
    </div>
  );
}
