import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { RELEASE_FILES, checkContracts, verifyRelease } from "./check-contracts.mjs";

const directory = new URL("../contracts/v0.1.0/", import.meta.url);
const manifest = await readFile(new URL("release.json", directory));
const files = Object.fromEntries(
  await Promise.all(
    RELEASE_FILES.map(async (name) => [name, await readFile(new URL(name, directory))]),
  ),
);

describe("pinned consumer-local contract", () => {
  it("accepts the actual local release without accessing a sibling checkout", async () => {
    expect(await checkContracts(fileURLToPath(new URL("../", import.meta.url)))).toBe("0.1.0");
    expect(verifyRelease(manifest, files)).toBe("0.1.0");
  });

  it("rejects token drift", () => {
    expect(() =>
      verifyRelease(manifest, {
        ...files,
        "tokens.css": Buffer.concat([files["tokens.css"], Buffer.from("\n")]),
      }),
    ).toThrow("Contract drift");
  });

  it("rejects a self-consistent rewritten manifest instead of trusting new hashes", () => {
    const rewritten = JSON.parse(manifest.toString("utf8"));
    rewritten.files["tokens.css"] = "0".repeat(64);
    expect(() => verifyRelease(Buffer.from(JSON.stringify(rewritten)), files)).toThrow(
      "Pinned manifest changed",
    );
  });

  it("rejects missing or extra consumer files", () => {
    expect(() => verifyRelease(manifest, { "tokens.css": files["tokens.css"] })).toThrow(
      "missing or unexpected",
    );
    expect(() => verifyRelease(manifest, { ...files, "private.json": Buffer.from("{}") })).toThrow(
      "missing or unexpected",
    );
  });

  it("keeps all operational capabilities explicitly disabled in M0", () => {
    const foundation = JSON.parse(files["foundation.json"].toString("utf8"));
    for (const name of ["authentication", "payments", "hardware", "analytics", "forms"])
      expect(foundation[name]).toBe("disabled");
  });
});
