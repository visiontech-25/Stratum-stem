import type { ContentPublicFields } from "@/lib/content-public-contract";

/** App-local escaped public-field preview, including optional simulation scope and live layout. URLs stay inert.
 * @param content Validated stored public fields; excludes private review evidence and unsaved inputs.
 * @returns Local markup only; no provider/network or public-site access occurs.
 */
export function ContentPreview({ content }: { content: ContentPublicFields }) {
  const simulation =
    content.portal === "services" || content.portal === "courses" || content.portal === "portfolio"
      ? content.details.simulation
      : undefined;
  return (
    <article className="public-card">
      <h3>{content.title}</h3>
      <p>{content.summary}</p>
      <p style={{ whiteSpace: "pre-wrap" }}>{content.body}</p>
      {content.portal === "copy" && (
        <p>
          Fixed introduction: {content.details.key}. Title replaces the page heading; summary and
          body replace its introduction. Local preview fallback appears only without an exact
          published copy.
        </p>
      )}
      {content.portal === "links" && (
        <p>
          External-only {content.details.purpose}: {content.details.url} (not opened)
        </p>
      )}
      {content.portal === "services" && (
        <>
          <p>
            Audience: {content.details.audience} · {content.details.whoFor}
          </p>
          <ul>
            {content.details.outcomes.map((value) => (
              <li key={value}>{value}</li>
            ))}
          </ul>
          <p>Next step: {content.details.action} request; no availability commitment.</p>
        </>
      )}
      {content.portal === "courses" && (
        <>
          <p>
            Reviewed age guidance: {content.details.ageMin}–{content.details.ageMax} ·{" "}
            {content.details.skill} · {content.details.mode}
          </p>
          <ul>
            {content.details.outcomes.map((value) => (
              <li key={value}>{value}</li>
            ))}
          </ul>
          <p>
            Kit policy: {content.details.kitPolicy}; kits are not included. No enrollment or
            reserved place.
          </p>
        </>
      )}
      {content.portal === "portfolio" && (
        <>
          <ul>
            {content.details.tags.map((value) => (
              <li key={value}>{value}</li>
            ))}
          </ul>
          <p>Limitations: {content.details.limitations}</p>
          <p>Exact reviewed media references (not loaded or verified by this preview):</p>
          <ul>
            {(content.details.mediaReferences ?? []).map((value) => (
              <li key={value.publicId}>
                {value.publicId}@{value.version}
              </li>
            ))}
          </ul>
          {!content.details.mediaReferences?.length && (
            <p>No media selected. No association is inferred from the general portfolio feed.</p>
          )}
          <p>
            Approval/publication requires these exact current portfolio.media snapshots. Withdrawal
            or a new media publication will not substitute evidence.
          </p>
        </>
      )}
      {content.portal === "portfolio" && content.details.dashboard && (
        <section aria-label="Live dashboard preview">
          <h4>Live dashboard layout</h4>
          <p>Layout preview. No device readings or connection are supplied.</p>
          {content.details.dashboard.buckets.map((bucket) => (
            <section key={bucket.key}>
              <h5>{bucket.label}</h5>
              <ul>
                {content.details
                  .dashboard!.widgets.filter((widget) => widget.bucket === bucket.key)
                  .map((widget) => (
                    <li key={widget.key}>
                      {widget.label}: waiting for data ({widget.display}
                      {widget.unit ? `, ${widget.unit}` : ""})
                    </li>
                  ))}
              </ul>
            </section>
          ))}
        </section>
      )}
      {content.portal === "testimonials" && (
        <p>
          Attribution: {content.details.attribution} · {content.details.audience}
        </p>
      )}
      {simulation && (
        <aside>
          <h4>Simulation, not real hardware</h4>
          <p>{simulation.limitations}</p>
          <p>External Wokwi project (not opened): {simulation.projectUrl}</p>
          <p>
            The external project can change; this publication does not pin its circuit or firmware.
          </p>
        </aside>
      )}
    </article>
  );
}
