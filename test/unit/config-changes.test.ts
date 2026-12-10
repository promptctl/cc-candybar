// [LAW:verifiable-goals] A config write as data: the changes a diff makes
// rebuild what was written byte for byte and their inverse rebuilds what was
// read, a setting that moved refuses the whole list naming where, and a write
// elsewhere in the file refuses nothing.

import {
  applyChanges,
  diffChanges,
  invertChanges,
  undecodedTexts,
} from "../../src/config/config-changes";

const BEFORE = `{
  // the user's own
  globals: {
    padding: 1, // tight
    theme: "dusk",
    separator: " ",
  },
  presets: { calm: { padding: 2 } },
}
`;

// Each pair is a write a settings click makes; the diff must carry it whole.
const WRITES: ReadonlyArray<readonly [string, string | null, string | null]> = [
  ["a value set in place", BEFORE, BEFORE.replace("padding: 1", "padding: 3")],
  [
    "a key added last",
    BEFORE,
    BEFORE.replace(`separator: " ",`, `separator: " ",\n    shade: "dark",`),
  ],
  [
    "a key removed from the middle",
    BEFORE,
    BEFORE.replace(`    theme: "dusk",\n`, ""),
  ],
  [
    "a key restored to the middle",
    BEFORE.replace(`    theme: "dusk",\n`, ""),
    BEFORE,
  ],
  [
    "a key restored first",
    BEFORE.replace("    padding: 1, // tight\n", ""),
    BEFORE,
  ],
  [
    "a preset copied",
    BEFORE,
    BEFORE.replace("presets: {", "presets: { mine: { padding: 3 },"),
  ],
  [
    "two neighbouring keys removed",
    BEFORE,
    BEFORE.replace(`    theme: "dusk",\n    separator: " ",\n`, ""),
  ],
  [
    "two neighbouring keys restored",
    BEFORE.replace(`    theme: "dusk",\n    separator: " ",\n`, ""),
    BEFORE,
  ],
  [
    "a key removed from an inline object",
    "{ a: 1, b: 2, c: 3 }\n",
    "{ a: 1, c: 3 }\n",
  ],
  ["keys reordered", "{\n  a: 1,\n  b: 2,\n}\n", "{\n  b: 2,\n  a: 1,\n}\n"],
  [
    "a comment outside the root edited",
    `// one\n${BEFORE}`,
    `// two\n${BEFORE}`,
  ],
  ["a file created", null, BEFORE],
  ["a file deleted", BEFORE, null],
  ["a file that does not parse, fixed", "{ globals: ", BEFORE],
];

// What each write's diff changes, by address: as narrow as rebuilds. The
// rebuild tests alone pass when a diff widens, since a wider change rebuilds
// too; this pins how narrow each one is. A first member restored with a
// comment on its line does not rebuild member by member, so `globals` is
// changed whole.
const ADDRESSES: Readonly<Record<string, readonly string[]>> = {
  "a value set in place": ["replace globals.padding"],
  "a key added last": ["insert globals.shade"],
  "a key removed from the middle": ["remove globals.theme"],
  "a key restored to the middle": ["insert globals.theme"],
  "a key restored first": ["replace globals"],
  "a preset copied": ["insert presets.mine"],
  "two neighbouring keys removed": [
    "remove globals.theme",
    "remove globals.separator",
  ],
  "two neighbouring keys restored": [
    "insert globals.theme",
    "insert globals.separator",
  ],
  "a key removed from an inline object": ["remove b"],
  "keys reordered": ["replace "],
  "a comment outside the root edited": ["replace "],
  "a file created": ["insert "],
  "a file deleted": ["remove "],
  "a file that does not parse, fixed": ["replace "],
};

describe("diffChanges", () => {
  test.each(WRITES)("%s changes only what it must", (name, before, after) => {
    expect(
      diffChanges(before, after).map(({ op, at }) => `${op} ${at.join(".")}`),
    ).toEqual(ADDRESSES[name]);
  });

  test.each(["", "  \n", "// editor is writing"])(
    "refuses a historical whole-file change to or from an incomplete document",
    (incomplete) => {
      for (const [before, after] of [
        [incomplete, BEFORE],
        [BEFORE, incomplete],
      ] as const)
        expect(applyChanges(before, diffChanges(before, after))).toMatchObject({
          kind: "incomplete",
          at: [],
        });
    },
  );

  test.each(WRITES)("%s rebuilds what was written", (_, before, after) => {
    expect(applyChanges(before, diffChanges(before, after))).toEqual({
      kind: "applied",
      text: after,
    });
  });

  // Undo writes the inverse of what a click changed, so it must give back
  // the file the click read, comments and commas included.
  test.each(WRITES)(
    "%s: the inverse rebuilds what was read",
    (_, before, after) => {
      expect(
        applyChanges(after, invertChanges(diffChanges(before, after))),
      ).toEqual({ kind: "applied", text: before });
    },
  );

  test.each(WRITES)(
    "%s: inverted twice is the change itself",
    (_, before, after) => {
      const changes = diffChanges(before, after);
      expect(invertChanges(invertChanges(changes))).toEqual(changes);
    },
  );

  // Each names the member it stood before, so undone last first, each goes
  // back in front of the one after it, and neither widens to `globals`.
  test("neighbouring keys removed are each a change at its own setting", () => {
    expect(
      diffChanges(
        BEFORE,
        BEFORE.replace(`    theme: "dusk",\n    separator: " ",\n`, ""),
      ),
    ).toEqual([
      {
        op: "remove",
        at: ["globals", "theme"],
        read: { kind: "value", text: `"dusk"` },
        precedes: "separator",
      },
      {
        op: "remove",
        at: ["globals", "separator"],
        read: { kind: "value", text: `" "` },
        precedes: null,
      },
    ]);
  });

  test("a restored key is a change at its own setting, not the whole file", () => {
    const changes = diffChanges(
      BEFORE.replace(`    theme: "dusk",\n`, ""),
      BEFORE,
    );
    expect(changes).toEqual([
      {
        op: "insert",
        at: ["globals", "theme"],
        text: `"dusk"`,
        precedes: "separator",
      },
    ]);
  });

  // An undo of the first setting written into `globals: {}` cannot rebuild the
  // braces by removing the member, so it is a change at `globals` alone.
  test("an object its members cannot rebuild is changed whole, and nothing wider", () => {
    const empty = "{\n  globals: {},\n  root: 'bar',\n}\n";
    const pinned = `{\n  globals: {\n    palette: "dracula",\n  },\n  root: 'bar',\n}\n`;
    const undo = diffChanges(pinned, empty);
    expect(undo).toEqual([
      {
        op: "replace",
        at: ["globals"],
        text: "{}",
        read: { kind: "value", text: `{\n  palette: "dracula",\n}` },
      },
    ]);
    const elsewhere = pinned.replace("'bar'", "'git'");
    expect(applyChanges(elsewhere, undo)).toEqual({
      kind: "applied",
      text: empty.replace("'bar'", "'git'"),
    });
  });

  test("no write is no change", () => {
    expect(diffChanges(BEFORE, BEFORE)).toEqual([]);
  });
});

