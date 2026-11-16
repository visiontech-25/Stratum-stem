import type { ReactNode } from "react";
import type {
  ContentPublicFields,
  ContentPortal,
  PublicContentRecord,
  PublicContentResult,
} from "@/lib/public-content-contract";
import { PublicationNotice } from "./landing-section";

const destinations = {
  services: "/services",
  courses: "/academy/classes",
  portfolio: "/studio/portfolio",
} as const;
const actions = {
  question: "/contact#contact-inquiry",
  project: "/studio/brief",
  academy: "/academy/book",
  workshop: "/workshop-visit",
} as const;
/** Fixed next request for a published record; never enrollment/payment or an arbitrary caller URL. */
export function ContentNextAction({ content }: { content: ContentPublicFields }) {
  const action =
    content.portal === "services"
      ? content.details.action
      : content.portal === "courses"
        ? "academy"
        : "project";
  return (
    <a className="button button-outline" href={actions[action]}>
      Discuss this{" "}
      {content.portal === "courses"
        ? "course"
        : content.portal === "services"
          ? "service"
          : "project area"}
    </a>
  );
}
/** Optional simulation from validated published service/course/portfolio fields.
 * @param content Public fields only; absent references render nothing, without inferring provider availability.
 * @returns Escaped limitations and an explicit external link; no embed, provider fetch or hardware command.
 */
export function PublishedSimulation({ content }: { content: ContentPublicFields }) {
  const simulation =
    content.portal === "services" || content.portal === "courses" || content.portal === "portfolio"
      ? content.details.simulation
      : undefined;
  if (!simulation) return null;
  return (
    <aside className="simulation-reference">
      <p>
        <strong>Simulation, not real hardware</strong>
      </p>
      <p>{simulation.limitations}</p>
      <p className="small-note">
        Wokwi is a separate website with its own privacy and account rules. Its project contents can
        change. A simulation does not demonstrate a live connection or prove physical safety.
      </p>
      <a
        className="text-link"
        href={simulation.projectUrl}
        target="_blank"
        rel="noopener noreferrer"
        referrerPolicy="no-referrer"
      >
        Open in Wokwi (new tab)
      </a>
    </aside>
  );
}
/** Escaped published details, including optional reviewed simulation scope and external link.
 * @param record Validated published snapshot; no private review evidence or automatic provider fetch.
 */
export function PublishedContentDetails({ record }: { record: PublicContentRecord }) {
  const content = record.fields;
  return (
    <article className="public-card">
      <h2>{content.title}</h2>
      <p>{content.summary}</p>
      <p className="published-body">{content.body}</p>
      {content.portal === "services" && (
        <>
          <p>
            For: {content.details.whoFor} · {content.details.audience}
          </p>
          <ul className="public-list">
            {content.details.outcomes.map((value) => (
              <li key={value}>{value}</li>
            ))}
          </ul>
        </>
      )}
      {content.portal === "courses" && (
        <>
          <p>
            Age guidance: {content.details.ageMin}–{content.details.ageMax} ·{" "}
            {content.details.skill} · {content.details.mode.replace("_", " ")}
          </p>
          <ul className="public-list">
            {content.details.outcomes.map((value) => (
              <li key={value}>{value}</li>
            ))}
          </ul>
          <p>
            {content.details.kitPolicy === "bring_own"
              ? "Bring a suitable board/equipment after discussing requirements."
              : "Separately paid sourcing may be discussed; no kit order is placed here."}{" "}
            Kits are not included. Guidance does not confirm suitability, safeguarding, a schedule
            or enrollment.
          </p>
        </>
      )}
      {content.portal === "portfolio" && (
        <>
          <ul className="public-list">
            {content.details.tags.map((value) => (
              <li key={value}>{value}</li>
            ))}
          </ul>
          <p>Limitations: {content.details.limitations}</p>
        </>
      )}
      {content.portal === "testimonials" && (
        <p>Approved attribution: {content.details.attribution}</p>
      )}
      <PublishedSimulation content={content} />
      <p className="small-note">
        Published version {record.version}. Publication does not confirm current availability or
        accept a scope/price.
      </p>
      {content.portal !== "copy" &&
        content.portal !== "links" &&
        content.portal !== "testimonials" && <ContentNextAction content={content} />}
    </article>
  );
}
/** Honest fixed catalogue availability, published cards and optional simulation links.
 * @param result Validated public feed; failure is not evidence of withdrawal.
 * @param portal Fixed catalogue destination; no sample or private records.
 */
