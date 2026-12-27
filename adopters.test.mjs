import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const census = JSON.parse(
  fs.readFileSync(
    fileURLToPath(new URL("./ADOPTERS.json", import.meta.url)),
    "utf8",
  ),
);

test("the recorded census separates rows from repositories without claiming completeness", () => {
  const counts = census.the_honest_number;
  const repositoryKeys = new Set(
    census.recorded_declarations.map((entry) => entry.repository_key),
  );

  assert.equal(census.schema, "kingdom.adopters/0.2");
  assert.equal(
    counts.recorded_declaration_rows,
    census.recorded_declarations.length,
  );
  assert.equal(
    counts.recorded_worktree_rows,
    census.recorded_declarations.length,
  );
  assert.equal(
    counts.recorded_distinct_repositories_by_local_origin,
    repositoryKeys.size,
  );
  assert.equal(
    new Set(census.recorded_declarations.map((entry) => entry.project)).size,
    census.recorded_declarations.length,
  );
  assert.equal(counts.verified_independent_adopters_in_recorded_rows, 0);
  assert.equal("declaring_files" in counts, false);
  assert.equal("declaring_worktrees" in counts, false);
  assert.equal("distinct_projects" in counts, false);
  assert.equal("independent_adopters" in counts, false);
  assert.match(census.what_this_is, /not an exhaustive discovery result/);
  assert.match(counts.selection_scope, /Absence from this record means nothing/);
  assert.match(counts.repository_identity_rule, /does not verify/);
  for (const entry of census.recorded_declarations) {
    assert.equal(typeof entry.origin_account_label, "string");
    assert.equal("owner_account" in entry, false);
    assert.equal("local_path" in entry, false);
  }
});
