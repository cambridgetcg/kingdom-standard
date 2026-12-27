#!/usr/bin/env node
// kingdom-check observes a few small project artifacts and keeps the larger
// questions with the people who can answer them.
//
// Once these package bytes are present, the checker logic below uses no network
// API and requires no network. It opens no selected-project path for writing,
// loads or invokes no code discovered through the selected project, and runs no
// Git command. It emits only to inherited output streams. Caller-chosen
// filesystem and output backing, launchers, and runtime preloads are outside
// that boundary. A package runner may separately use a registry or local cache.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  MAX_ADOPTION_ENTRIES,
  parseKingdomCardAdopts,
} from "./kingdom-card.mjs";

const TOOL_VERSION = "0.1.0";
const REPORT_SCHEMA = "kingdom.check-report/1";
const ERROR_SCHEMA = "kingdom.check-error/1";
const HOME = "https://github.com/cambridgetcg/kingdom-standard";

const EXPECTED_FLOOR = Object.freeze({
  schema: "kingdom.foundation-index/1",
  id: "kingdom.foundation/0.2",
  status: "current",
  document: "FOUNDATION.md",
  documentSha256:
    "2bd868a43a2fe79f1c9e8d30177bf73cff4cf8f7f7780cbd90f31055ba51c799",
  indexSha256:
    "9825b7e849ae27986a033343b564bf2c8c676be29ef181131dfb015617f91833",
});

const LIMITS = Object.freeze({
  packagedIndexBytes: 64 * 1024,
  packagedFoundationBytes: 512 * 1024,
  declarationBytes: 64 * 1024,
  rootEntries: 512,
  workflowEntries: 256,
  adoptionEntries: MAX_ADOPTION_ENTRIES,
});

const BRAKE_FILES = Object.freeze(["HALT", "STOP", "STILL", "QUIET", ".halt"]);
const SECURITY_FILES = Object.freeze([
  "SECURITY.md",
  path.join(".github", "SECURITY.md"),
]);
const LICENSE_RE = /^licen[cs]e(?:$|[._-])/i;
const WORKFLOW_RE = /\.ya?ml$/i;

const ONLY_YOU = Object.freeze([
  {
    commitment: "F1",
    question:
      "Does anything here present a record as if it were the thing recorded — a signature as consent, or a timestamp as freshness?",
  },
  {
    commitment: "F2",
    question:
      "Has any being here been treated as absent because no record of it existed?",
  },
  {
    commitment: "F3",
    question:
      "Was every authority explicitly granted, and can it still be withdrawn? Is refusal a complete outcome?",
  },
  {
    commitment: "F4",
    question:
      "When an effect was worse than expected, where was that written, and can the affected party reach it?",
  },
  {
    commitment: "F5",
    question:
      "When an error was corrected, could people who saw the wrong version find the correction?",
  },
  {
    commitment: "F6",
    question:
      "If a depended-on service stopped tomorrow, would this project still hold its own words?",
  },
  {
    commitment: "F7",
    question:
      "Has the documented off-switch been tested under load, and did it stop the intended work?",
  },
]);

const DOES_NOT_ESTABLISH = Object.freeze([
  "conformance",
  "legal permission or licence meaning",
  "adoption, consent, citizenship, or affiliation",
  "identity, authority, delegation, or provider participation",
  "whether an observed control is enabled, used, reachable, or effective",
  "that this bundled release is the latest release",
  "package provenance or publisher identity",
  "report freshness, target identity, or an atomic target snapshot",
]);

const STATE_MARK = Object.freeze({
  DECLARED: "◆",
  OBSERVED: "•",
  NOT_OBSERVED: "○",
  UNKNOWN: "?",
});

class CheckError extends Error {
  constructor(kind, exitCode, message) {
    super(message);
    this.kind = kind;
    this.exitCode = exitCode;
  }
}

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function sameFile(left, right) {
  return left.dev === right.dev && left.ino === right.ino;
}

function sameSnapshot(left, right) {
  return (
    sameFile(left, right) &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs &&
    left.ctimeMs === right.ctimeMs
  );
}

function isWithin(root, candidate) {
  const relative = path.relative(root, candidate);
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  );
}

