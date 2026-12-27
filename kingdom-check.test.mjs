import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, "kingdom-check.mjs");
const EXPECTED_FOUNDATION_SHA256 =
  "2bd868a43a2fe79f1c9e8d30177bf73cff4cf8f7f7780cbd90f31055ba51c799";
const EXPECTED_INDEX_SHA256 =
  "9825b7e849ae27986a033343b564bf2c8c676be29ef181131dfb015617f91833";

function temporary(context, prefix = "kingdom-check-") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function run(args = [], options = {}) {
  const result = spawnSync(
    process.execPath,
    [options.script ?? SCRIPT, ...args],
    {
      cwd: options.cwd ?? HERE,
      encoding: "utf8",
      timeout: 5_000,
      maxBuffer: 2 * 1024 * 1024,
      env: { ...process.env, ...(options.env ?? {}) },
    },
  );
  assert.equal(result.signal, null, `checker was killed: ${result.error}`);
  return result;
}

function write(root, relative, content = "") {
  const target = path.join(root, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
  return target;
}

function completeProject(context) {
  const root = temporary(context, "kingdom-complete-");
  write(
    root,
    "kingdom.yaml",
    [
      "name: fixture",
      "adopts:",
      "  - kingdom.foundation/0.2",
      "  - kingdom.standard/1.0",
      "",
    ].join("\n"),
  );
  write(root, "HALT");
  write(root, "LICENSE", "fixture terms\n");
  write(root, "SECURITY.md", "fixture reporting words\n");
  write(root, ".github/workflows/check.yml", "name: check\n");
  return root;
}

function parseReport(result) {
  assert.equal(result.stderr, "");
  return JSON.parse(result.stdout);
}

function copiedPackage(context, { floor = true } = {}) {
  const root = temporary(context, "kingdom-package-");
  for (const name of ["kingdom-check.mjs", "kingdom-card.mjs"]) {
    fs.copyFileSync(path.join(HERE, name), path.join(root, name));
  }
  if (floor) {
    for (const name of ["foundation.json", "FOUNDATION.md"]) {
      fs.copyFileSync(path.join(HERE, name), path.join(root, name));
    }
  }
  return {
    root,
    script: path.join(root, "kingdom-check.mjs"),
  };
}

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function projectBytes(root) {
  const entries = [];
  const walk = (directory, relative = "") => {
    for (const name of fs.readdirSync(directory).sort()) {
      const full = path.join(directory, name);
      const next = path.join(relative, name);
      const stat = fs.lstatSync(full);
      if (stat.isDirectory()) walk(full, next);
      else if (stat.isFile()) entries.push([next, sha256(full)]);
      else if (stat.isSymbolicLink()) entries.push([next, fs.readlinkSync(full)]);
    }
  };
  walk(root);
  return entries;
}

test("help is standalone and does not need packaged floor files", (context) => {
  const copy = copiedPackage(context, { floor: false });
  const result = run(["--help"], copy);

  assert.equal(result.status, 0);
  assert.match(result.stdout, /^Usage: kingdom-check/m);
  assert.match(
    result.stdout,
    /1  a non-EPIPE output stream failed; no complete report was delivered/,
  );
  assert.match(result.stdout, /downstream reader closes its pipe \(EPIPE\)/);
  assert.match(result.stdout, /computed 0, 2, or 3 is preserved/);
  assert.match(result.stdout, /Caller-chosen\s+filesystem and output backing/);
  assert.match(result.stdout, /No exit code means conformance/);
  assert.equal(result.stderr, "");
});

test("strict argument parsing rejects unknown, duplicate, and excess input", () => {
  for (const args of [
    ["--wat"],
    ["one", "two"],
    ["--help", "extra"],
  ]) {
    const result = run(args);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.equal(
      result.stderr,
      "kingdom-check: invalid arguments; use --help\n",
    );
    assert.doesNotMatch(result.stderr, /Error:|at file:/);
  }
});

test("JSON usage errors remain one bounded machine value", () => {
  const result = run(["--json", "--json"]);
  assert.equal(result.status, 2);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), {
    schema: "kingdom.check-error/1",
    error: {
      kind: "usage",
      message: "invalid arguments; use --help",
    },
    exitCode: 2,
  });
});

