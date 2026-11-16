"use client";
import { useState, type FormEvent } from "react";
import { bookingNoticeDraft, composeBookingNotice } from "@/lib/booking-notice-draft";

/** Local unsent coordination text for an already-selected inquiry; never reserves or confirms a slot.
 * @param disabled Blocks edits while the parent has pending/unknown/redacted work.
 * @param onDraft Replaces only local reply text. The parent retains exact-version own-TOTP storage and separate sending.
 * @remarks Parent keys this component by retained inquiry ID/version so changing records discards facts.
 */
export function BookingNoticeComposer({
  disabled,
  onDraft,
}: {
  disabled: boolean;
  onDraft: (text: string) => void;
}) {
  const [message, setMessage] = useState("No coordination notice prepared.");
  function compose(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || document.visibilityState !== "visible") return;
    const form = event.currentTarget;
    try {
      const data = bookingNoticeDraft.parse(Object.fromEntries(new FormData(form)));
      onDraft(composeBookingNotice(data));
      form.reset();
      setMessage(
        "Unsent reply draft prepared. Review it, store with fresh own TOTP, then authorize sending separately.",
      );
    } catch {
      setMessage(
        "Supply bounded facts, a valid IANA time zone and explicit-offset start/end within 24 hours. No draft was accepted.",
      );
    }
  }
  return (
    <details>
      <summary>Prepare a session/visit proposal or cancellation notice</summary>
      <p>
        There is no authoritative internal calendar/conflict source. Confirmation is unavailable. A
        proposal does not reserve capacity; a cancellation notice does not change external provider
        records. Supply real operator, venue and safety facts, not private review codes.
      </p>
      <form onSubmit={compose}>
        <fieldset disabled={disabled}>
          <legend>Unsent coordination facts</legend>
          <label>
            Notice
            <select name="stage">
              <option value="proposal">Unconfirmed proposal</option>
              <option value="cancellation">Cancellation notice</option>
            </select>
          </label>
          <label>
            Start (ISO timestamp with offset)
            <input name="startsAt" required maxLength={64} autoComplete="off" />
          </label>
          <label>
            End (ISO timestamp with offset)
            <input name="endsAt" required maxLength={64} autoComplete="off" />
          </label>
          <label>
            IANA time zone
            <input name="timezone" required maxLength={80} autoComplete="off" />
          </label>
          <label>
            Responsible operator (recipient-safe)
            <input name="operator" required maxLength={160} autoComplete="off" />
          </label>
          <label>
            Reviewed venue or online mode
            <input name="venue" required maxLength={300} autoComplete="off" />
          </label>
          <label>
            Preparation
            <input name="preparation" required maxLength={500} autoComplete="off" />
          </label>
          <label>
            Safety and accompaniment requirements
            <input name="safety" required maxLength={500} autoComplete="off" />
          </label>
          <button type="submit">Prepare local reply — no record or sending</button>
        </fieldset>
      </form>
      <p role="status">{message}</p>
    </details>
  );
}
