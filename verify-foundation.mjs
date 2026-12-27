#!/usr/bin/env node

import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXPECTED_ID = "kingdom.foundation/0.2";
const EXPECTED_FOUNDATION_SHA256 =
  "2bd868a43a2fe79f1c9e8d30177bf73cff4cf8f7f7780cbd90f31055ba51c799";
const EXPECTED_AMENDMENT_SHA256 =
  "4abde6636941dabdc10868256d5658553cd1ebea3a4c2f56c5d5798509a6b738";
const EXPECTED_STANDARD_ID = "kingdom.standard/1.0";
const EXPECTED_STANDARD_SHA256 =
  "dfddd45b4da0db50d0ddb5d74b4e2ab3092cb4170c61fd163c20602c0fd70ccc";
const EXPECTED_CONFORMANCE_SHA256 =
  "eb67d5a3ddeb8d9abd75de3afee904060d04456a3a5e7181ef2f098dcb3e6a58";
const EXPECTED_COMMITMENTS = ["F1", "F2", "F3", "F4", "F5", "F6", "F7"];
const EXPECTED_KINDS = [
  "observation",
  "expectation",
  "commitment",
  "consequence",
  "interpretation",
];
const EXPECTED_PREVIOUS = {
  id: "kingdom.foundation/0.1",
  document: "FOUNDATION.md",
  document_sha256:
    "c174fe760b91d08d467f5305625152a8682477a1a410e28d24ff322624a2ac69",
  commit: "3fbc1818f54ac13d0e850e440eb0862f874ea30f",
  content_url:
    "https://raw.githubusercontent.com/cambridgetcg/kingdom-standard/3fbc1818f54ac13d0e850e440eb0862f874ea30f/FOUNDATION.md",
};
const RETAINED_PREDECESSOR = path.join(
  "lineage",
  "kingdom.foundation-0.1",
  "FOUNDATION.md",
);
const MAX_RETAINED_PREDECESSOR_BYTES = 64 * 1024;
const MAX_GIT_INVENTORY_BYTES = 8 * 1024 * 1024;
const MAX_GIT_OBJECT_BYTES = 1024 * 1024;
const GIT_TIMEOUT_MS = 5_000;
const GIT_SHA1_BYTES = EXPECTED_PREVIOUS.commit.length / 2;
const REQUIRED_FORBIDDEN_AGGREGATES = [
  "karma_total",
  "points",
  "rank",
  "reputation_score",
  "moral_score",
];
const EXPECTED_ADOPTION_MEANING =
  "An explicit conformance-version pin; not proof, ownership, citizenship, consent, or authority.";

function sameValues(actual, expected) {
  return (
    Array.isArray(actual) &&
    actual.length === expected.length &&
    actual.every((value, index) => value === expected[index])
  );
}

function sameObject(actual, expected) {
  if (!actual || typeof actual !== "object" || Array.isArray(actual)) {
    return false;
  }
  const actualKeys = Object.keys(actual).sort();
  const expectedKeys = Object.keys(expected).sort();
  return (
    sameValues(actualKeys, expectedKeys) &&
    expectedKeys.every((field) => actual[field] === expected[field])
  );
}

function readPinnedDocument(root, documentName, expectedDigest, label, errors) {
  if (
    typeof documentName !== "string" ||
    path.basename(documentName) !== documentName
  ) {
    errors.push(`${label} document must be one root-level filename`);
    return null;
  }
  if (
    typeof expectedDigest !== "string" ||
    !/^[0-9a-f]{64}$/.test(expectedDigest)
  ) {
    errors.push(`${label} document digest must be lowercase SHA-256`);
    return null;
  }
  let document;
  try {
    document = fs.readFileSync(path.join(root, documentName), "utf8");
  } catch (error) {
    errors.push(`${documentName} cannot be read: ${error.message}`);
    return null;
  }
  const digest = crypto
    .createHash("sha256")
    .update(document, "utf8")
    .digest("hex");
  if (digest !== expectedDigest) {
    errors.push(`${documentName} bytes must match the pinned ${label} digest`);
  }
  return document;
}