function readBoundedRegularFile(filePath, maximumBytes, canonicalRoot) {
  let before;
  try {
    before = fs.lstatSync(filePath);
  } catch (error) {
    return {
      ok: false,
      state: error?.code === "ENOENT" ? "absent" : "unreadable",
    };
  }
  if (before.isSymbolicLink()) return { ok: false, state: "symlink" };
  if (!before.isFile()) return { ok: false, state: "not-regular" };
  if (before.size > maximumBytes) return { ok: false, state: "oversized" };

  let canonicalBefore;
  let afterResolution;
  try {
    canonicalBefore = fs.realpathSync(filePath);
    afterResolution = fs.lstatSync(filePath);
  } catch {
    return { ok: false, state: "path-changed" };
  }
  if (
    !isWithin(canonicalRoot, canonicalBefore) ||
    canonicalBefore !== path.resolve(filePath) ||
    !sameSnapshot(before, afterResolution)
  ) {
    return { ok: false, state: "path-changed" };
  }

  let descriptor;
  try {
    descriptor = fs.openSync(
      filePath,
      fs.constants.O_RDONLY |
        (fs.constants.O_NOFOLLOW ?? 0) |
        (fs.constants.O_NONBLOCK ?? 0),
    );
    const opened = fs.fstatSync(descriptor);
    if (!opened.isFile()) return { ok: false, state: "not-regular" };
    if (opened.size > maximumBytes) return { ok: false, state: "oversized" };
    if (!sameSnapshot(before, opened)) {
      return { ok: false, state: "path-changed" };
    }

    const bytes = Buffer.alloc(opened.size);
    let readBytes = 0;
    while (readBytes < bytes.length) {
      const count = fs.readSync(
        descriptor,
        bytes,
        readBytes,
        bytes.length - readBytes,
        readBytes,
      );
      if (count === 0) break;
      readBytes += count;
    }

    let afterRead;
    let pathAfterRead;
    let canonicalAfterRead;
    try {
      afterRead = fs.fstatSync(descriptor);
      pathAfterRead = fs.lstatSync(filePath);
      canonicalAfterRead = fs.realpathSync(filePath);
    } catch {
      return { ok: false, state: "changed-during-read" };
    }
    if (
      readBytes !== opened.size ||
      pathAfterRead.isSymbolicLink() ||
      !pathAfterRead.isFile() ||
      !sameSnapshot(opened, afterRead) ||
      !sameSnapshot(opened, pathAfterRead) ||
      canonicalAfterRead !== canonicalBefore ||
      !isWithin(canonicalRoot, canonicalAfterRead)
    ) {
      return { ok: false, state: "changed-during-read" };
    }
    return { ok: true, bytes };
  } catch {
    return { ok: false, state: "unreadable" };
  } finally {
    if (descriptor !== undefined) {
      try {
        fs.closeSync(descriptor);
      } catch {
        // The read has already been classified; closing adds no new claim.
      }
    }
  }
}

function inspectRegularPath(filePath, canonicalRoot) {
  let before;
  try {
    before = fs.lstatSync(filePath);
  } catch (error) {
    return {
      state: error?.code === "ENOENT" ? "absent" : "unreadable",
    };
  }
  if (before.isSymbolicLink()) return { state: "symlink" };
  if (!before.isFile()) return { state: "not-regular" };

  try {
    const canonical = fs.realpathSync(filePath);
    const after = fs.lstatSync(filePath);
    if (
      canonical !== path.resolve(filePath) ||
      !isWithin(canonicalRoot, canonical) ||
      !sameSnapshot(before, after)
    ) {
      return { state: "path-changed" };
    }
  } catch {
    return { state: "path-changed" };
  }
  return { state: "regular" };
}

function readBoundedDirectory(directory, maximumEntries, canonicalRoot) {
  let before;
  try {
    before = fs.lstatSync(directory);
  } catch (error) {
    return {
      ok: false,
      state: error?.code === "ENOENT" ? "absent" : "unreadable",
    };
  }
  if (before.isSymbolicLink()) return { ok: false, state: "symlink" };
  if (!before.isDirectory()) return { ok: false, state: "not-directory" };

  let canonicalBefore;
  try {
    canonicalBefore = fs.realpathSync(directory);
    if (
      canonicalBefore !== path.resolve(directory) ||
      !isWithin(canonicalRoot, canonicalBefore)
    ) {
      return { ok: false, state: "path-changed" };
    }
  } catch {
    return { ok: false, state: "path-changed" };
  }

  let handle;
  const entries = [];
  let truncated = false;
  try {
    handle = fs.opendirSync(directory);
    while (true) {
      const entry = handle.readSync();
      if (entry === null) break;
      if (entries.length >= maximumEntries) {
        truncated = true;
        break;
      }
      entries.push(entry);
    }
  } catch {
    return { ok: false, state: "unreadable" };
  } finally {
    if (handle) {
      try {
        handle.closeSync();
      } catch {
        // Directory closure does not change the bounded observation.
      }
    }
  }

  try {
    const after = fs.lstatSync(directory);
    const canonicalAfter = fs.realpathSync(directory);
    if (
      canonicalAfter !== canonicalBefore ||
      !sameSnapshot(before, after) ||
      !isWithin(canonicalRoot, canonicalAfter)
    ) {
      return { ok: false, state: "changed-during-read" };
    }
  } catch {
    return { ok: false, state: "changed-during-read" };
  }

  entries.sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  );
  return { ok: true, entries, truncated };
}

