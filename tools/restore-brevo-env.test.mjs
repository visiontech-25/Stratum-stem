import assert from "node:assert/strict";
import { test } from "node:test";
import { parseEnv } from "node:util";
import { restoreBrevoApiFields } from "./restore-brevo-env.mjs";

const template =
  "BILLING_SENDER_EMAIL=\nINQUIRY_SENDER_EMAIL=\nINVITATION_SENDER_EMAIL=\n";

test("adds only missing blank keys and preserves multiline private values, notes and disabled reviews", () => {
  const privateAssignment =
    "OTHER_SECRET='synthetic value\nwith another line' # keep this note\n";
  const original =
    privateAssignment + "BILLING_DELIVERY_REVIEWED=false\n" + template;
  const restored = restoreBrevoApiFields(original);
  assert.ok(restored.startsWith(privateAssignment));
  const before = parseEnv(original),
    after = parseEnv(restored);
  for (const name of Object.keys(before))
    assert.equal(after[name], before[name]);
  assert.deepEqual(
    Object.keys(after).filter((name) => name.endsWith("_BREVO_API_KEY")),
    [
      "BILLING_BREVO_API_KEY",
      "INQUIRY_BREVO_API_KEY",
      "INVITATION_BREVO_API_KEY",
    ],
  );
  assert.ok(
    Object.entries(after)
      .filter(([name]) => name.endsWith("_BREVO_API_KEY"))
      .every(([, value]) => value === ""),
  );
  assert.equal(restoreBrevoApiFields(restored), restored);
});

test("preserves existing credentials verbatim and keeps CRLF endings", () => {
  const original = (
    "BILLING_BREVO_API_KEY='synthetic-existing-key' # retained\n" + template
  ).replaceAll("\n", "\r\n");
  const restored = restoreBrevoApiFields(original);
  assert.ok(
    restored.startsWith(
      "BILLING_BREVO_API_KEY='synthetic-existing-key' # retained\r\n",
    ),
  );
  assert.ok(!restored.replaceAll("\r\n", "").includes("\n"));
});

test("refuses missing/duplicate anchors and duplicates inside multiline values", () => {
  assert.throws(
    () =>
      restoreBrevoApiFields(
        "INQUIRY_SENDER_EMAIL=\nINVITATION_SENDER_EMAIL=\n",
      ),
    /BILLING_SENDER_EMAIL/,
  );
  assert.throws(
    () => restoreBrevoApiFields(template + "BILLING_SENDER_EMAIL=\n"),
    /ambiguous/,
  );
  assert.throws(
    () =>
      restoreBrevoApiFields(
        "OTHER_SECRET='synthetic\nBILLING_SENDER_EMAIL=synthetic'\n" + template,
      ),
    /ambiguous/,
  );
  assert.throws(
    () =>
      restoreBrevoApiFields(
        "BILLING_BREVO_API_KEY=synthetic\nBILLING_BREVO_API_KEY=synthetic2\n" +
          template,
      ),
    /Ambiguous/,
  );
});