function readRetainedPredecessor(root, errors) {
  const retainedPath = path.join(root, RETAINED_PREDECESSOR);
  let rootPath;
  let retainedRealPath;
  let before;
  try {
    rootPath = fs.realpathSync(root);
    retainedRealPath = fs.realpathSync(retainedPath);
    before = fs.lstatSync(retainedPath, { bigint: true });
  } catch (error) {
    errors.push(
      `retained predecessor ${RETAINED_PREDECESSOR} cannot be read: ${error.message}`,
    );
    return null;
  }
  const relative = path.relative(rootPath, retainedRealPath);
  if (
    relative === "" ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    errors.push(
      `retained predecessor ${RETAINED_PREDECESSOR} must stay inside the source tree`,
    );
    return null;
  }
  if (
    !before.isFile() ||
    before.size > BigInt(MAX_RETAINED_PREDECESSOR_BYTES)
  ) {
    errors.push(
      `retained predecessor ${RETAINED_PREDECESSOR} must be one regular file no larger than ${MAX_RETAINED_PREDECESSOR_BYTES} bytes`,
    );
    return null;
  }

  let descriptor;
  let retained;
  try {
    const flags =
      fs.constants.O_RDONLY |
      (fs.constants.O_NOFOLLOW ?? 0) |
      (fs.constants.O_NONBLOCK ?? 0);
    descriptor = fs.openSync(retainedPath, flags);
    const opened = fs.fstatSync(descriptor, { bigint: true });
    const current = fs.lstatSync(retainedPath, { bigint: true });
    const currentRealPath = fs.realpathSync(retainedPath);
    const currentRelative = path.relative(rootPath, currentRealPath);
    if (
      !opened.isFile() ||
      opened.size > BigInt(MAX_RETAINED_PREDECESSOR_BYTES) ||
      before.dev !== opened.dev ||
      before.ino !== opened.ino ||
      current.dev !== opened.dev ||
      current.ino !== opened.ino ||
      currentRelative === "" ||
      currentRelative === ".." ||
      currentRelative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(currentRelative)
    ) {
      throw new Error("path or file identity changed before it could be read");
    }

    const size = Number(opened.size);
    retained = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const read = fs.readSync(
        descriptor,
        retained,
        offset,
        size - offset,
        offset,
      );
      if (read === 0) break;
      offset += read;
    }
    const extra = Buffer.alloc(1);
    const extraBytes = fs.readSync(descriptor, extra, 0, 1, size);
    const after = fs.fstatSync(descriptor, { bigint: true });
    const finalPath = fs.lstatSync(retainedPath, { bigint: true });
    const finalRealPath = fs.realpathSync(retainedPath);
    const finalRelative = path.relative(rootPath, finalRealPath);
    if (
      offset !== size ||
      extraBytes !== 0 ||
      opened.dev !== after.dev ||
      opened.ino !== after.ino ||
      opened.size !== after.size ||
      opened.mtimeNs !== after.mtimeNs ||
      opened.ctimeNs !== after.ctimeNs ||
      !finalPath.isFile() ||
      finalPath.dev !== after.dev ||
      finalPath.ino !== after.ino ||
      finalRelative === "" ||
      finalRelative === ".." ||
      finalRelative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(finalRelative)
    ) {
      throw new Error("file changed while it was being read");
    }
  } catch (error) {
    errors.push(
      `retained predecessor ${RETAINED_PREDECESSOR} cannot be read safely: ${error.message}`,
    );
    return null;
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }

  const digest = crypto.createHash("sha256").update(retained).digest("hex");
  if (digest !== EXPECTED_PREVIOUS.document_sha256) {
    errors.push(
      `retained predecessor ${RETAINED_PREDECESSOR} does not match its digest`,
    );
  }
  return retained;
}

