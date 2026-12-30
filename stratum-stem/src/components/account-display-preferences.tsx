"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

type ReadingTheme = "light" | "dark";
type ReadingTextSize = "standard" | "large";

const THEME_KEY = "stratum-display-theme";
const TEXT_KEY = "stratum-display-text";
const EVENT_NAME = "stratum-display-pref-change";

function subscribe(callback: () => void) {
  window.addEventListener("storage", callback);
  window.addEventListener(EVENT_NAME, callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener(EVENT_NAME, callback);
  };
}

function readTheme(): ReadingTheme {
  try {
    return localStorage.getItem(THEME_KEY) === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

function readTextSize(): ReadingTextSize {
  try {
    return localStorage.getItem(TEXT_KEY) === "large" ? "large" : "standard";
  } catch {
    return "standard";
  }
}

/** Local browser-only reading preferences (theme & text comfort). Never sends data or changes account permissions. */
export function AccountDisplayPreferences() {
  const theme = useSyncExternalStore(subscribe, readTheme, () => "light");
  const textSize = useSyncExternalStore(subscribe, readTextSize, () => "standard");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.textSize = textSize;
  }, [theme, textSize]);

  function applyTheme(next: ReadingTheme) {
    try {
      localStorage.setItem(THEME_KEY, next);
      window.dispatchEvent(new Event(EVENT_NAME));
    } catch {
      /* Ignore storage errors. */
    }
    document.documentElement.dataset.theme = next;
    setNotice(`Display theme updated to ${next === "dark" ? "Dark" : "Light"} for this browser.`);
  }

  function applyTextSize(next: ReadingTextSize) {
    try {
      localStorage.setItem(TEXT_KEY, next);
      window.dispatchEvent(new Event(EVENT_NAME));
    } catch {
      /* Ignore storage errors. */
    }
    document.documentElement.dataset.textSize = next;
    setNotice(`Reading size set to ${next === "large" ? "Larger" : "Standard"} for this browser.`);
  }

  function resetPreferences() {
    applyTheme("light");
    applyTextSize("standard");
    setNotice("Display preferences reset to defaults.");
  }

  return (
    <div className="settings-pref-card">
      <div className="settings-pref-row">
        <div>
          <strong>Appearance</strong>
          <p className="small-note">Choose a light or dark reading surface on this device.</p>
        </div>
        <div className="segmented-control" role="group" aria-label="Display theme">
          <button
            type="button"
            className={`segmented-btn${theme === "light" ? " is-active" : ""}`}
            aria-pressed={theme === "light"}
            onClick={() => applyTheme("light")}
          >
            Light
          </button>
          <button
            type="button"
            className={`segmented-btn${theme === "dark" ? " is-active" : ""}`}
            aria-pressed={theme === "dark"}
            onClick={() => applyTheme("dark")}
          >
            Dark
          </button>
        </div>
      </div>
      <div className="settings-pref-row">
        <div>
          <strong>Reading size</strong>
          <p className="small-note">Slightly enlarge body text across pages for easier scanning.</p>
        </div>
        <div className="segmented-control" role="group" aria-label="Reading text size">
          <button
            type="button"
            className={`segmented-btn${textSize === "standard" ? " is-active" : ""}`}
            aria-pressed={textSize === "standard"}
            onClick={() => applyTextSize("standard")}
          >
            Standard
          </button>
          <button
            type="button"
            className={`segmented-btn${textSize === "large" ? " is-active" : ""}`}
            aria-pressed={textSize === "large"}
            onClick={() => applyTextSize("large")}
          >
            Larger
          </button>
        </div>
      </div>
      <div className="settings-pref-footer">
        <button
          type="button"
          className="button button-small button-outline"
          onClick={resetPreferences}
        >
          Reset defaults
        </button>
        {notice && (
          <p className="small-note" role="status">
            {notice}
          </p>
        )}
      </div>
    </div>
  );
}