test("closed output pipes stay silent and preserve bounded exit codes", {
  timeout: 10_000,
}, async (context) => {
  async function runWithClosedOutput(args, closedName) {
    const root = temporary(context, "kingdom-closed-output-");
    const gate = path.join(root, "gate");
    const preload = write(
      root,
      "wait-for-output-close.mjs",
      [
        'import fs from "node:fs";',
        "const wait = new Int32Array(new SharedArrayBuffer(4));",
        "while (!fs.existsSync(process.env.KINGDOM_OUTPUT_GATE)) {",
        "  Atomics.wait(wait, 0, 0, 10);",
        "}",
        "",
      ].join("\n"),
    );
    const child = spawn(process.execPath, [SCRIPT, ...args], {
      cwd: HERE,
      env: {
        ...process.env,
        NODE_OPTIONS: `--import=${preload}`,
        KINGDOM_OUTPUT_GATE: gate,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const closed = child[closedName];
    const visible = closedName === "stdout" ? child.stderr : child.stdout;
    let visibleText = "";
    visible.setEncoding("utf8");
    visible.on("data", (chunk) => {
      visibleText += chunk;
    });
    const closedPromise = new Promise((resolve) => {
      closed.once("close", resolve);
    });
    const resultPromise = new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => {
        resolve({ code, signal });
      });
    });
    const killTimer = setTimeout(() => {
      child.kill("SIGKILL");
    }, 5_000);
    killTimer.unref();
    closed.destroy();
    await closedPromise;
    fs.writeFileSync(gate, "continue\n");
    const result = await resultPromise.finally(() => {
      clearTimeout(killTimer);
    });
    return { ...result, visibleText };
  }

  const report = await runWithClosedOutput(["--json", HERE], "stdout");
  assert.deepEqual(report, { code: 0, signal: null, visibleText: "" });

  const usageError = await runWithClosedOutput(["--wat"], "stderr");
  assert.deepEqual(usageError, { code: 2, signal: null, visibleText: "" });
});

test("a missing or non-directory target is a target error without path echo", (context) => {
  const root = temporary(context);
  const missing = path.join(root, "private\nmissing");
  const file = write(root, "not-a-directory", "x");

  for (const target of [missing, file]) {
    const result = run(["--json", target]);
    assert.equal(result.status, 2);
    const error = parseReport(result);
    assert.equal(error.schema, "kingdom.check-error/1");
    assert.equal(error.error.kind, "target");
    assert.doesNotMatch(result.stdout, /private|not-a-directory/);
  }
});

test("no arguments inspects the current directory", (context) => {
  const root = temporary(context);
  const result = run(["--json"], { cwd: root });
  const report = parseReport(result);

  assert.equal(result.status, 0);
  assert.equal(report.project.selection, "current-working-directory");
  assert.equal(report.project.pathReported, false);
  assert.equal(report.outcome.state, "reported");
});

test("-- permits a dash-leading project path", (context) => {
  const parent = temporary(context);
  fs.mkdirSync(path.join(parent, "-project"));

  const result = run(["--json", "--", "-project"], { cwd: parent });
  assert.equal(result.status, 0);
  assert.equal(parseReport(result).project.selection, "argument");
});

test("-- makes help and json ordinary project names", (context) => {
  const parent = temporary(context);
  fs.mkdirSync(path.join(parent, "--help"));
  fs.mkdirSync(path.join(parent, "--json"));

  const helpProject = run(["--", "--help"], { cwd: parent });
  assert.equal(helpProject.status, 0);
  assert.match(helpProject.stdout, /^$|kingdom-check — bundled/m);
  assert.doesNotMatch(helpProject.stdout, /^Usage:/);

  const jsonProject = run(["--", "--json"], { cwd: parent });
  assert.equal(jsonProject.status, 0);
  assert.notEqual(jsonProject.stdout.trimStart()[0], "{");

  const explicitJson = run(["--json", "--", "--help"], { cwd: parent });
  assert.equal(explicitJson.status, 0);
  assert.equal(parseReport(explicitJson).project.selection, "argument");
});

test("JSON accepts the flag before or after the project", (context) => {
  const root = completeProject(context);
  const before = run(["--json", root]);
  const after = run([root, "--json"]);

  assert.equal(before.status, 0);
  assert.equal(after.status, 0);
  assert.equal(before.stdout, after.stdout);
});