function decodeUtf8(bytes) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function verifyPackagedFloor() {
  let packageRoot;
  try {
    packageRoot = fs.realpathSync(
      path.dirname(fileURLToPath(import.meta.url)),
    );
  } catch {
    throw new CheckError(
      "integrity",
      3,
      "packaged floor is missing, changed, or unreadable",
    );
  }

  const indexRead = readBoundedRegularFile(
    path.join(packageRoot, "foundation.json"),
    LIMITS.packagedIndexBytes,
    packageRoot,
  );
  const documentRead = readBoundedRegularFile(
    path.join(packageRoot, EXPECTED_FLOOR.document),
    LIMITS.packagedFoundationBytes,
    packageRoot,
  );
  if (!indexRead.ok || !documentRead.ok) {
    throw new CheckError(
      "integrity",
      3,
      "packaged floor is missing, changed, or unreadable",
    );
  }

  const indexDigest = sha256(indexRead.bytes);
  const documentDigest = sha256(documentRead.bytes);
  const indexText = decodeUtf8(indexRead.bytes);
  let index;
  try {
    index = indexText === null ? null : JSON.parse(indexText);
  } catch {
    index = null;
  }
  if (
    indexDigest !== EXPECTED_FLOOR.indexSha256 ||
    documentDigest !== EXPECTED_FLOOR.documentSha256 ||
    !index ||
    typeof index !== "object" ||
    Array.isArray(index) ||
    index.schema !== EXPECTED_FLOOR.schema ||
    index.id !== EXPECTED_FLOOR.id ||
    index.status !== EXPECTED_FLOOR.status ||
    index.document !== EXPECTED_FLOOR.document ||
    index.document_sha256 !== EXPECTED_FLOOR.documentSha256
  ) {
    throw new CheckError(
      "integrity",
      3,
      "packaged floor is missing, changed, or unreadable",
    );
  }

  return {
    id: EXPECTED_FLOOR.id,
    source: "bundled",
    document: EXPECTED_FLOOR.document,
    expectedSha256: EXPECTED_FLOOR.documentSha256,
    observedSha256: documentDigest,
    indexExpectedSha256: EXPECTED_FLOOR.indexSha256,
    indexObservedSha256: indexDigest,
    integrity: "MATCH",
    proofLimit:
      "This proves coherence with the release pinned by this checker, not provenance, latestness, authority, adoption, or conformance.",
  };
}

function check(id, commitment, state, detail, proofLimit) {
  return { id, commitment, state, detail, proofLimit };
}

function observeDeclaration(root) {
  const read = readBoundedRegularFile(
    path.join(root, "kingdom.yaml"),
    LIMITS.declarationBytes,
    root,
  );
  if (!read.ok) {
    if (read.state === "absent") {
      return check(
        "adoption.declaration",
        null,
        "NOT_OBSERVED",
        "No regular kingdom.yaml was observed.",
        "Absence does not mean refusal, non-adoption, or that no declaration exists elsewhere.",
      );
    }
    return check(
      "adoption.declaration",
      null,
      "UNKNOWN",
      "kingdom.yaml could not be safely interpreted as a bounded regular file.",
      "A linked, special, oversized, unreadable, or changing declaration stays unknown.",
    );
  }

  const declaration = parseKingdomCardAdopts(read.bytes);
  if (
    declaration.state !== "parsed" &&
    declaration.state !== "not-declared"
  ) {
    return check(
      "adoption.declaration",
      null,
      "UNKNOWN",
      "kingdom.yaml is outside the checker's narrow supported syntax.",
      "Unsupported syntax stays unknown; this checker does not run a YAML parser.",
    );
  }
  if (
    declaration.state === "parsed" &&
    declaration.adopts.includes(EXPECTED_FLOOR.id)
  ) {
    return check(
      "adoption.declaration",
      null,
      "DECLARED",
      `The exact ${EXPECTED_FLOOR.id} identifier is listed in kingdom.yaml.`,
      "This observes project-held declaration bytes; it does not prove conformance, authority, consent, or current practice.",
    );
  }
  return check(
    "adoption.declaration",
    null,
    "NOT_OBSERVED",
    `The exact ${EXPECTED_FLOOR.id} identifier was not observed in the supported declaration shape.`,
    "This is not a refusal and makes no claim about declarations outside this file.",
  );
}