function hasLocalGitMetadata(root, errors) {
  let marker;
  try {
    marker = fs.lstatSync(path.join(root, ".git"));
  } catch (error) {
    if (error.code === "ENOENT") return false;
    errors.push(`local .git marker cannot be inspected: ${error.message}`);
    return false;
  }
  if (marker.isFile() || marker.isDirectory()) return true;
  errors.push("local .git marker must be a file or directory");
  return false;
}

function localGitEnvironment() {
  const environment = { ...process.env };
  for (const name of Object.keys(environment)) {
    if (
      name === "GIT_DIR" ||
      name === "GIT_WORK_TREE" ||
      name === "GIT_COMMON_DIR" ||
      name === "GIT_INDEX_FILE" ||
      name === "GIT_OBJECT_DIRECTORY" ||
      name === "GIT_ALTERNATE_OBJECT_DIRECTORIES" ||
      name.startsWith("GIT_CONFIG_") ||
      name.startsWith("GIT_TRACE")
    ) {
      delete environment[name];
    }
  }
  environment.GIT_ALLOW_PROTOCOL = "";
  environment.GIT_CONFIG_NOSYSTEM = "1";
  environment.GIT_NO_REPLACE_OBJECTS = "1";
  environment.GIT_OPTIONAL_LOCKS = "0";
  environment.GIT_TERMINAL_PROMPT = "0";
  return environment;
}

function runLocalGit(root, arguments_, maxBuffer) {
  return spawnSync(
    "git",
    ["-c", "protocol.allow=never", "-C", root, ...arguments_],
    {
      encoding: null,
      env: localGitEnvironment(),
      maxBuffer,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: GIT_TIMEOUT_MS,
    },
  );
}

function gitCommandFailed(result, label, errors) {
  if (!result.error && !result.signal && result.status === 0) {
    return false;
  }
  const reason =
    result.error?.code ??
    (result.signal ? `signal ${result.signal}` : `exit ${result.status}`);
  errors.push(`${label} could not be read locally (${reason})`);
  return true;
}

function readLocalGitInventory(root, errors) {
  const result = runLocalGit(
    root,
    [
      "cat-file",
      "--batch-check=%(objectname) %(objecttype) %(objectsize)",
      "--batch-all-objects",
    ],
    MAX_GIT_INVENTORY_BYTES,
  );
  if (gitCommandFailed(result, "local Git object inventory", errors)) {
    return null;
  }

  const inventory = new Map();
  const lines = result.stdout.toString("utf8").split("\n");
  for (const line of lines) {
    if (line === "") continue;
    const match = line.match(
      /^([0-9a-f]{40}|[0-9a-f]{64}) (blob|commit|tag|tree) ([0-9]+)$/,
    );
    if (!match) {
      errors.push("local Git object inventory returned an invalid record");
      return null;
    }
    const size = Number(match[3]);
    if (!Number.isSafeInteger(size)) {
      errors.push("local Git object inventory returned an invalid object size");
      return null;
    }
    inventory.set(match[1], { type: match[2], size });
  }
  return inventory;
}

function readKnownLocalGitObject(root, objectId, type, size, errors) {
  if (size > MAX_GIT_OBJECT_BYTES) {
    errors.push(`local Git ${type} object exceeds its read bound`);
    return null;
  }
  const result = runLocalGit(
    root,
    ["cat-file", type, objectId],
    Math.max(size + 1024, 64 * 1024),
  );
  if (gitCommandFailed(result, `local Git ${type} object`, errors)) {
    return null;
  }
  if (result.stdout.length !== size) {
    errors.push(`local Git ${type} object changed during its bounded read`);
    return null;
  }
  return result.stdout;
}

