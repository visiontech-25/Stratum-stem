"use client";
import { useEffect, useState } from "react";
import Image from "next/image";
import {
  validatePublicTeamLinks,
  type PublicTeamProfile,
  type PublicTeamResult,
} from "@/lib/public-team-contract";

/** Click-to-load public profile photograph. Hidden pages close third-party content; errors are not emptiness. */
function TeamProfileCard({ profile }: { profile: PublicTeamProfile }) {
  const [loaded, setLoaded] = useState(false),
    [failed, setFailed] = useState(false);
  useEffect(() => {
    const close = () => setLoaded(false),
      visibility = () => {
        if (document.visibilityState !== "visible") close();
      };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", close);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", close);
    };
  }, []);
  const fields = profile.fields;
  return (
    <article className="tile media-slot">
      <h3>{fields.fullName}</h3>
      {fields.title && <p>{fields.title}</p>}
      {fields.bio && <p>{fields.bio}</p>}
      {fields.photoUrl && (
        <>
          <p className="small-note">
            Loading this photo contacts its external host, which receives your network address. No
            photo loads until you choose.
          </p>
          {failed ? (
            <p className="inline-status" role="status">
              The published photo could not be displayed. The profile is still published; its photo
              is unavailable.
            </p>
          ) : loaded ? (
            <>
              <Image
                src={fields.photoUrl}
                alt={`Portrait of ${fields.fullName}`}
                width={800}
                height={500}
                className="media-slot-image"
                unoptimized
                referrerPolicy="no-referrer"
                onError={() => {
                  setLoaded(false);
                  setFailed(true);
                }}
              />
              <div className="media-slot-actions">
                <button
                  type="button"
                  className="button button-outline button-small"
                  onClick={() => setLoaded(false)}
                >
                  Close photo
                </button>
              </div>
            </>
          ) : (
            <div className="media-slot-actions">
              <button
                type="button"
                className="button button-outline button-small"
                onClick={() => setLoaded(true)}
              >
                Load photo
              </button>
            </div>
          )}
          <a
            className="text-link"
            href={fields.photoUrl}
            target="_blank"
            rel="noopener noreferrer"
            referrerPolicy="no-referrer"
          >
            Open photo externally
          </a>
        </>
      )}
      {fields.skills.length > 0 && (
        <>
          <h4>Reviewed public skills</h4>
          <ul className="public-list">
            {fields.skills.map((skill, index) => (
              <li key={index}>{skill}</li>
            ))}
          </ul>
        </>
      )}
      {fields.links.length > 0 && (
        <ul className="contact-list">
          {fields.links.map((link, index) => (
            <li key={index}>
              <a
                className="text-link"
                href={link.url}
                target="_blank"
                rel="noopener noreferrer"
                referrerPolicy="no-referrer"
              >
                {link.label}
              </a>
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}

/** Displays only independently identified, opted-in published fields; no email, roles or draft metadata.
 * @param result Actual fixed reader result; unavailable/disabled are not presented as empty profiles.
 * @param imageHosts Exact reviewed public photo hosts; never inferred from incoming records.
 * @param linkHosts Exact reviewed professional hosts. URLs are validated again before rendering links.
 */
export function PublishedTeam({
  result,
  imageHosts,
  linkHosts,
}: {
  result: PublicTeamResult;
  imageHosts: readonly string[];
  linkHosts: readonly string[];
}) {
  if (result.state === "disabled")
    return (
      <p role="status">
        Team publication is not enabled. Profile contents are unconfirmed; no identities are
        invented.
      </p>
    );
  if (result.state === "unavailable")
    return (
      <p role="status">
        The published team feed is unavailable. This does not mean that no profiles exist.
      </p>
    );
  if (!result.profiles.length)
    return (
      <p role="status">
        No active opted-in profiles are currently published. Profiles await individual opt-in and
        exact-version approval.
      </p>
    );
  try {
    for (const profile of result.profiles)
      validatePublicTeamLinks(profile, { imageHosts, linkHosts });
  } catch {
    return (
      <p role="status">
        The published profile links could not be accepted. No external content is loaded.
      </p>
    );
  }
  return (
    <div className="tile-grid tile-grid-3">
      {result.profiles.map((profile) => (
        <TeamProfileCard key={profile.publicId} profile={profile} />
      ))}
    </div>
  );
}

/** Bounded organisation skill list derived only from the same active opted-in published profiles.
 * @param result Fixed reviewed team-reader result; disabled/unavailable never means no skills.
 * @returns Up to 100 unique alphabetically ordered profile-authored skills, with explicit truncation.
 * @remarks No sample claims, invented groups, qualifications or safeguarding assurance. Withdrawal
 * removes that profile's contribution on the next public read; no separate store or permissions.
 */
export function PublishedTeamSkills({ result }: { result: PublicTeamResult }) {
  if (result.state !== "published")
    return (
      <p className="small-note">
        Reviewed public skills are {result.state}. No hard-coded capability claims are substituted;
        absence or withdrawal is not inferred.
      </p>
    );
  const skills = [...new Set(result.profiles.flatMap((profile) => profile.fields.skills))].sort();
  if (!skills.length)
    return (
      <p className="small-note">
        No skills are included in the current opted-in published profiles.
      </p>
    );
  return (
    <>
      <ul className="public-list" aria-label="Skills from reviewed public profiles">
        {skills.slice(0, 100).map((skill) => (
          <li key={skill}>{skill}</li>
        ))}
      </ul>
      {skills.length > 100 && (
        <p className="small-note">
          This combined list is truncated. Read the published profiles for their full individual
          skills.
        </p>
      )}
      <p className="small-note">
        These are profile-authored reviewed public skills, not independently certified
        qualifications, delivered-project evidence or safeguarding readiness.
      </p>
    </>
  );
}
