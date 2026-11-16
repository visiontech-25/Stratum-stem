"use client";

import { useEffect, useState } from "react";

/** Samples epoch milliseconds for expiry labels and disabled controls once per second.
 * @returns A render-stable display time. Requests must independently check the current clock;
 * this sample never authorizes an operation. The interval stops when the view unmounts.
 */
export function useDisplayClock() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