describe("undecodedTexts", () => {
  test("names a setting's text that is not JSON5, and never the whole file's", () => {
    expect(
      undecodedTexts({
        op: "replace",
        at: ["globals", "theme"],
        text: '"dusk"',
        read: { kind: "value", text: '"nord' },
      }),
    ).toEqual(['"nord']);
    expect(
      undecodedTexts({
        op: "replace",
        at: [],
        text: BEFORE,
        read: { kind: "file", text: "{ globals: " },
      }),
    ).toEqual([]);
  });
});

describe("applyChanges", () => {
  const set = diffChanges(BEFORE, BEFORE.replace("padding: 1", "padding: 3"));

  test("lands over a write to another setting of the same file", () => {
    const elsewhere = BEFORE.replace(`theme: "dusk"`, `theme: "noon"`);
    expect(applyChanges(elsewhere, set)).toEqual({
      kind: "applied",
      text: elsewhere.replace("padding: 1", "padding: 3"),
    });
  });

  test("a setting only reformatted has not moved", () => {
    const reformatted = BEFORE.replace("padding: 1", "padding: 1.0");
    expect(applyChanges(reformatted, set).kind).toBe("applied");
  });

  test("refuses a setting that moved, naming it and both values", () => {
    expect(
      applyChanges(BEFORE.replace("padding: 1", "padding: 5"), set),
    ).toEqual({
      kind: "moved",
      at: ["globals", "padding"],
      read: { kind: "value", text: "1" },
      found: { kind: "value", text: "5" },
    });
  });

  test("refuses at the ancestor that stopped being an object", () => {
    const flattened = BEFORE.replace(/globals: \{[^}]*\}/, "globals: 3");
    expect(applyChanges(flattened, set)).toEqual({
      kind: "moved",
      at: ["globals"],
      read: "object",
      found: { kind: "value", text: "3" },
    });
  });

  test("refuses an insert whose setting someone else added", () => {
    const insert = diffChanges(
      BEFORE,
      BEFORE.replace(`separator: " ",`, `separator: " ",\n    shade: "dark",`),
    );
    const added = BEFORE.replace(
      `separator: " ",`,
      `separator: " ",\n    shade: "light",`,
    );
    expect(applyChanges(added, insert)).toMatchObject({
      kind: "moved",
      at: ["globals", "shade"],
      read: { kind: "absent" },
    });
  });

  test("refuses a setting in a file that no longer parses", () => {
    expect(applyChanges("{ globals: ", set)).toMatchObject({
      kind: "moved",
      at: [],
      read: "object",
    });
  });

  // A file that holds no value is no document, so no member of it is there to
  // change: a change finds the whole file where its ancestor should be.
  test.each(["", "  \n", "// note\n"])(
    "a member change to a file holding only %j finds the whole file",
    (blank) => {
      expect(
        applyChanges(blank, [
          { op: "insert", at: ["env"], text: `{ A: "1" }`, precedes: null },
        ]),
      ).toEqual({
        kind: "moved",
        at: [],
        read: "object",
        found: { kind: "file", text: blank },
      });
    },
  );
});

test("editing a placement endcap rebases over its other side and a reordered row", () => {
  const before = "{root:{h:['a','b']}}";
  const after = "{root:{h:[{seg:'a',settings:{leftEndcap:'prism'}},'b']}}";
  const concurrent = "{root:{h:['b',/* kept */{seg:'a',settings:{rightEndcap:'flame'}}]}}";
  const changes = diffChanges(before,after);
  const merged = applyChanges(concurrent,changes);
  if (merged.kind !== "applied" || !merged.text) throw new Error("disjoint changes refused");
  expect(merged.text).toContain("/* kept */");
  expect(merged.text).toContain("prism");
  expect(applyChanges(merged.text,invertChanges(changes))).toEqual({kind:"applied",text:concurrent});
  expect(applyChanges(concurrent.replace("rightEndcap","leftEndcap"),changes).kind).toBe("moved");
  expect(applyChanges(concurrent.replace("seg:'a'","id:'a',seg:'other'"),changes).kind).toBe("moved");
});