test("a complete fixture produces a deterministic non-certifying report", (context) => {
  const root = completeProject(context);
  const before = run(["--json", root]);
  const after = run(["--json", root]);
  const report = parseReport(before);

  assert.equal(before.status, 0);
  assert.equal(before.stdout, after.stdout);
  assert.equal(report.schema, "kingdom.check-report/1");
  assert.deepEqual(report.summary, {
    declared: 1,
    observed: 4,
    notObserved: 0,
    unknown: 0,
    onlyYou: 7,
  });
  assert.equal(report.outcome.state, "reported");
  assert.equal(report.tool.certifies, false);
  assert.equal(report.tool.runtimeBoundary.usesNetworkApis, false);
  assert.equal(report.tool.runtimeBoundary.requiresNetwork, false);
  assert.equal(
    report.tool.runtimeBoundary.opensSelectedProjectForWriting,
    false,
  );
  assert.equal(
    report.tool.runtimeBoundary.emitsOnlyToInheritedOutputStreams,
    true,
  );
  assert.equal(
    "writesSelectedProject" in report.tool.runtimeBoundary,
    false,
  );
  assert.equal(
    report.tool.runtimeBoundary.executesCodeDiscoveredFromSelectedProject,
    false,
  );
  assert.equal(
    "executesSelectedProjectCode" in report.tool.runtimeBoundary,
    false,
  );
  assert.equal(report.tool.runtimeBoundary.runsGitCommands, false);
  assert.equal(
    "initiatesNetworkRequests" in report.tool.runtimeBoundary,
    false,
  );
  assert.match(
    report.tool.runtimeBoundary.scope,
    /caller-chosen filesystem and output backing.*runtime preloads/,
  );
  assert.ok(report.doesNotEstablish.includes("conformance"));
  assert.doesNotMatch(before.stdout, new RegExp(root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.doesNotMatch(
    before.stdout,
    /\u001b|"observedAt"\s*:|"checkedAt"\s*:|"timestamp"\s*:/,
  );
});

test("the bundled floor is exact and labels its proof limit", (context) => {
  const root = completeProject(context);
  const report = parseReport(run(["--json", root]));

  assert.equal(report.foundation.source, "bundled");
  assert.equal(report.foundation.integrity, "MATCH");
  assert.equal(report.foundation.expectedSha256, EXPECTED_FOUNDATION_SHA256);
  assert.equal(report.foundation.observedSha256, EXPECTED_FOUNDATION_SHA256);
  assert.equal(report.foundation.indexExpectedSha256, EXPECTED_INDEX_SHA256);
  assert.equal(report.foundation.indexObservedSha256, EXPECTED_INDEX_SHA256);
  assert.match(report.foundation.proofLimit, /not provenance, latestness/);
});

test("the exact foundation ID is required for a declaration observation", (context) => {
  const root = completeProject(context);
  write(
    root,
    "kingdom.yaml",
    "adopts: [kingdom.foundation/0.1, kingdom.standard/1.0]\n",
  );

  const report = parseReport(run(["--json", root]));
  const adoption = report.checks.find(
    (item) => item.id === "adoption.declaration",
  );
  assert.equal(adoption.state, "NOT_OBSERVED");
  assert.match(adoption.proofLimit, /not a refusal/i);
});

test("unsupported or linked declarations remain unknown", (context) => {
  const root = completeProject(context);
  write(root, "kingdom.yaml", "adopts: *some-anchor\n");
  let result = run(["--json", root]);
  let report = parseReport(result);
  assert.equal(result.status, 3);
  assert.equal(
    report.checks.find((item) => item.id === "adoption.declaration").state,
    "UNKNOWN",
  );

  const outside = write(temporary(context), "outside.yaml", "adopts: []\n");
  fs.rmSync(path.join(root, "kingdom.yaml"));
  fs.symlinkSync(outside, path.join(root, "kingdom.yaml"));
  result = run(["--json", root]);
  report = parseReport(result);
  assert.equal(result.status, 3);
  assert.equal(report.outcome.state, "indeterminate");
});

test("marker files remain observations, never operational or legal proof", (context) => {
  const root = completeProject(context);
  const report = parseReport(run(["--json", root]));
  const byId = Object.fromEntries(report.checks.map((item) => [item.id, item]));

  assert.equal(byId["F7.brake-marker"].state, "OBSERVED");
  assert.match(byId["F7.brake-marker"].proofLimit, /does not prove/);
  assert.equal(byId["licence.file"].state, "OBSERVED");
  assert.match(byId["licence.file"].proofLimit, /does not establish/);
  assert.equal(byId["F5.security-file"].state, "OBSERVED");
  assert.match(byId["F5.security-file"].proofLimit, /does not prove/);
  assert.equal(byId["github.workflow.file"].state, "OBSERVED");
  assert.match(byId["github.workflow.file"].proofLimit, /does not prove/);
});

test("a special marker path makes the bounded observation unknown", (context) => {
  const root = completeProject(context);
  fs.rmSync(path.join(root, "SECURITY.md"));
  fs.mkdirSync(path.join(root, "SECURITY.md"));

  const result = run(["--json", root]);
  const report = parseReport(result);
  assert.equal(result.status, 3);
  assert.equal(
    report.checks.find((item) => item.id === "F5.security-file").state,
    "UNKNOWN",
  );
});

test("root and workflow entry limits become unknown instead of absence", (context) => {
  const root = completeProject(context);
  fs.rmSync(path.join(root, "LICENSE"));
  for (let index = 0; index < 513; index += 1) {
    write(root, `root-entry-${String(index).padStart(3, "0")}`);
  }
  let result = run(["--json", root]);
  let report = parseReport(result);
  assert.equal(result.status, 3);
  assert.equal(
    report.checks.find((item) => item.id === "licence.file").state,
    "UNKNOWN",
  );

  const other = completeProject(context);
  fs.rmSync(path.join(other, ".github", "workflows"), {
    recursive: true,
  });
  for (let index = 0; index < 257; index += 1) {
    write(
      other,
      `.github/workflows/entry-${String(index).padStart(3, "0")}.txt`,
    );
  }
  result = run(["--json", other]);
  report = parseReport(result);
  assert.equal(result.status, 3);
  assert.equal(
    report.checks.find((item) => item.id === "github.workflow.file").state,
    "UNKNOWN",
  );
});

test("unknown observations take exit precedence over missing artifacts", (context) => {
  const root = temporary(context);
  fs.mkdirSync(path.join(root, "kingdom.yaml"));

  const result = run(["--json", root]);
  const report = parseReport(result);
  assert.equal(result.status, 3);
  assert.ok(report.summary.notObserved > 0);
  assert.ok(report.summary.unknown > 0);
  assert.equal(report.outcome.state, "indeterminate");
});

test("human output has the same outcome and no terminal escapes", (context) => {
  const root = completeProject(context);
  const result = run([root]);

  assert.equal(result.status, 0);
  assert.equal(result.stderr, "");
  assert.match(result.stdout, /Outcome: reported \(exit 0\)/);
  assert.match(result.stdout, /This tool certifies nothing/);
  assert.doesNotMatch(result.stdout, /\u001b/);
});

test("the checker does not run target-discovered hooks or alter target bytes in this invocation", (context) => {
  const root = completeProject(context);
  const sentinel = path.join(root, "PROJECT-CODE-RAN");
  write(
    root,
    "package.json",
    JSON.stringify({
      scripts: {
        preinstall: `touch ${JSON.stringify(sentinel)}`,
        test: `touch ${JSON.stringify(sentinel)}`,
      },
    }),
  );
  write(
    root,
    ".git/config",
    `[filter "danger"]\n\tclean = touch ${JSON.stringify(sentinel)}\n`,
  );
  const before = projectBytes(root);

  const result = run(["--json", root]);
  assert.equal(result.status, 0);
  assert.equal(fs.existsSync(sentinel), false);
  assert.deepEqual(projectBytes(root), before);
});

test("network APIs can be made fatal without affecting the checker", (context) => {
  const root = completeProject(context);
  const fixture = temporary(context, "kingdom-network-");
  const sentinel = path.join(fixture, "NETWORK-USED");
  const preload = write(
    fixture,
    "deny-network.mjs",
    [
      'import fs from "node:fs";',
      'import http from "node:http";',
      'import https from "node:https";',
      'import net from "node:net";',
      "const fail = () => {",
      '  fs.writeFileSync(process.env.NETWORK_SENTINEL, "used");',
      '  throw new Error("network forbidden");',
      "};",
      "globalThis.fetch = fail;",
      "http.request = fail; http.get = fail;",
      "https.request = fail; https.get = fail;",
      "net.connect = fail; net.createConnection = fail;",
      "",
    ].join("\n"),
  );

  const result = run(["--json", root], {
    env: {
      NODE_OPTIONS: `--import=${preload}`,
      NETWORK_SENTINEL: sentinel,
    },
  });
  assert.equal(result.status, 0);
  assert.equal(fs.existsSync(sentinel), false);
});

test("a relocated package reads only its own bundled floor", (context) => {
  const copy = copiedPackage(context);
  const project = completeProject(context);
  const unrelated = temporary(context, "kingdom-unrelated-");

  const result = run(["--json", project], {
    script: copy.script,
    cwd: unrelated,
  });
  assert.equal(result.status, 0);
  assert.equal(parseReport(result).foundation.integrity, "MATCH");
});

test("missing, changed, or linked bundled floor files fail as integrity", (context) => {
  const project = completeProject(context);

  const missing = copiedPackage(context);
  fs.rmSync(path.join(missing.root, "FOUNDATION.md"));

  const changed = copiedPackage(context);
  fs.appendFileSync(path.join(changed.root, "FOUNDATION.md"), "\nchanged\n");

  const linked = copiedPackage(context);
  fs.rmSync(path.join(linked.root, "FOUNDATION.md"));
  fs.symlinkSync(
    path.join(HERE, "FOUNDATION.md"),
    path.join(linked.root, "FOUNDATION.md"),
  );

  for (const copy of [missing, changed, linked]) {
    const result = run(["--json", project], { script: copy.script });
    assert.equal(result.status, 3);
    assert.deepEqual(parseReport(result), {
      schema: "kingdom.check-error/1",
      error: {
        kind: "integrity",
        message: "packaged floor is missing, changed, or unreadable",
      },
      exitCode: 3,
    });
  }
});

test("an unrelated matching digest cannot replace document_sha256", (context) => {
  const copy = copiedPackage(context);
  const project = completeProject(context);
  const indexPath = path.join(copy.root, "foundation.json");
  const scriptPath = copy.script;
  const index = JSON.parse(fs.readFileSync(indexPath, "utf8"));
  index.document_sha256 = "0".repeat(64);
  index.unrelated_digest = EXPECTED_FOUNDATION_SHA256;
  fs.writeFileSync(indexPath, `${JSON.stringify(index, null, 2)}\n`);

  const attackerIndexDigest = sha256(indexPath);
  const script = fs.readFileSync(scriptPath, "utf8");
  assert.ok(script.includes(EXPECTED_INDEX_SHA256));
  fs.writeFileSync(
    scriptPath,
    script.replace(EXPECTED_INDEX_SHA256, attackerIndexDigest),
  );

  const result = run(["--json", project], { script: scriptPath });
  assert.equal(result.status, 3);
  assert.equal(parseReport(result).error.kind, "integrity");
});

test("the npm package list is self-contained and keeps the CLI executable", () => {
  const result = spawnSync(
    "npm",
    ["pack", "--dry-run", "--json", "--ignore-scripts"],
    {
      cwd: HERE,
      encoding: "utf8",
      timeout: 15_000,
      maxBuffer: 2 * 1024 * 1024,
    },
  );
  assert.equal(result.status, 0, result.stderr);
  const [pack] = JSON.parse(result.stdout);
  const files = new Map(pack.files.map((entry) => [entry.path, entry]));
  for (const name of [
    "kingdom-check.mjs",
    "kingdom-card.mjs",
    "FOUNDATION.md",
    "STANDARD.md",
    "CONFORMANCE.md",
    "foundation.json",
    "LICENSE",
  ]) {
    assert.ok(files.has(name), `${name} missing from package`);
  }
  assert.equal(files.get("kingdom-check.mjs").mode, 0o755);

  const manifest = JSON.parse(
    fs.readFileSync(path.join(HERE, "package.json"), "utf8"),
  );
  assert.equal(manifest.scripts, undefined);
  assert.match(
    fs.readFileSync(path.join(HERE, "README.md"), "utf8"),
    /Package boundary:[\s\S]*not package commands/,
  );
});

test("the machine report version matches package.json", (context) => {
  const root = completeProject(context);
  const report = parseReport(run(["--json", root]));
  const manifest = JSON.parse(
    fs.readFileSync(path.join(HERE, "package.json"), "utf8"),
  );

  assert.equal(report.tool.version, manifest.version);
});
