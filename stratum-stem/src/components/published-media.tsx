"use client";
import { useEffect, useState } from "react";
import Image from "next/image";
import {
  publicMediaSource,
  type PublicMediaItem,
  type PublicMediaResult,
} from "@/lib/public-media-contract";

/** Click-to-load public media with a permanent external fallback; frame load is not playback proof.
 * @remarks No SDK scripts, arbitrary HTML, oEmbed proxy, upload, autoplay, camera or microphone access.
 */
function PublicMediaCard({
  item,
  imageHosts,
}: {
  item: PublicMediaItem;
  imageHosts: readonly string[];
}) {
  const [loaded, setLoaded] = useState(false),
    [failed, setFailed] = useState(false);
  const source = publicMediaSource(item, imageHosts);
  useEffect(() => {
    const hide = () => {
      if (document.visibilityState !== "visible") setLoaded(false);
    };
    const leave = () => setLoaded(false);
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", leave);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", leave);
    };
  }, []);
  return (
    <article className="media-slot">
      <h3>{item.title}</h3>
      <p>{item.description}</p>
      {!loaded && !failed && (item.portal === "images" || source.embed) && (
        <>
          <div className="slot-frame media-slot-placeholder" aria-hidden="true">
            <span className="mono">
              {item.portal === "images" ? "IMAGE PREVIEW" : "VIDEO PLAYER"}
            </span>
          </div>
          <p>
            Loading contacts {item.portal === "images" ? "the external image host" : item.portal};
            their privacy and availability rules apply.
          </p>
          <div className="media-slot-actions">
            <button
              type="button"
              className="button button-outline button-small"
              onClick={() => setLoaded(true)}
            >
              {item.portal === "images" ? "Load image" : "Load video player"}
            </button>
          </div>
        </>
      )}
      {/* Keep external image requests explicit and direct; CSS reserves a 16:10 box without inline styles. */}
      {loaded && !failed && item.portal === "images" && (
        <Image
          src={source.url}
          alt={item.alt}
          width={800}
          height={500}
          className="media-slot-image"
          unoptimized
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => {
            setFailed(true);
            setLoaded(false);
          }}
        />
      )}
      {loaded && !failed && source.embed && (
        <>
          <iframe
            src={source.embed}
            title={item.title}
            loading="lazy"
            referrerPolicy="no-referrer"
            sandbox="allow-scripts allow-same-origin allow-presentation"
            allow="fullscreen; picture-in-picture; encrypted-media"
            allowFullScreen
            onError={() => {
              setFailed(true);
              setLoaded(false);
            }}
          />
          <div className="media-slot-actions">
            <button
              type="button"
              className="button button-outline button-small"
              onClick={() => {
                setLoaded(false);
                setFailed(true);
              }}
            >
              Player unavailable? Use the external link
            </button>
            <button
              type="button"
              className="button button-outline button-small"
              onClick={() => setLoaded(false)}
            >
              Close player
            </button>
          </div>
        </>
      )}
      {failed && (
        <p className="inline-status" role="status">
          This published media could not be displayed. This is not an empty-content state; it may be
          private, removed, blocked or embedding-disabled.
        </p>
      )}
      {!source.embed && item.portal !== "images" && (
        <p>Inline playback is not integrated for this provider yet. Open its public video link.</p>
      )}
      <a className="text-link" href={source.url} target="_blank" rel="noopener noreferrer">
        {item.portal === "images" ? "Open image" : "Open video"}
      </a>
    </article>
  );
}

/** Displays only validated published projection items; unavailable is never represented as no records. */
export function PublishedMedia({
  result,
  imageHosts,
}: {
  result: PublicMediaResult;
  imageHosts: readonly string[];
}) {
  if (result.state === "disabled")
    return (
      <p className="publication-notice">
        Media publication is not enabled. No published feed has been read.
      </p>
    );
  if (result.state === "unavailable")
    return (
      <p role="status">
        The published media feed is unavailable. Its contents are not confirmed empty.
      </p>
    );
  if (!result.items.length)
    return (
      <p className="publication-notice">
        Awaiting approved media. No published records exist at this destination.
      </p>
    );
  return (
    <div className="slot-grid">
      {result.items.map((item) => (
        <PublicMediaCard
          key={`${item.publicId}:${item.version}`}
          item={item}
          imageHosts={imageHosts}
        />
      ))}
    </div>
  );
}
