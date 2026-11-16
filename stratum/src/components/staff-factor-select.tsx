"use client";

import type { StaffFactorProjection } from "@/lib/staff-factor-contract";

/** No provider labels or secrets; the server rechecks each selected ID at verification. */
export function StaffFactorSelect({
  id,
  factors,
}: {
  id: string;
  factors: StaffFactorProjection["factors"];
}) {
  return (
    <>
      <label htmlFor={id}>Enrolled authenticator</label>
      <select id={id} name="factor_id" required defaultValue="">
        <option value="" disabled>
          Select an authenticator
        </option>
        {factors.map((factor, index) => (
          <option key={factor.id} value={factor.id}>
            Authenticator {index + 1} · {factor.id.slice(-8)}
          </option>
        ))}
      </select>
    </>
  );
}
