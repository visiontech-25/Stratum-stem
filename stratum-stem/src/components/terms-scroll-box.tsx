import Link from "next/link";

/** Compact, bounded scrollable Terms & Privacy summary panel for /terms, /register, and /login.
 * Reading or scrolling this summary never records consent, acceptance, or account creation.
 */
export function TermsScrollBox({
  compact = false,
  id = "terms-summary",
}: {
  compact?: boolean;
  id?: string;
}) {
  return (
    <section
      className={`terms-scroll-card${compact ? " terms-scroll-card-compact" : ""}`}
      aria-labelledby={`${id}-heading`}
    >
      <div className="terms-scroll-header">
        <div>
          <p className="eyebrow">Key terms &amp; privacy</p>
          <h3 id={`${id}-heading`}>Plain-language summary</h3>
        </div>
        <span className="terms-scroll-hint" aria-hidden="true">
          Scroll to read ↓
        </span>
      </div>
      <div
        className="terms-scroll-box"
        tabIndex={0}
        role="region"
        aria-label="Scrollable terms and privacy summary"
      >
        <div className="terms-scroll-content">
          <section>
            <h4>1. Exploring Stratum Stem</h4>
            <p>
              Public pages are open to browse without an account. Submitting an inquiry, project
              brief, or session request asks us to reply — it does not confirm a booking, price,
              delivery date, or enrollment until we agree on scope in writing.
            </p>
          </section>
          <section>
            <h4>2. Engineering Studio Projects</h4>
            <p>
              Custom hardware, firmware, PCB, and automation projects follow a written brief with
              defined milestones, deliverables, testing criteria, and handover documentation.
              Pricing and timelines are confirmed separately for each project.
            </p>
          </section>
          <section>
            <h4>3. Academy Learning &amp; Kits</h4>
            <p>
              Each course publishes its target age guidance, skill level, format, schedule, and kit
              policy. Hardware kits (such as ESP32 or Arduino boards) are priced separately unless
              explicitly stated on the course page.
            </p>
          </section>
          <section>
            <h4>4. Safety, Privacy &amp; Safeguarding</h4>
            <p>
              Please do not include passwords, government IDs, payment card details, or sensitive
              information about children in inquiry forms. Marketing, analytics, and youth media
              permissions are always separate, off by default, and revocable at any time.
            </p>
          </section>
          <section>
            <h4>5. Security &amp; Demonstrations</h4>
            <p>
              Connected systems we engineer use per-device credentials, encrypted transport, and
              signed updates. Any software simulation shown on this site is clearly labelled as a
              simulation rather than live physical hardware.
            </p>
          </section>
          <section>
            <h4>6. Accounts &amp; Published Legal Documents</h4>
            <p>
              Full customer agreements take effect only through explicit account acceptance of the
              published immutable version. Use the links below to inspect the live published Terms
              and Privacy Notice pages.
            </p>
          </section>
        </div>
      </div>
      <div className="terms-scroll-footer">
        <p className="small-note">
          Summary for quick reading. Reviewing this box does not record acceptance or optional
          consent.
        </p>
        <div className="terms-scroll-links">
          <Link className="text-link" href="/terms" prefetch={false}>
            Full terms
          </Link>
          <Link className="text-link" href="/privacy" prefetch={false}>
            Privacy notice
          </Link>
        </div>
      </div>
    </section>
  );
}
