import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PREVIOUS_COMMIT = "3fbc1818f54ac13d0e850e440eb0862f874ea30f";
const RETAINED_PREDECESSOR = path.join(
  "lineage",
  "kingdom.foundation-0.1",
  "FOUNDATION.md",
);

function run(root, script, arguments_ = [], timeout = 20_000) {
  return spawnSync(
    process.execPath,
    [path.join(root, script), ...arguments_],
    {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 2 * 1024 * 1024,
      timeout,
    },
  );
}

function assertPass(result, label, outputPattern) {
  assert.equal(
    result.status,
    0,
    `${label} failed\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
  );
  assert.equal(result.signal, null, `${label} ended by ${result.signal}`);
  assert.match(result.stdout, outputPattern);
}

function runGit(arguments_, cwd = HERE) {
  return spawnSync("git", arguments_, {
    cwd,
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
    timeout: 20_000,
  });
}

test("all three public CLIs execute through a symlinked directory", (context) => {
  const temporary = fs.mkdtempSync(
    path.join(os.tmpdir(), "kingdom-standard-link-"),
  );
  context.after(() =>
    fs.rmSync(temporary, { recursive: true, force: true }),
  );
  const linked = path.join(temporary, "standard");
  fs.symlinkSync(
    HERE,
    linked,
    process.platform === "win32" ? "junction" : "dir",
  );

  assertPass(
    run(linked, "verify-foundation.mjs"),
    "foundation verifier through symlink",
    /^foundation:/,
  );
  assertPass(
    run(linked, "verify-ground.mjs"),
    "ground verifier through symlink",
    /^ground:/,
  );
  assertPass(
    run(linked, "evidence.mjs", ["--help"]),
    "evidence reader through symlink",
    /^evidence —/,
  );
});

test("a source archive runs every CLI and detects lineage tampering", (context) => {
  const temporary = fs.mkdtempSync(
    path.join(os.tmpdir(), "kingdom-standard-archive-"),
  );
  context.after(() =>
    fs.rmSync(temporary, { recursive: true, force: true }),
  );
  const archive = path.join(temporary, "kingdom-standard");
  fs.cpSync(HERE, archive, {
    recursive: true,
    filter: (source) => path.basename(source) !== ".git",
  });
  assert.equal(fs.existsSync(path.join(archive, ".git")), false);

  assertPass(
    run(archive, "verify-foundation.mjs"),
    "foundation verifier in source archive",
    /retained predecessor/,
  );
  assertPass(
    run(archive, "verify-ground.mjs"),
    "ground verifier in source archive",
    /^ground:/,
  );

  const project = path.join(temporary, "project");
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, "README.md"), "Consent can be withdrawn.\n");
  const evidence = run(archive, "evidence.mjs", [
    project,
    "--json",
    "--redact-paths",
  ]);
  assertPass(evidence, "evidence reader in source archive", /"schema":/);
  const report = JSON.parse(evidence.stdout);
  assert.equal(report.project, "<redacted>");
  assert.equal(report.findings.length, 7);

  fs.appendFileSync(
    path.join(archive, RETAINED_PREDECESSOR),
    "\nchanged after extraction\n",
  );
  const tampered = run(archive, "verify-foundation.mjs");
  assert.equal(tampered.status, 1);
  assert.match(
    tampered.stderr,
    /retained predecessor .* does not match its digest/,
  );

  const retainedPath = path.join(archive, RETAINED_PREDECESSOR);
  fs.rmSync(retainedPath);
  try {
    fs.symlinkSync(path.join(HERE, RETAINED_PREDECESSOR), retainedPath);
    const linked = run(archive, "verify-foundation.mjs");
    assert.equal(linked.status, 1);
    assert.match(linked.stderr, /must stay inside the source tree/);
  } catch (error) {
    if (error.code !== "EPERM") throw error;
  }

  fs.rmSync(retainedPath, { force: true });
  const fifo = spawnSync("mkfifo", [retainedPath], {
    encoding: "utf8",
    timeout: 2_000,
  });
  if (fifo.status === 0) {
    const special = run(archive, "verify-foundation.mjs", [], 2_000);
    assert.equal(special.status, 1);
    assert.equal(special.signal, null);
    assert.match(special.stderr, /must be one regular file/);
  }
});

test("partial Git metadata cannot fetch a missing predecessor blob", (context) => {
  const gitVersion = runGit(["--version"]);
  if (gitVersion.error?.code === "ENOENT") {
    context.skip("Git is not installed");
    return;
  }

  const temporary = fs.mkdtempSync(
    path.join(os.tmpdir(), "kingdom-standard-partial-"),
  );
  context.after(() =>
    fs.rmSync(temporary, { recursive: true, force: true }),
  );
  const origin = path.join(temporary, "origin.git");
  const partial = path.join(temporary, "partial");
  const bare = runGit(["clone", "--bare", "--quiet", HERE, origin], temporary);
  if (bare.status !== 0) {
    context.skip("the test source has no Git history");
    return;
  }
  assert.equal(
    runGit(
      ["-C", origin, "config", "uploadpack.allowFilter", "true"],
      temporary,
    ).status,
    0,
  );
  assert.equal(
    runGit(
      ["-C", origin, "config", "uploadpack.allowAnySHA1InWant", "true"],
      temporary,
    ).status,
    0,
  );
  const shallow = runGit(["rev-parse", "--is-shallow-repository"], HERE);
  if (shallow.stdout.trim() === "true") {
    context.skip("a shallow clone does not hold the predecessor; use a full clone");
    return;
  }
  const cloned = runGit(
    [
      "clone",
      "--quiet",
      "--filter=blob:none",
      "--no-checkout",
      pathToFileURL(origin).href,
      partial,
    ],
    temporary,
  );
  assert.equal(cloned.status, 0, cloned.stderr);

  const blob = runGit(
    ["rev-parse", `${PREVIOUS_COMMIT}:FOUNDATION.md`],
    HERE,
  );
  assert.equal(blob.status, 0, blob.stderr);
  const inventory = runGit(
    [
      "-C",
      partial,
      "cat-file",
      "--batch-check=%(objectname)",
      "--batch-all-objects",
    ],
    temporary,
  );
  assert.equal(inventory.status, 0, inventory.stderr);
  if (inventory.stdout.split("\n").includes(blob.stdout.trim())) {
    context.skip("this Git server did not leave the predecessor blob partial");
    return;
  }

  for (const name of fs.readdirSync(HERE)) {
    if (name === ".git") continue;
    fs.cpSync(path.join(HERE, name), path.join(partial, name), {
      recursive: true,
      force: true,
    });
  }
  fs.renameSync(origin, `${origin}.offline`);

  assertPass(
    run(partial, "verify-foundation.mjs"),
    "foundation verifier with an offline partial remote",
    /retained predecessor/,
  );
});
