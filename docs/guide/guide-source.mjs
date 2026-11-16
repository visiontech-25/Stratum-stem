/**
 * Local guide-source catalogue tooling; it never inspects application environments or contacts a service.
 * `--capture` creates a new generated catalogue without replacing an existing file.
 * `--check` checks fingerprints, every source slot and the optional separate manual semantic review.
 * Exit 0 means reviewed coverage, 1 means invalid/drifted data, and 2 means review is still incomplete.
 * These outcomes never establish application implementation, testing, deployment or legal clearance.
 */
import { createHash } from "node:crypto";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, extname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const directory = dirname(fileURLToPath(import.meta.url));
const workspace = dirname(dirname(directory));
class GuideSourceError extends Error {}
const originalFingerprint = "268a00e58d8ce904c66063d292838acd37b86592c9b4feef7f3b07aa9890fd7d";
const documents = [
  { id: "original", prefix: "O", file: "BUILD_GUIDE.original.md" },
  { id: "revised", prefix: "R", file: "Stratum_Stem_Build_Guide .md" },
];
const catalogueFile = join(directory, "SOURCE_CATALOGUE.json");
const reviewFile = join(directory, "SOURCE_REVIEW.json");
const hash = (value) => createHash("sha256").update(value).digest("hex");
const slotId = (prefix, line) => `${prefix}${String(line).padStart(6, "0")}`;