export function PublishedContentCatalogue({
  result,
  portal,
}: {
  result: PublicContentResult;
  portal: Extract<ContentPortal, "services" | "courses" | "portfolio">;
}) {
  if (result.state !== "published")
    return (
      <PublicationNotice title="Published catalogue unavailable">
        The {portal} feed is {result.state}. This is not proof that a previously published record
        was withdrawn. No example records or availability are invented.
      </PublicationNotice>
    );
  if (result.records.length === 0)
    return (
      <PublicationNotice title="No published records">
        This current reviewed {portal} feed is empty. Requests remain separate from accepted scope,
        availability and enrollment.
      </PublicationNotice>
    );
  return (
    <div className="landing-grid landing-grid-two">
      {result.records.map((record) => (
        <article className="public-card" key={record.publicId}>
          <h3>{record.fields.title}</h3>
          <p>{record.fields.summary}</p>
          <a className="text-link" href={`${destinations[portal]}/${record.fields.slug}`}>
            Read published details
          </a>
          <PublishedSimulation content={record.fields} />
        </article>
      ))}
    </div>
  );
}
/** Simulation-only catalogue using an already validated portal feed, without additional reads.
 * @param result Published feed or explicit disabled/unavailable state; empty means no current simulation references in this feed.
 * @param portal Fixed service/course/portfolio destination, also checked before rendering records.
 * @returns Published titles, details links and simulation scope, or an honest empty/unavailable notice.
 */
export function PublishedSimulationCatalogue({
  result,
  portal,
}: {
  result: PublicContentResult;
  portal: Extract<ContentPortal, "services" | "courses" | "portfolio">;
}) {
  if (result.state !== "published")
    return (
      <PublicationNotice title="Simulation catalogue unavailable">
        These simulation links cannot be loaded right now. You can still request a demonstration.
      </PublicationNotice>
    );
  const records = result.records.filter(
    (record) =>
      record.fields.portal === portal &&
      "simulation" in record.fields.details &&
      record.fields.details.simulation,
  );
  if (!records.length)
    return (
      <PublicationNotice title="No simulation links published">
        There are no simulation links in this current catalogue.
      </PublicationNotice>
    );
  return (
    <div className="landing-grid landing-grid-two">
      {records.map((record) => (
        <article className="public-card" key={record.publicId}>
          <h3>{record.fields.title}</h3>
          <p>{record.fields.summary}</p>
          <a className="text-link" href={`${destinations[portal]}/${record.fields.slug}`}>
            Read published details
          </a>
          <PublishedSimulation content={record.fields} />
        </article>
      ))}
    </div>
  );
}
/** Actual page introduction from one literal published-copy key; failures never imply withdrawal.
 * @param result Already validated public copy feed, never private draft/history.
 * @param sectionKey Fixed Home, Studio or Academy placement.
 * @param fallback Local preview introduction used only without an exact published record; explicitly labelled.
 * @param headingId Optional local heading anchor. The published title/summary/body are escaped, not HTML.
 */
