import type { ContentPublicFields } from "@/lib/public-content-contract";
import type { PublicMediaResult } from "@/lib/public-media-contract";
import { PublishedMedia } from "./published-media";

/** Shows only exact current published snapshots selected in one reviewed case study.
 * @param references Validated bounded public ID/version list; missing legacy lists mean no selection.
 * @param result Fixed portfolio.media read, never private history or arbitrary provider lookup.
 * @param imageHosts Configuration-reviewed exact public image hosts for click-to-load media.
 * @remarks Feed failure is not withdrawal. Missing/version-replaced snapshots stay unavailable;
 * no newer version, general-feed item or old URL substitutes evidence. External bytes may change.
 */
export function PublishedCaseStudyMedia({
  references,
  result,
  imageHosts,
}: {
  references: Extract<ContentPublicFields, { portal: "portfolio" }>["details"]["mediaReferences"];
  result: PublicMediaResult | null;
  imageHosts: readonly string[];
}) {
  if (!references?.length)
    return (
      <p className="publication-notice">
        No reviewed media references are selected for this case study. No association is inferred
        from general portfolio media.
      </p>
    );
  if (!result || result.state !== "published")
    return (
      <p role="status">
        The selected media feed is {result?.state ?? "unavailable"}. No withdrawal or replacement is
        inferred; referenced media cannot be confirmed.
      </p>
    );
  const selected = references.map((reference) => ({
    reference,
    item: result.items.find(
      (item) => item.publicId === reference.publicId && item.version === reference.version,
    ),
  }));
  return (
    <section aria-label="Exact reviewed case-study media">
      <p>
        Only exact published snapshots selected by this case study are shown, in reviewed reference
        order. Separate reads are not a simultaneous availability guarantee. Publication and player
        loading do not verify the claim; external media bytes can change.
      </p>
      {selected.map(({ reference, item }) => (
        <div key={reference.publicId}>
          <p className="small-note">
            Reviewed public media {reference.publicId}@{reference.version}
          </p>
          {item ? (
            <PublishedMedia
              result={{ state: "published", items: [item] }}
              imageHosts={imageHosts}
            />
          ) : (
            <p className="publication-notice">
              This exact snapshot is not in the current published portfolio feed. It may have been
              withdrawn, republished or moved. No later version or retained private URL is
              substituted.
            </p>
          )}
        </div>
      ))}
    </section>
  );
}
