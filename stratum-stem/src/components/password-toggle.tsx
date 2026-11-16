"use client";

/** Accessible reveal control for one password input; stores no password and never submits a form.
 * @param visible Whether the controlled input currently displays plain text.
 * @param controls ID of the password input controlled by this button.
 * @param label Field name used in the accessible action, such as "password" or "confirm password".
 * @param onToggle Parent callback that changes only the input's visibility state.
 * @returns A keyboard-accessible eye button with the current pressed state.
 */
export function PasswordToggle({
  visible,
  controls,
  label = "password",
  onToggle,
}: {
  visible: boolean;
  controls: string;
  label?: string;
  onToggle: () => void;
}) {
  return (
    <button
      className="password-toggle"
      type="button"
      aria-label={`${visible ? "Hide" : "Show"} ${label}`}
      aria-controls={controls}
      aria-pressed={visible}
      onClick={onToggle}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        aria-hidden="true"
      >
        <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
        <circle cx="12" cy="12" r="3" />
        {visible && <path d="m3 3 18 18" />}
      </svg>
    </button>
  );
}