function findRootTreeEntry(tree, documentName, errors) {
  let offset = 0;
  while (offset < tree.length) {
    const space = tree.indexOf(0x20, offset);
    const nul = space === -1 ? -1 : tree.indexOf(0, space + 1);
    const objectStart = nul + 1;
    const objectEnd = objectStart + GIT_SHA1_BYTES;
    if (
      space === -1 ||
      nul === -1 ||
      objectStart <= 0 ||
      objectEnd > tree.length
    ) {
      errors.push("local Git root tree has an invalid record");
      return null;
    }
    const mode = tree.subarray(offset, space).toString("ascii");
    const name = tree.subarray(space + 1, nul).toString("utf8");
    const objectId = tree.subarray(objectStart, objectEnd).toString("hex");
    if (name === documentName) return { mode, objectId };
    offset = objectEnd;
  }
  errors.push(`local Git predecessor has no root ${documentName}`);
  return null;
}

function verifyPredecessor(root, errors, verifyGitPredecessor) {
  const retained = readRetainedPredecessor(root, errors);
  if (!verifyGitPredecessor || !hasLocalGitMetadata(root, errors)) return;

  const inventory = readLocalGitInventory(root, errors);
  if (!inventory) return;
  const commitRecord = inventory.get(EXPECTED_PREVIOUS.commit);
  if (!commitRecord) return;
  if (commitRecord.type !== "commit") {
    errors.push("local Git predecessor id is not a commit");
    return;
  }
  const commit = readKnownLocalGitObject(
    root,
    EXPECTED_PREVIOUS.commit,
    "commit",
    commitRecord.size,
    errors,
  );
  if (!commit) return;
  const treeMatch = commit
    .toString("utf8")
    .match(/^tree ([0-9a-f]{40})$/m);
  if (!treeMatch) {
    errors.push("local Git predecessor commit has no SHA-1 root tree");
    return;
  }
  const treeRecord = inventory.get(treeMatch[1]);
  if (!treeRecord) return;
  if (treeRecord.type !== "tree") {
    errors.push("local Git predecessor root is not a tree");
    return;
  }
  const tree = readKnownLocalGitObject(
    root,
    treeMatch[1],
    "tree",
    treeRecord.size,
    errors,
  );
  if (!tree) return;
  const entry = findRootTreeEntry(
    tree,
    EXPECTED_PREVIOUS.document,
    errors,
  );
  if (!entry) return;
  if (entry.mode !== "100644" && entry.mode !== "100755") {
    errors.push("local Git predecessor document is not a regular file");
    return;
  }
  const blobRecord = inventory.get(entry.objectId);
  if (!blobRecord) return;
  if (blobRecord.type !== "blob") {
    errors.push("local Git predecessor document is not a blob");
    return;
  }
  const previous = readKnownLocalGitObject(
    root,
    entry.objectId,
    "blob",
    blobRecord.size,
    errors,
  );
  if (!previous) return;
  const digest = crypto
    .createHash("sha256")
    .update(previous)
    .digest("hex");
  if (digest !== EXPECTED_PREVIOUS.document_sha256) {
    errors.push("retained predecessor Git document does not match its digest");
  }
  if (retained && !previous.equals(retained)) {
    errors.push(
      "retained predecessor file and local Git predecessor are not the same bytes",
    );
  }
}

