import type { ReactNode } from "react";

export function LandingSection({
  id,
  eyebrow,
  title,
  description,
  tone = "plain",
  children,
}: {
  id: string;
  eyebrow: string;
  title: string;
  description: string;
  tone?: "plain" | "soft";
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      className={`landing-section landing-section-${tone} page-gutter`}
      aria-labelledby={`${id}-title`}
      data-landing-section={id}
    >
      <div className="section-inner">
        <div className="section-heading landing-heading">
          <p className="eyebrow">{eyebrow}</p>
          <h2 id={`${id}-title`}>{title}</h2>
          <p>{description}</p>
        </div>
        {children}
      </div>
    </section>
  );
}

export function PublicationNotice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="publication-notice">
      <span className="publication-mark" aria-hidden="true">
        —
      </span>
      <div>
        <h3>{title}</h3>
        <p>{children}</p>
      </div>
    </div>
  );
}
