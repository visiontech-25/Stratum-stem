import type { AuditReply } from "@/lib/audit-contract";

/** Renders an already validated consented-visit snapshot without requesting or retaining data.
 * @param snapshot Bounded opt-in aggregates, integer-string counts and reviewed retention from the audit contract.
 * @returns Accessible table or explicit absence of measurements; neither establishes unique people or total traffic.
 */
export function AuditVisitSummary({
  snapshot,
}: {
  snapshot: Extract<AuditReply, { state: "visits" }>;
}) {
  return (
    <>
      <h3>Consented public-page activity</h3>
      <p>
        Snapshot <time dateTime={snapshot.recordedAt}>{snapshot.recordedAt}</time>. Window:{" "}
        {snapshot.days} days in {snapshot.timezone}, capped by the reviewed {snapshot.retentionDays}
        -day retention.
      </p>
      <p>
        Only opted-in activity is included. Visit starts count activity windows within a tab;
        repeated visits and tabs can count again. Sign-in classification is descriptive. Unique
        people and total site traffic are unavailable.
      </p>
      {snapshot.rows.length ? (
        <div className="table-scroll">
          <table>
            <caption>Retained consented activity by local day and page group</caption>
            <thead>
              <tr>
                {["Day", "Page group", "Classification", "Page views", "Visit starts"].map(
                  (label) => (
                    <th key={label} scope="col">
                      {label}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {snapshot.rows.map((row) => (
                <tr key={`${row.day}:${row.route}:${row.classification}`}>
                  <th scope="row">{row.day}</th>
                  <td>{row.route}</td>
                  <td>{row.classification.replaceAll("_", " ")}</td>
                  <td>{BigInt(row.pageViews).toLocaleString("en-KE")}</td>
                  <td>{BigInt(row.visitStarts).toLocaleString("en-KE")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p role="status">
          No retained consented measurements were returned for this window. This does not mean
          nobody visited the site.
        </p>
      )}
    </>
  );
}