function observeFixedFiles(root, names, id, commitment, noun, unseenLimit) {
  const regular = [];
  let uncertain = false;
  for (const name of names) {
    const observation = inspectRegularPath(path.join(root, name), root);
    if (observation.state === "regular") regular.push(name);
    else if (observation.state !== "absent") uncertain = true;
  }
  if (uncertain) {
    return check(
      id,
      commitment,
      "UNKNOWN",
      `At least one named ${noun} path was linked, special, unreadable, or changing.`,
      `The checker does not follow or reinterpret an uncertain ${noun} path.`,
    );
  }
  if (regular.length > 0) {
    return check(
      id,
      commitment,
      "OBSERVED",
      `Regular ${noun} marker observed: ${regular.join(", ")}.`,
      `A filename does not prove that the ${noun} is understood, reachable, honoured, or effective.`,
    );
  }
  return check(
    id,
    commitment,
    "NOT_OBSERVED",
    `No named regular ${noun} marker was observed.`,
    unseenLimit,
  );
}

function observeLicence(root) {
  const listing = readBoundedDirectory(root, LIMITS.rootEntries, root);
  if (!listing.ok) {
    return check(
      "licence.file",
      null,
      "UNKNOWN",
      "The selected project's root entries could not be safely enumerated.",
      "No legal conclusion is made from an incomplete directory observation.",
    );
  }
  if (listing.truncated) {
    return check(
      "licence.file",
      null,
      "UNKNOWN",
      `The project root exceeded the ${LIMITS.rootEntries}-entry observation limit.`,
      "A truncated directory observation cannot establish artifact presence, absence, or legal rights.",
    );
  }

  let regular = 0;
  let uncertain = false;
  for (const entry of listing.entries) {
    if (!LICENSE_RE.test(entry.name)) continue;
    const observation = inspectRegularPath(path.join(root, entry.name), root);
    if (observation.state === "regular") regular += 1;
    else uncertain = true;
  }
  if (uncertain) {
    return check(
      "licence.file",
      null,
      "UNKNOWN",
      "A licence-like root path was linked, special, unreadable, or changing.",
      "The checker neither follows that path nor interprets legal rights.",
    );
  }
  if (regular > 0) {
    return check(
      "licence.file",
      null,
      "OBSERVED",
      `${regular} regular licence-like root file${regular === 1 ? "" : "s"} observed.`,
      "Presence does not establish who owns rights, which files are covered, or what use is allowed.",
    );
  }
  return check(
    "licence.file",
    null,
    "NOT_OBSERVED",
    "No regular licence-like root file was observed.",
    "This is a file observation, not a legal conclusion; rights may arise from sources this checker cannot inspect.",
  );
}

