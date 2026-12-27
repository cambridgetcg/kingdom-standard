import assert from "node:assert/strict";
import test from "node:test";

import { parseKingdomCardAdopts } from "./kingdom-card.mjs";

const parse = (text) => parseKingdomCardAdopts(Buffer.from(text));

test("the shared card parser accepts only the two canonical adoption shapes", () => {
  assert.deepEqual(
    parse(
      "name: fixture\nadopts: [kingdom.foundation/0.2, kingdom.standard/1.0]\n",
    ),
    {
      state: "parsed",
      adopts: ["kingdom.foundation/0.2", "kingdom.standard/1.0"],
    },
  );
  assert.deepEqual(
    parse(
      [
        "name: fixture",
        "adopts: # the chosen exact releases",
        "  - kingdom.foundation/0.2 # foundation",
        "  - kingdom.standard/1.0",
        "",
      ].join("\n"),
    ),
    {
      state: "parsed",
      adopts: ["kingdom.foundation/0.2", "kingdom.standard/1.0"],
    },
  );
});

test("YAML separators and comments cannot create a false declaration", () => {
  for (const text of [
    "adopts:[kingdom.foundation/0.2]\n",
    "adopts:#not-a-mapping-comment\n  - kingdom.foundation/0.2\n",
    "adopts:\n  - kingdom.foundation/0.2#part-of-the-scalar\n",
    "adopts: [kingdom.foundation/0.2]#not-a-comment\n",
  ]) {
    assert.equal(parse(text).state, "unparsed", text);
  }
});

test("blank-looking lines cannot hide excluded controls, code points, or tabs", () => {
  for (const hiddenLine of [
    "# comment\u0000",
    "# comment\u0007",
    "# comment\u007f",
    "# comment\u0080",
    "# comment\u0084",
    "# comment\u0085",
    "# comment\u0086",
    "# comment\u009f",
    "# comment\ufffe",
    "# comment\uffff",
    "\t",
    "\t# comment",
  ]) {
    const text =
      `adopts: [kingdom.foundation/0.2]\n${hiddenLine}\n`;
    assert.equal(parse(text).state, "unparsed", JSON.stringify(hiddenLine));
  }
});

test("identifiers are unique and use one canonical namespace slash", () => {
  for (const text of [
    "adopts: [kingdom.foundation/0.2, kingdom.foundation/0.2]\n",
    "adopts: [Kingdom.foundation/0.2]\n",
    "adopts: [kingdom/foundation/0.2]\n",
  ]) {
    assert.equal(parse(text).state, "unparsed", text);
  }
});

test("missing adoption and invalid UTF-8 remain distinct unknown inputs", () => {
  assert.deepEqual(parse("name: fixture\n"), {
    state: "not-declared",
    adopts: null,
  });
  assert.deepEqual(parseKingdomCardAdopts(Buffer.from([0xff])), {
    state: "invalid-utf8",
    adopts: null,
  });
});
