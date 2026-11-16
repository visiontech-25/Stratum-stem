"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";

/**
 * Floating WhatsApp contact button.
 * - With a published link it is a plain external link; on a phone with WhatsApp it opens the app (and our group).
 * - Without a link it opens a small honest notice instead of inventing contact details.
 * - The visitor can hide it, bring it back, and move it (drag the grip, or focus the grip and use the arrow keys).
 * - A preference is saved in this browser ONLY after the visitor hides, shows or moves it. Nothing is stored while browsing.
 */
const STORAGE_KEY = "stratum-stem.whatsapp-widget.v1";
const MARGIN = 8;
const STEP = 24;

type Offset = { x: number; y: number };
type Preference = { hidden: boolean; x: number; y: number };

function readPreference(): Preference | null {
  try {
    const parsed = JSON.parse(
      window.localStorage.getItem(STORAGE_KEY) ?? "null",
    ) as Partial<Preference> | null;
    if (
      !parsed ||
      typeof parsed.hidden !== "boolean" ||
      !Number.isFinite(parsed.x) ||
      !Number.isFinite(parsed.y)
    )
      return null;
    return { hidden: parsed.hidden, x: Number(parsed.x), y: Number(parsed.y) };
  } catch {
    return null;
  }
}

function writePreference(preference: Preference) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(preference));
  } catch {
    /* storage unavailable: the choice simply applies to this page view */
  }
}

function WhatsAppGlyph() {
  return (
    <svg className="wa-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z" />
    </svg>
  );
}

export function WhatsAppWidget({ url, enabled = true }: { url: string | null; enabled?: boolean }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const offsetRef = useRef<Offset>({ x: 0, y: 0 });
  const dragRef = useRef<{ startX: number; startY: number; origin: Offset } | null>(null);
  const [hidden, setHidden] = useState(false);
  const [notice, setNotice] = useState(false);

  // Positions are applied with CSS custom properties through the CSS object model (the page's CSP forbids style attributes).
  const applyOffset = useCallback((offset: Offset) => {
    offsetRef.current = offset;
    rootRef.current?.style.setProperty("--wa-x", `${offset.x}px`);
    rootRef.current?.style.setProperty("--wa-y", `${offset.y}px`);
  }, []);

  const clamp = useCallback((offset: Offset): Offset => {
    const root = rootRef.current;
    if (!root) return offset;
    const rect = root.getBoundingClientRect();
    const current = offsetRef.current;
    const baseLeft = rect.left - current.x;
    const baseTop = rect.top - current.y;
    const width = document.documentElement.clientWidth;
    const height = document.documentElement.clientHeight;
    return {
      x: Math.min(Math.max(offset.x, MARGIN - baseLeft), width - MARGIN - rect.width - baseLeft),
      y: Math.min(Math.max(offset.y, MARGIN - baseTop), height - MARGIN - rect.height - baseTop),
    };
  }, []);

  useEffect(() => {
    const saved = readPreference();
    if (!saved) return;
    // Restoring a visitor's own saved choice after mount; there is no server value to derive this from.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setHidden(saved.hidden);
    if (!saved.hidden) requestAnimationFrame(() => applyOffset(clamp({ x: saved.x, y: saved.y })));
  }, [applyOffset, clamp]);

  useEffect(() => {
    const onResize = () => applyOffset(clamp(offsetRef.current));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [applyOffset, clamp]);

  const save = (nextHidden: boolean, offset: Offset = offsetRef.current) =>
    writePreference({ hidden: nextHidden, x: offset.x, y: offset.y });

  const hide = () => {
    setHidden(true);
    setNotice(false);
    save(true);
  };
  const show = () => {
    setHidden(false);
    save(false);
  };

  const onGripPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { startX: event.clientX, startY: event.clientY, origin: offsetRef.current };
  };
  const onGripPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    applyOffset(
      clamp({
        x: drag.origin.x + event.clientX - drag.startX,
        y: drag.origin.y + event.clientY - drag.startY,
      }),
    );
  };
  const onGripPointerUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    event.currentTarget.releasePointerCapture(event.pointerId);
    save(false);
  };
  const onGripKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    const moves: Record<string, Offset> = {
      ArrowLeft: { x: -STEP, y: 0 },
      ArrowRight: { x: STEP, y: 0 },
      ArrowUp: { x: 0, y: -STEP },
      ArrowDown: { x: 0, y: STEP },
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    const next = clamp({ x: offsetRef.current.x + move.x, y: offsetRef.current.y + move.y });
    applyOffset(next);
    save(false, next);
  };

  if (!enabled) return null;

  if (hidden) {
    return (
      <div className="wa-widget wa-widget-hidden" data-wa-widget="hidden">
        <button
          type="button"
          className="wa-restore"
          onClick={show}
          aria-label="Show the WhatsApp chat button"
        >
          <WhatsAppGlyph /> <span>Chat</span>
        </button>
      </div>
    );
  }

  return (
    <div className="wa-widget" data-wa-widget="visible" ref={rootRef}>
      <div className="wa-controls" role="group" aria-label="WhatsApp button options">
        <button
          type="button"
          className="wa-control wa-grip"
          aria-label="Move the WhatsApp chat button. Drag it, or use the arrow keys."
          onPointerDown={onGripPointerDown}
          onPointerMove={onGripPointerMove}
          onPointerUp={onGripPointerUp}
          onPointerCancel={onGripPointerUp}
          onKeyDown={onGripKeyDown}
        >
          <svg
            viewBox="0 0 24 24"
            width="18"
            height="18"
            aria-hidden="true"
            focusable="false"
            fill="currentColor"
          >
            <circle cx="9" cy="6" r="1.6" />
            <circle cx="15" cy="6" r="1.6" />
            <circle cx="9" cy="12" r="1.6" />
            <circle cx="15" cy="12" r="1.6" />
            <circle cx="9" cy="18" r="1.6" />
            <circle cx="15" cy="18" r="1.6" />
          </svg>
        </button>
        <button
          type="button"
          className="wa-control"
          aria-label="Hide the WhatsApp chat button"
          onClick={hide}
        >
          <svg
            viewBox="0 0 24 24"
            width="18"
            height="18"
            aria-hidden="true"
            focusable="false"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
          >
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>
      {!url && notice ? (
        <div className="wa-popover" id="whatsapp-widget-notice" role="status">
          Our WhatsApp contact is not published yet. Please check back soon.
        </div>
      ) : null}
      <span className="wa-label" aria-hidden="true">
        Chat with us
      </span>
      {url ? (
        <a
          className="wa-main"
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Chat with us on WhatsApp (opens WhatsApp in a new tab or app)"
        >
          <WhatsAppGlyph />
        </a>
      ) : (
        <button
          type="button"
          className="wa-main"
          aria-label="Chat with us on WhatsApp (not available yet)"
          aria-expanded={notice}
          aria-controls="whatsapp-widget-notice"
          onClick={() => setNotice((open) => !open)}
        >
          <WhatsAppGlyph />
        </button>
      )}
    </div>
  );
}