function observeWorkflow(root) {
  const directory = path.join(root, ".github", "workflows");
  const listing = readBoundedDirectory(
    directory,
    LIMITS.workflowEntries,
    root,
  );
  if (!listing.ok) {
    if (listing.state === "absent") {
      return check(
        "github.workflow.file",
        null,
        "NOT_OBSERVED",
        "No regular .github/workflows directory was observed.",
        "This says nothing about other CI systems or operational controls.",
      );
    }
    return check(
      "github.workflow.file",
      null,
      "UNKNOWN",
      ".github/workflows could not be safely enumerated as a bounded regular directory.",
      "A linked, special, unreadable, or changing workflow path stays unknown.",
    );
  }
  if (listing.truncated) {
    return check(
      "github.workflow.file",
      null,
      "UNKNOWN",
      `.github/workflows exceeded the ${LIMITS.workflowEntries}-entry observation limit.`,
      "The checker does not classify a truncated workflow directory.",
    );
  }

  let regular = 0;
  let uncertain = false;
  for (const entry of listing.entries) {
    if (!WORKFLOW_RE.test(entry.name)) continue;
    const observation = inspectRegularPath(
      path.join(directory, entry.name),
      root,
    );
    if (observation.state === "regular") regular += 1;
    else uncertain = true;
  }
  if (uncertain) {
    return check(
      "github.workflow.file",
      null,
      "UNKNOWN",
      "A workflow-like path was linked, special, unreadable, or changing.",
      "The checker does not follow that path or infer CI behaviour.",
    );
  }
  if (regular > 0) {
    return check(
      "github.workflow.file",
      null,
      "OBSERVED",
      `${regular} regular GitHub workflow file${regular === 1 ? "" : "s"} observed.`,
      "Presence does not prove a workflow is enabled, runs, blocks changes, or contains any particular control.",
    );
  }
  return check(
    "github.workflow.file",
    null,
    "NOT_OBSERVED",
    "No regular .yml or .yaml file was observed in .github/workflows.",
    "This says nothing about other CI systems or operational controls.",
  );
}

function inspectProject(root) {
  return [
    observeDeclaration(root),
    observeFixedFiles(
      root,
      BRAKE_FILES,
      "F7.brake-marker",
      "F7",
      "brake",
      "Projects without running turns may not need a brake marker; absence alone is not nonconformance.",
    ),
    observeLicence(root),
    observeFixedFiles(
      root,
      SECURITY_FILES,
      "F5.security-file",
      "F5",
      "security-reporting",
      "Absence does not prove that no reporting path exists elsewhere.",
    ),
    observeWorkflow(root),
  ];
}

function buildReport(foundation, checks, selection) {
  const summary = {
    declared: checks.filter((item) => item.state === "DECLARED").length,
    observed: checks.filter((item) => item.state === "OBSERVED").length,
    notObserved: checks.filter((item) => item.state === "NOT_OBSERVED").length,
    unknown: checks.filter((item) => item.state === "UNKNOWN").length,
    onlyYou: ONLY_YOU.length,
  };
  const outcome =
    summary.unknown > 0
      ? {
          state: "indeterminate",
          exitCode: 3,
          meaning:
            "At least one bounded observation was unknown. This is not a conformance result.",
        }
      : {
          state: "reported",
          exitCode: 0,
          meaning:
            "The bounded artifact report completed. Observed and missing artifacts are not conformance results.",
        };

  return {
    schema: REPORT_SCHEMA,
    tool: {
      name: "kingdom-check",
      version: TOOL_VERSION,
      certifies: false,
      runtimeBoundary: {
        scope:
          "actions initiated by kingdom-check after Node loads this module; caller-chosen filesystem and output backing, launchers, and runtime preloads are outside this report",
        usesNetworkApis: false,
        requiresNetwork: false,
        opensSelectedProjectForWriting: false,
        emitsOnlyToInheritedOutputStreams: true,
        executesCodeDiscoveredFromSelectedProject: false,
        runsGitCommands: false,
      },
    },
    foundation,
    project: {
      selection,
      pathReported: false,
    },
    checks,
    questions: ONLY_YOU,
    limits: LIMITS,
    doesNotEstablish: DOES_NOT_ESTABLISH,
    summary,
    outcome,
  };
}

function parseArguments(args) {
  if (
    args.length === 1 &&
    (args[0] === "--help" || args[0] === "-h")
  ) {
    return { help: true, json: false, project: null, selection: null };
  }

  let json = false;
  let afterDoubleDash = false;
  const positional = [];
  for (const argument of args) {
    if (!afterDoubleDash && argument === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && argument === "--json") {
      if (json) {
        throw new CheckError("usage", 2, "invalid arguments; use --help");
      }
      json = true;
      continue;
    }
    if (
      !afterDoubleDash &&
      (argument === "--help" || argument === "-h")
    ) {
      throw new CheckError("usage", 2, "invalid arguments; use --help");
    }
    if (!afterDoubleDash && argument.startsWith("-")) {
      throw new CheckError("usage", 2, "invalid arguments; use --help");
    }
    positional.push(argument);
  }
  if (positional.length > 1) {
    throw new CheckError("usage", 2, "invalid arguments; use --help");
  }
  return {
    help: false,
    json,
    project: positional[0] ?? ".",
    selection:
      positional.length === 0 ? "current-working-directory" : "argument",
  };
}