async function sourceDocument(document) {
  const bytes = await readFile(join(directory, document.file));
  if (bytes.length > 1048576) throw new GuideSourceError("Guide source exceeds the catalogue bound.");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  // Keep the terminal empty slot. Fingerprints cover the original bytes, including line endings.
  const lines = text.split("\n").map((line) => line.endsWith("\r") ? line.slice(0, -1) : line);
  if (lines.length > 4000) throw new GuideSourceError("Guide source exceeds the slot bound.");
  let section = "root", fenced = false;
  const slots = lines.map((line, index) => {
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    const fence = /^\s*(```|~~~)/.test(line);
    if (heading && !fenced) section = slotId(document.prefix, index + 1);
    const kind = !line.trim() ? "blank" : fence ? "structure" : fenced ? "example"
      : heading || /^\s*---\s*$/.test(line) ? "structure"
      : /^\s*[-*]\s+\[[ xX]\]/.test(line) ? "task"
      : /\bDone when\b/.test(line) ? "acceptance" : "content";
    const slot = { id: slotId(document.prefix, index + 1), line: index + 1, section, kind,
      sha256: hash(line), text: line };
    if (fence) fenced = !fenced;
    return slot;
  });
  const result = { id: document.id, file: document.file, sha256: hash(bytes), slots };
  if (document.id === "original" && result.sha256 !== originalFingerprint)
    throw new GuideSourceError("The preserved original fingerprint changed; capture is forbidden.");
  return result;
}

function literalCrosswalk(original, revised) {
  // LCS establishes literal alignment only. Matching prose may have different authority in its new context.
  const width = revised.length + 1, scores = new Uint16Array((original.length + 1) * width);
  for (let left = original.length - 1; left >= 0; left--) {
    for (let right = revised.length - 1; right >= 0; right--) {
      scores[left * width + right] = original[left].text === revised[right].text
        ? 1 + scores[(left + 1) * width + right + 1]
        : Math.max(scores[(left + 1) * width + right], scores[left * width + right + 1]);
    }
  }
  const pairs = []; let left = 0, right = 0;
  while (left < original.length && right < revised.length) {
    if (original[left].text === revised[right].text) { pairs.push([left++, right++]); }
    else if (scores[(left + 1) * width + right] >= scores[left * width + right + 1]) left++;
    else right++;
  }
  const blocks = []; let previousLeft = 0, previousRight = 0;
  function append(firstLeft, lastLeft, firstRight, lastRight, relation) {
    if (firstLeft === lastLeft && firstRight === lastRight) return;
    const prior = blocks.at(-1);
    const oldIds = original.slice(firstLeft, lastLeft).map((slot) => slot.id);
    const newIds = revised.slice(firstRight, lastRight).map((slot) => slot.id);
    if (relation === "same_text" && prior?.relation === relation) {
      prior.original.push(...oldIds); prior.revised.push(...newIds);
    } else blocks.push({ id: `B${String(blocks.length + 1).padStart(6, "0")}`, relation,
      original: oldIds, revised: newIds });
  }
  for (const [matchedLeft, matchedRight] of pairs) {
    append(previousLeft, matchedLeft, previousRight, matchedRight, "different_text");
    append(matchedLeft, matchedLeft + 1, matchedRight, matchedRight + 1, "same_text");
    previousLeft = matchedLeft + 1; previousRight = matchedRight + 1;
  }
  append(previousLeft, original.length, previousRight, revised.length, "different_text");
  return blocks;
}

function exactKeys(value, names) {
  if (!value || Array.isArray(value) || typeof value !== "object"
    || Object.keys(value).length !== names.length || names.some((name) => !Object.hasOwn(value, name)))
    throw new GuideSourceError("Unexpected catalogue or review fields.");
}

async function readJson(file) {
  const bytes = await readFile(file);
  if (bytes.length > 8388608) throw new GuideSourceError("Catalogue or review exceeds the byte bound.");
  return { bytes, value: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) };
}

function checkCatalogue(catalogue, current) {
  exactKeys(catalogue, ["schema", "slotConvention", "documents", "crosswalk"]);
  if (catalogue.schema !== 1 || catalogue.slotConvention !== "split_lf_including_terminal_empty"
    || !Array.isArray(catalogue.documents) || catalogue.documents.length !== 2)
    throw new GuideSourceError("Unsupported source catalogue.");
  for (let index = 0; index < current.length; index++) {
    const retained = catalogue.documents[index], actual = current[index];
    exactKeys(retained, ["id", "file", "sha256", "slots"]);
    if (retained.id !== actual.id || retained.file !== actual.file || retained.sha256 !== actual.sha256
      || JSON.stringify(retained.slots) !== JSON.stringify(actual.slots))
      throw new GuideSourceError("Source drift, omitted slot or changed source classification.");
  }
  if (!Array.isArray(catalogue.crosswalk) || !catalogue.crosswalk.length
    || JSON.stringify(catalogue.crosswalk) !== JSON.stringify(literalCrosswalk(current[0].slots, current[1].slots)))
    throw new GuideSourceError("Literal crosswalk has a gap, overlap, unknown reference or altered alignment.");
}

async function reviewEvidence(records) {
  if (!Array.isArray(records) || records.length > 1000) throw new GuideSourceError("Invalid evidence inventory.");
  const evidence = new Map(), realWorkspace = await realpath(workspace);
  for (const record of records) {
    exactKeys(record, ["id", "stage", "path", "sha256", "reviewReference"]);
    if (!/^EV-[A-Z0-9-]{3,80}$/.test(record.id) || evidence.has(record.id)
      || !["source", "test", "manual", "deployment", "review"].includes(record.stage)
      || typeof record.path !== "string" || record.path.length > 240
      || !/^(?:stratum(?:-stem)?\/(?:src|scripts|contracts|netlify)\/|supabase\/(?:migrations|permissions|bootstrap)\/|docs\/|\.work\/)/.test(record.path)
      || record.path.includes("\\") || record.path.includes(":")
      || record.path.split("/").some((part) => !part || [".", ".."].includes(part) || /^\.env/i.test(part))
      || ![".ts", ".tsx", ".mjs", ".md", ".sql", ".json"].includes(extname(record.path))
      || !/^[a-f0-9]{64}$/.test(record.sha256) || typeof record.reviewReference !== "string"
      || !record.reviewReference.trim() || record.reviewReference.length > 200)
      throw new GuideSourceError("Unknown, duplicate or unsafe evidence reference.");
    const actual = await realpath(join(workspace, record.path));
    // Apply the same namespace and secret-path rules after resolving links, before opening evidence.
    const resolvedPath = relative(realWorkspace, actual).split(sep).join("/");
    if (!actual.startsWith(`${realWorkspace}${sep}`)
      || !/^(?:stratum(?:-stem)?\/(?:src|scripts|contracts|netlify)\/|supabase\/(?:migrations|permissions|bootstrap)\/|docs\/|\.work\/)/.test(resolvedPath)
      || resolvedPath.split("/").some((part) => !part || [".", ".."].includes(part) || /^\.env/i.test(part))
      || ![".ts", ".tsx", ".mjs", ".md", ".sql", ".json"].includes(extname(actual)))
      throw new GuideSourceError("Evidence must remain a nonsecret file inside the workspace.");
    const bytes = await readFile(actual);
    if (bytes.length > 2097152 || hash(bytes) !== record.sha256)
      throw new GuideSourceError("Evidence is over budget or has changed.");
    if (record.stage === "source" && !/^(?:stratum(?:-stem)?\/|supabase\/(?:migrations|permissions|bootstrap)\/|docs\/guide\/guide-source\.mjs$)/.test(resolvedPath))
      throw new GuideSourceError("Documentation alone cannot establish application source.");
    evidence.set(record.id, record);
  }
  return evidence;
}

async function checkReview(review, catalogueBytes, catalogue) {
  exactKeys(review, ["schema", "catalogueSha256", "blocks", "requirements", "evidence", "coverageComplete"]);
  if (review.schema !== 1 || review.catalogueSha256 !== hash(catalogueBytes)
    || !Array.isArray(review.blocks) || !Array.isArray(review.requirements) || typeof review.coverageComplete !== "boolean")
    throw new GuideSourceError("Semantic review is invalid or belongs to a different source revision.");
  const evidence = await reviewEvidence(review.evidence);
  const blocks = new Map(catalogue.crosswalk.map((block) => [block.id, block]));
  const reviewedBlocks = new Set(); let pending = 0;
  for (const record of review.blocks) {
    exactKeys(record, ["id", "disposition", "rationale", "reviewReference"]);
    const block = blocks.get(record.id);
    if (!block || reviewedBlocks.has(record.id) || !["unchanged", "superseded", "added", "removed", "pending"].includes(record.disposition)
      || typeof record.rationale !== "string" || record.rationale.trim().length < 10 || record.rationale.length > 2000
      || typeof record.reviewReference !== "string" || record.reviewReference.length > 200)
      throw new GuideSourceError("Unknown, duplicate or unsupported semantic mapping.");
    if (record.disposition === "unchanged" && block.relation !== "same_text"
      || record.disposition === "added" && block.original.length
      || record.disposition === "removed" && block.revised.length)
      throw new GuideSourceError("Semantic disposition contradicts its source block.");
    if (record.disposition === "pending" || !record.reviewReference.trim()) pending++;
    reviewedBlocks.add(record.id);
  }
  pending += blocks.size - reviewedBlocks.size;
  // Every nonstructural source slot must be reviewed, including examples, prose, tables and Later obligations.
  const requiredSlots = new Map(catalogue.documents.flatMap((document) => document.slots)
    .filter((slot) => !["blank", "structure"].includes(slot.kind)).map((slot) => [slot.id, slot]));
  const reviewedSlots = new Set();
  for (const record of review.requirements) {
    exactKeys(record, ["id", "slot", "applicability", "summary", "reviewReference", "implementation", "evidenceReferences", "blocker"]);
    if (!/^REQ-[A-Z0-9-]{3,80}$/.test(record.id) || !requiredSlots.has(record.slot) || reviewedSlots.has(record.slot)
      || !["required", "later", "external", "not_applicable", "context", "pending"].includes(record.applicability)
      || !["unassessed", "not_authored", "authored_unverified", "verified", "not_applicable"].includes(record.implementation)
      || typeof record.summary !== "string" || record.summary.trim().length < 10 || record.summary.length > 2000
      || typeof record.reviewReference !== "string" || record.reviewReference.length > 200
      || typeof record.blocker !== "string" || record.blocker.length > 2000
      || !Array.isArray(record.evidenceReferences) || record.evidenceReferences.length > 20
      || record.evidenceReferences.some((reference) => typeof reference !== "string" || !evidence.has(reference)))
      throw new GuideSourceError("Unknown, overlapping or incomplete requirement record.");
    const stages = new Set(record.evidenceReferences.map((reference) => evidence.get(reference).stage));
    if (["authored_unverified", "verified"].includes(record.implementation)
      && (!stages.has("source") || !record.reviewReference.trim())
      || record.implementation === "verified" && !stages.has("test")
      || record.implementation === "not_applicable" && record.applicability !== "not_applicable"
      || record.applicability === "not_applicable" && !record.reviewReference.trim()
      || ["task", "acceptance"].includes(requiredSlots.get(record.slot).kind) && record.applicability === "context"
      || record.implementation === "not_authored" && record.applicability === "required" && !record.blocker.trim())
      throw new GuideSourceError("Unsupported implementation, omitted task or nonapplicability claim.");
    if (record.applicability === "pending" || record.implementation === "unassessed" || !record.reviewReference.trim()) pending++;
    reviewedSlots.add(record.slot);
  }
  if (new Set(review.requirements.map((record) => record.id)).size !== review.requirements.length)
    throw new GuideSourceError("Duplicate stable requirement ID.");
  pending += requiredSlots.size - reviewedSlots.size;
  if (review.coverageComplete && pending) throw new GuideSourceError("Coverage-complete claim omits unfinished semantic review.");
  return pending || !review.coverageComplete ? 2 : 0;
}

async function main() {
  const arguments_ = process.argv.slice(2);
  if (arguments_.length !== 1 || !["--capture", "--prepare-review", "--check"].includes(arguments_[0]))
    throw new GuideSourceError("Use exactly --capture, --prepare-review or --check; arbitrary paths are not accepted.");
  const current = await Promise.all(documents.map(sourceDocument));
  if (arguments_[0] === "--capture") {
    const catalogue = { schema: 1, slotConvention: "split_lf_including_terminal_empty", documents: current,
      crosswalk: literalCrosswalk(current[0].slots, current[1].slots) };
    await writeFile(catalogueFile, `${JSON.stringify(catalogue, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
    process.stdout.write(`Captured ${current[0].slots.length} original and ${current[1].slots.length} revised slots. Semantic review is incomplete; no completion claim.\n`);
    return;
  }
  const retained = await readJson(catalogueFile); checkCatalogue(retained.value, current);
  if (arguments_[0] === "--prepare-review") {
    // A complete pending inventory is a review worklist, never evidence of semantic/application completion.
    const review = { schema: 1, catalogueSha256: hash(retained.bytes),
      blocks: retained.value.crosswalk.map(block => ({ id: block.id, disposition: "pending",
        rationale: "Literal alignment requires independent review of meaning, scope and authority.", reviewReference: "" })),
      requirements: retained.value.documents.flatMap(document => document.slots)
        .filter(slot => !["blank", "structure"].includes(slot.kind)).map(slot => ({ id: `REQ-${slot.id}`, slot: slot.id,
          applicability: "pending", summary: `Source ${slot.id} requires an explicit semantic and implementation assessment.`,
          reviewReference: "", implementation: "unassessed", evidenceReferences: [],
          blocker: "Pending review; source and execution evidence have not been assigned to this requirement." })),
      evidence: [], coverageComplete: false };
    await writeFile(reviewFile, `${JSON.stringify(review, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
    process.stdout.write(`Prepared ${review.requirements.length} pending requirements. No requirement or application is marked complete.\n`);
    return;
  }
  let review;
  try { review = await readJson(reviewFile); }
  catch (error) {
    if (error?.code !== "ENOENT") throw error;
    process.stdout.write("Source integrity checked; separate semantic review is missing. Coverage remains incomplete.\n");
    process.exitCode = 2; return;
  }
  const outcome = await checkReview(review.value, retained.bytes, retained.value);
  process.stdout.write(outcome === 0 ? "Source and reviewed semantic coverage checked; application evidence remains separate.\n"
    : "Source integrity checked; semantic review remains incomplete.\n");
  process.exitCode = outcome;
}

main().catch((error) => {
  // Source text, reviewer notes and filesystem errors must not become diagnostic payloads.
  const message = error instanceof GuideSourceError ? error.message : error?.code === "EEXIST"
    ? "Catalogue or review already exists; preserve both before preparing a new revision."
    : error?.code === "ENOENT" ? "A required source, catalogue or evidence file is missing."
    : "A source read, decode, JSON parse or catalogue write failed.";
  process.stderr.write(`Guide catalogue operation failed: ${message}\n`);
  process.exitCode = 1;
});
