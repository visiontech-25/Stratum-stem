import { DocumentLink } from "@/components/document-link";
import type { Metadata } from "next";
import { PublicPageShell } from "@/components/public-page-shell";
import { LandingSection, PublicationNotice } from "@/components/landing-section";
import { PublishedContentCatalogue } from "@/components/published-content";
import { readPublishedContent } from "@/lib/public-content-reader";
import { kitPolicy } from "@/lib/landing-content";
import { courseFilters } from "@/lib/public-course-filters";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata: Metadata = { title: "Published class catalogue" };
/** Current approved course explanations with bounded GET filters, not enrollment or suitability evidence. */
export default async function ClassesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const filters = courseFilters.safeParse(await searchParams);
  const result = await readPublishedContent("courses");
  const values = filters.success ? filters.data : {};
  const filtered =
    result.state === "published" && filters.success
      ? {
          ...result,
          records: result.records.filter(
            (row) =>
              row.fields.portal === "courses" &&
              (!values.skill || row.fields.details.skill === values.skill) &&
              (!values.mode || row.fields.details.mode === values.mode) &&
              (!values.age ||
                (Number(values.age) >= row.fields.details.ageMin &&
                  Number(values.age) <= row.fields.details.ageMax)),
          ),
        }
      : result;
  return (
    <PublicPageShell
      current="/academy/classes"
      eyebrow="Choose with clear information"
      title="Published class catalogue"
      description="Reviewed learning outcomes, age/skill guidance, mode and kit policy. A published course does not reserve a place or confirm suitability or enrollment."
    >
      <LandingSection
        id="classes-availability"
        eyebrow="Published catalogue"
        title="Course explanations"
        description="Only the current intentionally published course snapshots appear."
      >
        <form action="/academy/classes" method="get" className="public-card catalogue-filter-form">
          <div className="filter-grid">
            <label>
              <span>Skill</span>
              <select name="skill" defaultValue={values.skill ?? ""}>
                <option value="">All skills</option>
                <option value="beginner">Beginner</option>
                <option value="intermediate">Intermediate</option>
                <option value="advanced">Advanced</option>
              </select>
            </label>
            <label>
              <span>Mode</span>
              <select name="mode" defaultValue={values.mode ?? ""}>
                <option value="">All modes</option>
                <option value="online">Online</option>
                <option value="in_person">In person</option>
                <option value="hybrid">Hybrid</option>
              </select>
            </label>
            <label>
              <span>Age guidance (optional, 0–120)</span>
              <input
                name="age"
                type="number"
                min={0}
                max={120}
                step={1}
                defaultValue={values.age ?? ""}
              />
            </label>
          </div>
          <p className="small-note">
            Filters match public course guidance only. Do not enter a name, date of birth or other
            personal details.
          </p>
          <div className="button-row filter-actions">
            <button type="submit" className="button button-primary button-small">
              Filter published courses
            </button>
            <DocumentLink className="text-link" href="/academy/classes">
              Clear filters
            </DocumentLink>
          </div>
        </form>
        {!filters.success ? (
          <p role="status">
            Invalid or repeated filters. No filtered result is inferred; choose the bounded fields
            above.
          </p>
        ) : filtered.state === "published" &&
          filtered.records.length === 0 &&
          result.state === "published" &&
          result.records.length > 0 ? (
          <p>
            No current course matches these guidance filters. This is not a suitability or
            enrollment decision.
          </p>
        ) : (
          <PublishedContentCatalogue result={filtered} portal="courses" />
        )}
      </LandingSection>
      <LandingSection
        id="class-information"
        eyebrow="Before enrollment"
        title="Discuss requirements first"
        description="Actual schedules, safeguarding and applicable terms require separate confirmation."
        tone="soft"
      >
        <PublicationNotice title={kitPolicy.title}>
          {kitPolicy.body} No kit order or enrollment is placed by browsing.
        </PublicationNotice>
        <div className="button-row public-actions">
          <DocumentLink className="button button-outline" href="/academy/book">
            Request an Academy session
          </DocumentLink>
          <DocumentLink className="text-link" href="/academy/plans">
            Browse published plans
          </DocumentLink>
        </div>
      </LandingSection>
    </PublicPageShell>
  );
}