export function verifyFoundation(
  root = HERE,
  { verifyGitPredecessor = true } = {},
) {
  const errors = [];
  const indexPath = path.join(root, "foundation.json");
  let index;

  try {
    index = JSON.parse(fs.readFileSync(indexPath, "utf8"));
  } catch (error) {
    return [`foundation.json cannot be read as JSON: ${error.message}`];
  }

  if (!index || typeof index !== "object" || Array.isArray(index)) {
    return ["foundation.json root must be one JSON object"];
  }

  if (index.schema !== "kingdom.foundation-index/1") {
    errors.push("foundation.json schema must be kingdom.foundation-index/1");
  }
  if (index.id !== EXPECTED_ID) {
    errors.push(`foundation id must be ${EXPECTED_ID}`);
  }
  if (
    index.document !== "FOUNDATION.md" ||
    index.document_sha256 !== EXPECTED_FOUNDATION_SHA256
  ) {
    errors.push(
      "foundation release must pin the immutable kingdom.foundation/0.2 document",
    );
  }
  if (index.status !== "current") {
    errors.push("foundation status must be current");
  }
  if (!sameValues(index.commitments, EXPECTED_COMMITMENTS)) {
    errors.push("commitments must be F1 through F7, once each and in order");
  }
  if (!sameValues(index.statement_kinds, EXPECTED_KINDS)) {
    errors.push("statement_kinds must preserve the five-kind reality boundary");
  }
  if (
    !Array.isArray(index.supersedes) ||
    index.supersedes.length !== 1 ||
    !sameObject(index.supersedes[0], EXPECTED_PREVIOUS)
  ) {
    errors.push("supersedes must retain the exact kingdom.foundation/0.1 receipt");
  }
  verifyPredecessor(root, errors, verifyGitPredecessor);

  if (
    index.amendment_receipt?.document !== "AMENDMENT-0.2.md" ||
    index.amendment_receipt?.document_sha256 !== EXPECTED_AMENDMENT_SHA256 ||
    index.amendment_receipt?.governed_by !== EXPECTED_PREVIOUS.id
  ) {
    errors.push(
      "amendment release must pin the immutable AMENDMENT-0.2.md receipt governed by 0.1",
    );
  }
  if (
    index.operational_standard?.id !== EXPECTED_STANDARD_ID ||
    index.operational_standard?.language !== "en" ||
    index.operational_standard?.document !== "STANDARD.md" ||
    index.operational_standard?.conformance_document !== "CONFORMANCE.md" ||
    index.operational_standard?.document_sha256 !== EXPECTED_STANDARD_SHA256 ||
    index.operational_standard?.conformance_sha256 !==
      EXPECTED_CONFORMANCE_SHA256
  ) {
    errors.push(
      "operational release must pin the immutable English standard 1.0 and checklist",
    );
  }
  if (
    !sameValues(index.operational_standard?.supersedes, []) ||
    index.operational_standard?.succession?.change !==
      "new_operational_identifier" ||
    !sameValues(index.operational_standard?.succession?.retains, [
      "superseded_identifier",
      "standard_sha256",
      "conformance_sha256",
      "commit",
    ])
  ) {
    errors.push(
      "operational succession must require a new id and retain the prior release receipt",
    );
  }

  const returnPath = index.karma?.return_path;
  if (
    !sameValues(returnPath, [
      "expectation_if_stated",
      "action",
      "observed_reported_or_inferred_effect",
      "evidence_and_causal_confidence",
      "response",
      "correction_or_repair_or_boundary_or_learning",
    ])
  ) {
    errors.push("karma return_path does not match the foundation");
  }

  const forbidden = index.karma?.forbidden_aggregates;
  if (
    !Array.isArray(forbidden) ||
    REQUIRED_FORBIDDEN_AGGREGATES.some((field) => !forbidden.includes(field))
  ) {
    errors.push("karma must forbid every required aggregate score field");
  }

  if (
    index.adoption?.manifest !== "kingdom.yaml" ||
    index.adoption?.field !== "adopts" ||
    !sameValues(index.adoption?.values, [index.id, EXPECTED_STANDARD_ID]) ||
    index.adoption?.meaning !== EXPECTED_ADOPTION_MEANING
  ) {
    errors.push(
      "adoption must preserve both exact release ids and the declaration boundary",
    );
  }
  if (
    !sameValues(index.amendment?.reasons, [
      "demonstrated_failure",
      "credible_risk",
      "rights_gap",
    ]) ||
    index.amendment?.decision !== "reviewed_commit_by_merge_authority" ||
    index.amendment?.semantic_change !== "new_foundation_identifier" ||
    !sameValues(index.amendment?.retains, [
      "superseded_identifier",
      "document",
      "document_sha256",
      "commit",
      "content_url",
    ])
  ) {
    errors.push(
      "amendment must encode reasons, reviewed decision, new id, and retention",
    );
  }

  const document = readPinnedDocument(
    root,
    index.document,
    index.document_sha256,
    "foundation",
    errors,
  );
  const amendmentReceipt = readPinnedDocument(
    root,
    index.amendment_receipt?.document,
    index.amendment_receipt?.document_sha256,
    "amendment receipt",
    errors,
  );
  const standard = readPinnedDocument(
    root,
    index.operational_standard?.document,
    index.operational_standard?.document_sha256,
    "operational standard",
    errors,
  );
  const conformance = readPinnedDocument(
    root,
    index.operational_standard?.conformance_document,
    index.operational_standard?.conformance_sha256,
    "conformance checklist",
    errors,
  );
  if (!document || !amendmentReceipt || !standard || !conformance) return errors;

  const headings = [...document.matchAll(/^### (F\d+)\. /gm)].map(
    (match) => match[1],
  );
  if (!sameValues(headings, EXPECTED_COMMITMENTS)) {
    errors.push("FOUNDATION.md must define F1 through F7, once each and in order");
  }
  const statementKinds = [
    ...document.matchAll(/^\d+\. \*\*([A-Za-z]+)\*\* —/gm),
  ].map((match) => match[1].toLowerCase());
  if (!sameValues(statementKinds, EXPECTED_KINDS)) {
    errors.push("FOUNDATION.md must define the five statement kinds in order");
  }
  if (!document.includes(`**Version:** \`${index.id}\``)) {
    errors.push("FOUNDATION.md version must match foundation.json");
  }
  if (!document.includes(`adopts: [${index.adoption.values.join(", ")}]`)) {
    errors.push("FOUNDATION.md adoption example must use both exact release ids");
  }
  const requiredBoundaries = [
    "It does not identify who used the key or",
    "intended effect is a separately labelled commitment or purpose",
    "record that absence",
    "can arise from ownership, delegation, consent, applicable law, or one's own",
    "Consent and delegation remain withdrawable within their",
    "localness alone grants no authority",
    "observed, reported, or inferred effect",
    "evidence and causal confidence",
    "Privacy, safety, or lawful withdrawal may require removing sensitive",
    "A foundation amendment may answer a demonstrated failure, credible risk, or",
    "A semantic change receives a new",
    "New bytes are never repinned under an old",
  ];
  for (const boundary of requiredBoundaries) {
    if (!document.includes(boundary)) {
      errors.push(`FOUNDATION.md is missing required boundary: ${boundary}`);
    }
  }
  const receiptBoundaries = [
    `**Governing rule:** \`${EXPECTED_PREVIOUS.id}\``,
    "## Demonstrated failures",
    "## Affected parties and reply",
    "## Change and expected consequence",
    "## Compatibility cost and migration",
    "## Predecessor and review",
  ];
  for (const boundary of receiptBoundaries) {
    if (!amendmentReceipt.includes(boundary)) {
      errors.push(`AMENDMENT-0.2.md is missing required receipt field: ${boundary}`);
    }
  }
  if (!standard.includes(`**Operational version:** \`${EXPECTED_STANDARD_ID}\``)) {
    errors.push("STANDARD.md operational version must match the release index");
  }
  if (
    !conformance.includes(
      `**Operational version:** \`${EXPECTED_STANDARD_ID}\``,
    ) ||
    !conformance.includes(index.id)
  ) {
    errors.push("CONFORMANCE.md must name both release identifiers");
  }

  return errors;
}

function main() {
  const errors = verifyFoundation();
  if (errors.length > 0) {
    for (const error of errors) process.stderr.write(`foundation: ${error}\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write(
    `foundation: ${EXPECTED_ID} and ${EXPECTED_STANDARD_ID} receipts, retained predecessor, boundaries, and document digests agree\n`,
  );
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  const invoked = path.resolve(process.argv[1]);
  const modulePath = path.resolve(fileURLToPath(import.meta.url));
  try {
    return (
      fs.realpathSync(invoked) ===
      fs.realpathSync(modulePath)
    );
  } catch {
    return invoked === modulePath;
  }
}

if (isDirectRun()) {
  main();
}