function resolveProjectRoot(project) {
  try {
    const root = fs.realpathSync(path.resolve(project));
    if (!fs.statSync(root).isDirectory()) throw new Error("not a directory");
    return root;
  } catch {
    throw new CheckError(
      "target",
      2,
      "selected project must be a readable directory",
    );
  }
}

function renderHuman(report) {
  const lines = [
    "",
    `kingdom-check — bundled ${report.foundation.id}`,
    "checking: selected project (path not printed)",
    "",
    "Packaged floor",
    `  • MATCH — ${report.foundation.document} matches ${report.foundation.expectedSha256}`,
    `  ${report.foundation.proofLimit}`,
    "",
    "Small file observations",
  ];
  for (const item of report.checks) {
    lines.push(
      `  ${STATE_MARK[item.state]} ${item.id} [${item.state}] — ${item.detail}`,
      `    Limit: ${item.proofLimit}`,
    );
  }
  lines.push(
    "",
    "What no file checker can answer",
    "  Conduct, authority, effects, and effective exits remain human questions.",
    "",
  );
  for (const item of report.questions) {
    lines.push(`  ${item.commitment}  ${item.question}`);
  }
  lines.push(
    "",
    `${report.summary.declared} declared · ${report.summary.observed} observed · ${report.summary.notObserved} not observed · ${report.summary.unknown} unknown · ${report.summary.onlyYou} only you can answer`,
    `Outcome: ${report.outcome.state} (exit ${report.outcome.exitCode}). ${report.outcome.meaning}`,
    `This tool certifies nothing. Source: ${HOME}`,
    "",
  );
  return `${lines.join("\n")}\n`;
}

function renderError(error, json) {
  if (json) {
    return `${JSON.stringify(
      {
        schema: ERROR_SCHEMA,
        error: {
          kind: error.kind,
          message: error.message,
        },
        exitCode: error.exitCode,
      },
      null,
      2,
    )}\n`;
  }
  return `kingdom-check: ${error.message}\n`;
}

function helpText() {
  return `Usage: kingdom-check [--json] [--] [PROJECT]

Observe a few bounded project artifacts against the floor bundled with this
checker. PROJECT defaults to the current working directory. Use -- before a
project path beginning with a dash.

Options:
  --json       print one versioned kingdom.check-report/1 JSON value
  -h, --help   show this help; help must be the only argument

Exit codes:
  0  the bounded report completed, including any NOT_OBSERVED artifacts
  1  a non-EPIPE output stream failed; no complete report was delivered
  2  invalid arguments or target directory
  3  packaged integrity or a bounded project observation is unknown

When a downstream reader closes its pipe (EPIPE), output stops quietly and the
computed 0, 2, or 3 is preserved; that code does not prove complete delivery.
No exit code means conformance. After Node loads this module, kingdom-check uses
no network API and requires no network. It opens no selected-project path for
writing, loads or invokes no code discovered through the selected project, and
runs no Git command. It emits only to inherited output streams. Caller-chosen
filesystem and output backing, launchers, and runtime preloads are separate.
`;
}

function requestsJsonOutput(args) {
  for (const argument of args) {
    if (argument === "--") return false;
    if (argument === "--json") return true;
  }
  return false;
}

function handleOutputError(error) {
  // A downstream close is a quiet output off-switch. The computed report or
  // error code remains truthful about the work even though delivery stopped.
  if (error?.code === "EPIPE") return;
  process.exitCode = 1;
}

function main() {
  const args = process.argv.slice(2);
  const wantsJson = requestsJsonOutput(args);
  try {
    const options = parseArguments(args);
    if (options.help) {
      process.stdout.write(helpText());
      return;
    }
    const foundation = verifyPackagedFloor();
    const root = resolveProjectRoot(options.project);
    const report = buildReport(
      foundation,
      inspectProject(root),
      options.selection,
    );
    process.stdout.write(
      options.json
        ? `${JSON.stringify(report, null, 2)}\n`
        : renderHuman(report),
    );
    process.exitCode = report.outcome.exitCode;
  } catch (caught) {
    const error =
      caught instanceof CheckError
        ? caught
        : new CheckError("internal", 3, "unexpected checker failure");
    const output = renderError(error, wantsJson);
    if (wantsJson) process.stdout.write(output);
    else process.stderr.write(output);
    process.exitCode = error.exitCode;
  }
}

process.stdout.on("error", handleOutputError);
process.stderr.on("error", handleOutputError);
main();