export function PublishedPageIntroduction({
  result,
  sectionKey,
  fallback,
  headingId,
}: {
  result: PublicContentResult;
  sectionKey: "home.hero" | "studio.intro" | "academy.intro";
  fallback: ReactNode;
  headingId?: string;
}) {
  const record =
    result.state === "published"
      ? result.records.find(
          (row) => row.fields.portal === "copy" && row.fields.details.key === sectionKey,
        )
      : null;
  if (!record)
    return (
      <>
        {fallback}
        <p className="small-note">
          Local preview copy, not a published version.{" "}
          {result.state === "published"
            ? "No reviewed introduction is currently published for this section."
            : `The reviewed copy feed is ${result.state}; an earlier publication's withdrawal is not inferred.`}
        </p>
      </>
    );
  return (
    <>
      <h1 id={headingId}>
        <span>{record.fields.title}</span>
      </h1>
      <p className={sectionKey === "home.hero" ? "hero-description" : "public-page-description"}>
        {record.fields.summary}
      </p>
      <p className="published-body">{record.fields.body}</p>
      <p className="small-note">
        Reviewed introduction · published version {record.version}. This does not confirm
        availability, accepted scope or enrollment.
      </p>
    </>
  );
}
/** Genuine reviewed testimonials only; never synthesizes attribution/permission or republishes inquiry text. */
export function PublishedTestimonials({
  result,
  audience,
}: {
  result: PublicContentResult;
  audience: "general" | "studio" | "academy";
}) {
  if (result.state !== "published")
    return <p className="small-note">Reviewed testimonials are {result.state}.</p>;
  const rows = result.records.filter(
    (row) =>
      row.fields.portal === "testimonials" &&
      (row.fields.details.audience === "general" || row.fields.details.audience === audience),
  );
  return rows.length ? (
    <div className="landing-grid landing-grid-two">
      {rows.map((record) => (
        <PublishedContentDetails key={record.publicId} record={record} />
      ))}
    </div>
  ) : (
    <p className="small-note">No approved testimonials for this audience.</p>
  );
}
/** Reviewed organisation socials from finite link purposes; explicit click only, no SDK or tracking embed. */
export function PublishedOrganisationLinks({ result }: { result: PublicContentResult }) {
  if (result.state !== "published")
    return <p className="small-note">Reviewed organisation links are {result.state}.</p>;
  const rows = result.records.filter(
    (row) =>
      row.fields.portal === "links" && ["linkedin", "youtube"].includes(row.fields.details.purpose),
  );
  return rows.length ? (
    <nav aria-label="Reviewed organisation socials">
      {rows.map(
        (row) =>
          row.fields.portal === "links" && (
            <p key={row.publicId}>
              <a
                className="text-link"
                href={row.fields.details.url}
                target="_blank"
                rel="noopener noreferrer"
                referrerPolicy="no-referrer"
              >
                {row.fields.title} (external)
              </a>
            </p>
          ),
      )}
    </nav>
  ) : (
    <p className="small-note">No organisation social links are currently published.</p>
  );
}

/** Optional reviewed appointment-scheduling link. The inquiry form works independently;
 * no provider account, embed, visitor-data transfer before click or calendar synchronization is required.
 */
export function PublishedBookingLink({
  result,
  purpose,
}: {
  result: PublicContentResult;
  purpose: "academy-book" | "workshop-book";
}) {
  // This optional enhancement must not present provider setup as a prerequisite for sending a request.
  if (result.state !== "published") return null;
  const row = result.records.find(
    (record) => record.fields.portal === "links" && record.fields.details.purpose === purpose,
  );
  if (!row || row.fields.portal !== "links") return null;
  return (
    <aside className="public-card">
      <h3>{row.fields.title}</h3>
      <p>{row.fields.summary}</p>
      <p>{row.fields.body}</p>
      <p>
        Optional: Cal.com is a separate appointment scheduler. You can use the request form instead
        and agree a time with the team. Review the scheduler’s privacy notice and event requirements
        before sharing details. Opening its link does not confirm payment, enrollment or workshop
        access here.
      </p>
      <a
        className="button button-outline"
        href={row.fields.details.url}
        target="_blank"
        rel="noopener noreferrer"
        referrerPolicy="no-referrer"
      >
        Open optional appointment scheduler (Cal.com)
      </a>
    </aside>
  );
}
