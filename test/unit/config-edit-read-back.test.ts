// [LAW:verifiable-goals] The config editor and the loader read one file by
// one set of rules: what the editor writes, the live loader reads back as
// written, comments included, and a text one refuses the other refuses in the
// same words. A click on a file the editor refuses is refused naming the
// file, and nothing is written.

import JSON5 from "json5";
import { SETTINGS_ANCHOR, FPS_SEG } from "../../src/config/door";
import {
  applyChanges,
  diffChanges,
  invertChanges,
} from "../../src/config/config-changes";
import type { Layer } from "../../src/config/config-snapshot";
import { contentOfText } from "../../src/config/config-snapshot";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { placementId, walkNodes } from "../../src/config/dsl-types";
import { presetRoot } from "../../src/config/presets";
import { loadSnapshot } from "../../src/config/dsl-loader";
import {
  deleteValue,
  EMPTY_DOCUMENT,
  HOLDS_NO_VALUE,
  insertValue,
  JSON5_DIALECT,
  setValue,
  type Path,
} from "../../src/config/json5-edit";
import type { Advisory } from "../../src/config/loader/diagnostics";
import { ConfigError } from "../../src/config/loader/diagnostics";
import {
  deleteValues,
  readDeclared,
  writePreset,
  writeValues,
  writeDrafts,
  type EditStore,
  type WriteLayer,
} from "../../src/renderer/config-file-store";
import { BadVerbArgs } from "../../src/daemon/foundations/verb-error";

const HOME = "/home/u";
const USER = "/home/u/.config/cc-candybar/config.json5";
const PROJECT = "/p/.cc-candybar.json5";

const snapshotOf = (chain: readonly Layer[]) => ({
  chain,
  repo: null,
  plugins: [],
  strays: [],
  checkout: null,
  notices: [],
  watch: null,
});

// The live loader over the user's file holding `text`, as a click's commit
// loads it: the config the bar would draw, and what the load warned.
function load(text: string) {
  const warnings: Advisory[] = [];
  const { config } = loadSnapshot(
    snapshotOf([
      { role: "user", path: USER, content: contentOfText(text), listed: {} },
    ]),
    HOME,
    DEFAULT_DSL_CONFIG,
    { warned: (w) => warnings.push(...w) },
  );
  return { config, warnings };
}

// The files a load of `text` as the user's leaves out.
function brokenIn(text: string) {
  return loadSnapshot(
    snapshotOf([
      { role: "user", path: USER, content: contentOfText(text), listed: {} },
    ]),
    HOME,
    DEFAULT_DSL_CONFIG,
    { warned: () => {} },
  ).broken;
}

// A click over a chain of files, lowest first (the user's, then the
// project's): the layer it writes, and what it recorded writing.
function click(files: ReadonlyArray<readonly [string, string | null]>) {
  const recorded: Array<readonly [string, string]> = [];
  const store: EditStore = {
    read: (file) =>
      contentOfText(files.find(([path]) => path === file)?.[1] ?? null),
    record: (file, _before, after) => recorded.push([file, after]),
  };
  const chain: Layer[] = files.map(([path, text], i) => ({
    role: i === 0 ? "user" : "project",
    path,
    content: contentOfText(text),
    listed: {},
  }));
  const layer = (path: string): WriteLayer => ({
    ...chain.find((l) => l.path === path)!,
    snapshot: snapshotOf(chain),
    home: HOME,
  });
  return { store, recorded, layer };
}

// What a text that holds nothing but whitespace and comments looks like,
// line endings and an unterminated last line included.
const NO_VALUE = ["", "  \n", "\r\n", "// note\n", "// note", "/* note */\n"];

describe("a file that holds no value", () => {
  test.each(NO_VALUE)(
    "%j: the loader leaves it out in the words the editor refuses it in",
    (text) => {
      const [broken] = brokenIn(text);
      expect(broken).toBeInstanceOf(ConfigError);
      expect(broken?.message).toContain(HOLDS_NO_VALUE);
      expect(() =>
        setValue(text, ["globals", "padding"], "3", JSON5_DIALECT),
      ).toThrow(HOLDS_NO_VALUE);
      expect(() =>
        insertValue(text, ["globals"], "{}", JSON5_DIALECT, null),
      ).toThrow(HOLDS_NO_VALUE);
      expect(() => deleteValue(text, ["globals"])).toThrow(HOLDS_NO_VALUE);
    },
  );

  test.each(NO_VALUE)(
    "%j: a click on it is refused naming the file, and nothing is written",
    (text) => {
      const { store, recorded, layer } = click([[USER, text]]);
      for (const act of [
        () => writeValues(store, layer(USER), [["padding", "3"]]),
        () => deleteValues(store, layer(USER), ["padding"]),
        () => readDeclared(USER, text, "padding"),
      ]) {
        expect(act).toThrow(BadVerbArgs);
        expect(act).toThrow(`refused: ${USER}: ${HOLDS_NO_VALUE}`);
      }
      expect(recorded).toEqual([]);
    },
  );

  // The layer above is left out of the bar and named on it; a new preset's
  // name avoids every name its text spells, so the save lands.
  test("a save-as-preset lands under a layer above that holds no value", () => {
    const { store, recorded, layer } = click([
      [USER, "{}\n"],
      [PROJECT, "  \n"],
    ]);
    writePreset(store, layer(USER), "default", {}, [], []);
    expect(recorded.map(([file]) => file)).toEqual([USER]);
  });
});

describe("a file that does not exist", () => {
  test("a click writes a document the loader reads the value from", () => {
    const { store, recorded, layer } = click([[USER, null]]);
    writeValues(store, layer(USER), [["padding", "3"]]);
    expect(recorded).toEqual([
      [USER, `{\n  globals: {\n    padding: 3,\n  },\n}\n`],
    ]);
    const { config, warnings } = load(recorded[0]![1]);
    expect(config.globals.padding).toBe(3);
    expect(warnings).toEqual([]);
  });

  test("a reset there writes nothing", () => {
    const { store, recorded, layer } = click([[USER, null]]);
    deleteValues(store, layer(USER), ["padding"]);
    expect(recorded).toEqual([]);
  });

  test("the empty document it starts from is the one an edit to {} writes", () => {
    const edit = (text: string) =>
      setValue(text, ["globals", "padding"], "3", JSON5_DIALECT);
    expect(edit(EMPTY_DOCUMENT)).toBe(edit("{}\n"));
  });
});

// JSON5 ends a `//` comment at any line terminator. Read past one, the
// document after it is hidden in the comment.
describe("a line comment ends where JSON5 ends it", () => {
  test.each(["\r", " ", " "])(
    "a comment ended by %j: the editor edits the document after it, and the loader reads the edit",
    (eol) => {
      const text = `{ // note${eol} globals: { padding: 1 } }\n`;
      const after = setValue(text, ["globals", "padding"], "3", JSON5_DIALECT);
      expect(after).toBe(`{ // note${eol} globals: { padding: 3 } }\n`);
      expect(load(after)).toEqual({
        config: expect.objectContaining({
          globals: expect.objectContaining({ padding: 3 }),
        }),
        warnings: [],
      });
    },
  );

  test("a comment ended by a carriage return before the document is not a file that holds no value", () => {
    expect(
      load("// note\r{ globals: { padding: 4 } }\n").config.globals.padding,
    ).toBe(4);
  });
});

// [LAW:behavior-not-structure] Each container holds only the user's comment;
// the edit adds a key, the comment stays in the bytes, and the loader reads
// the key.
describe("an insert into an object whose only content is a comment", () => {
  const PADDING = ["globals", "padding"] as const;
  test.each([
    [
      "a line comment on the brace's line",
      "{ // the user's note\n}\n",
      "{ // the user's note\n  globals: {\n    padding: 3,\n  },\n}\n",
    ],
    [
      "a line comment on its own line",
      "{\n  // the user's note\n}\n",
      "{\n  // the user's note\n  globals: {\n    padding: 3,\n  },\n}\n",
    ],
    [
      "a block comment inline",
      "{ /* the user's note */ }\n",
      "{ /* the user's note */\n  globals: {\n    padding: 3,\n  },\n}\n",
    ],
    [
      "two comments",
      "{\n  // one\n  /* two */\n}\n",
      "{\n  // one\n  /* two */\n  globals: {\n    padding: 3,\n  },\n}\n",
    ],
    [
      "a nested object",
      "{\n  globals: {\n    // the user's note\n  },\n}\n",
      "{\n  globals: {\n    // the user's note\n    padding: 3,\n  },\n}\n",
    ],
    [
      "CRLF line endings",
      "{\r\n  // the user's note\r\n}\r\n",
      "{\r\n  // the user's note\r\n  globals: {\r\n    padding: 3,\r\n  },\r\n}\r\n",
    ],
  ])("%s", (_, text, written) => {
    const after = setValue(text, PADDING, "3", JSON5_DIALECT);
    expect(after).toBe(written);
    expect(load(after)).toEqual({
      config: expect.objectContaining({
        globals: expect.objectContaining({ padding: 3 }),
      }),
      warnings: [],
    });
  });

  test("an insert keeps the comment, as a click's change carries it to the host", () => {
    const text = "{ // the user's note\n}\n";
    const inserted = insertValue(
      text,
      ["globals"],
      "{ padding: 3 }",
      JSON5_DIALECT,
      null,
    );
    expect(inserted).toBe(
      "{ // the user's note\n  globals: { padding: 3 },\n}\n",
    );
    expect(
      applyChanges(text, [
        {
          op: "insert",
          at: ["globals"],
          text: "{ padding: 3 }",
          precedes: null,
        },
      ]),
    ).toEqual({ kind: "applied", text: inserted });
    expect(load(inserted).config.globals.padding).toBe(3);
  });

  test("a click keeps the comment", () => {
    const text = "{\n  globals: {\n    // keep me\n  },\n}\n";
    const { store, recorded, layer } = click([[USER, text]]);
    writeValues(store, layer(USER), [["padding", "3"]]);
    expect(recorded).toEqual([
      [USER, "{\n  globals: {\n    // keep me\n    padding: 3,\n  },\n}\n"],
    ]);
    expect(load(recorded[0]![1]).config.globals.padding).toBe(3);
  });
});

const addressed = (id: string, settings: object) =>
  JSON.stringify({ placements: { [id]: { [id]: settings } } });

// The settings a loaded bar resolves for the placement `id` in `preset`.
const settingsAt = (
  config: Parameters<typeof presetRoot>[0],
  id: string,
  preset = "default",
) =>
  [...walkNodes(presetRoot(config, preset).node)].flatMap((node) =>
    node.kind === "segment" && placementId(node) === id ? [node.settings] : [],
  )[0];

test("an inherited addressed style must exist in the final catalogue", () => {
  const user = addressed(SETTINGS_ANCHOR, { paletteStyle: "projectStyle" });
  const loaded = (project: string) =>
    loadSnapshot(
      click([
        [USER, user],
        [PROJECT, project],
      ]).layer(USER).snapshot,
      HOME,
      DEFAULT_DSL_CONFIG,
      { warned: () => {} },
    );
  expect(
    loaded("{}").broken.map(({ file, message }) => [file, message]),
  ).toEqual([[USER, expect.stringMatching(/paletteStyle.*projectStyle/)]]);
  expect(loaded("{styles:{projectStyle:{}}}").broken).toEqual([]);
});

// A save drawn at the user level: nothing a bar draws there is left unsettled.
const settles = () => [];

// The bar's own cell, given a setting by address: no layout places it.
const cellPin = (id: string, setting: string, value: string) => ({
  id,
  segment: id,
  setting,
  value,
  places: [{ preset: "default", arrangedAt: null }],
});

// A save drawn at the level it writes returns the bar at that level: what a
// more specific level sets over it is the whole bar's to draw, never a refusal.
test.each([{ theme: "nord" }, { shade: "deepest" }])(
  "a save lands a user shade in the user's file under a project address holding %j",
  (project) => {
    const saved = click([
      [USER, "{presets:{default:{}}}"],
      [PROJECT, addressed(SETTINGS_ANCHOR, project)],
    ]);
    const level = writeDrafts(
      saved.store,
      saved.layer(USER),
      [],
      [cellPin(SETTINGS_ANCHOR, "shade", "muted")],
      "user",
      settles,
    );
    expect(settingsAt(level, SETTINGS_ANCHOR)).toEqual({ shade: "muted" });
    expect(saved.recorded.map(([file]) => file)).toEqual([USER]);
    expect(JSON5.parse(saved.recorded[0]![1])).toEqual({
      presets: { default: {} },
      ...JSON.parse(addressed(SETTINGS_ANCHOR, { shade: "muted" })),
    });
  },
);

// The project sets padding 2 over the user's file. A save of padding 3 to
// the user's file promises the bar it was drawn on draws 3 once it lands:
// drawn at every level, the project's 2 would still show, so it is refused
// before anything is recorded; drawn at the user level, it lands.
describe("a save of a value a level above sets", () => {
  const saving = (at: "every" | "user") => {
    const saved = click([
      [USER, "{}"],
      [PROJECT, "{globals:{padding:2}}"],
    ]);
    const write = () =>
      writeDrafts(
        saved.store,
        saved.layer(USER),
        [["padding", "3"]],
        [],
        at,
        (bar) => (bar.globals.padding === 3 ? [] : ["padding"]),
      );
    return { write, recorded: saved.recorded };
  };

  test("drawn at every level, is refused before it is recorded", () => {
    const { write, recorded } = saving("every");
    expect(write).toThrow(
      /the bar drawn at every level would still differ from your picks on padding/,
    );
    expect(recorded).toEqual([]);
  });

  test("drawn at the level it writes, lands and returns that level's bar", () => {
    const { write, recorded } = saving("user");
    expect(write().globals.padding).toBe(3);
    expect(recorded.map(([file]) => file)).toEqual([USER]);
  });
});

test.each([
  null,
  "{}",
  "{placements:{}}",
  `{placements:{"${SETTINGS_ANCHOR}": { "${SETTINGS_ANCHOR}": {} }}}`,
])(
  "the first addressed pin in %s undoes independently of later edits",
  (before) => {
    const at: Path = ["placements", SETTINGS_ANCHOR, SETTINGS_ANCHOR, "shade"];
    const saved = setValue(
      before ?? EMPTY_DOCUMENT,
      at,
      '"muted"',
      JSON5_DIALECT,
    );
    const changes = diffChanges(before, saved);
    expect(changes.map((c) => c.at)).toEqual([at]);
    expect(applyChanges(before, changes)).toEqual({
      kind: "applied",
      text: saved,
    });
    expect(applyChanges(saved, invertChanges(changes))).toEqual({
      kind: "applied",
      text: before,
    });
    const edit = (text: string, id: string, key: string) =>
      setValue(text, ["placements", id, id, key], '"nord"', JSON5_DIALECT);
    for (const id of [SETTINGS_ANCHOR, FPS_SEG]) {
      const later = edit(saved, id, "theme");
      const undo = applyChanges(later, invertChanges(changes));
      if (undo.kind !== "applied" || undo.text === null)
        throw Error(JSON.stringify(undo));
      expect(JSON5.parse(undo.text)).toEqual(
        JSON5.parse(edit(before ?? EMPTY_DOCUMENT, id, "theme")),
      );
      const redo = applyChanges(undo.text, changes);
      if (redo.kind !== "applied" || redo.text === null)
        throw Error(JSON.stringify(redo));
      expect(JSON5.parse(redo.text)).toEqual(JSON5.parse(later));
    }
    expect(
      applyChanges(
        edit(saved, SETTINGS_ANCHOR, "shade"),
        invertChanges(changes),
      ).kind,
    ).toBe("moved");
  },
);

test("saving concert to the user layer copies the project's shown layout", () => {
  const user = '{presets:{concert:{root:"model"}}}';
  const project =
    '{presets:{concert:{root:{h:[{seg:"directory",id:"dir",settings:{shade:"deepest"}}]}}}}';
  const { store, recorded, layer } = click([
    [USER, user],
    [PROJECT, project],
  ]);
  const { name } = writePreset(store, layer(USER), "concert", {}, [], []);
  expect(JSON5.parse(recorded[0]![1]).presets[name].root).toEqual(
    JSON5.parse(project).presets.concert.root,
  );
});

test("a save with global and addressed drafts keeps separate guards for both cells", () => {
  const before = "{}";
  const target = click([[USER, before]]);
  writeDrafts(
    target.store,
    target.layer(USER),
    [["padding", "3"]],
    [
      cellPin(SETTINGS_ANCHOR, "shade", "muted"),
      cellPin(FPS_SEG, "shade", "muted"),
    ],
    "user",
    settles,
  );
  const saved = target.recorded[0]![1];
  const changes = diffChanges(before, saved);
  expect(changes.map((c) => c.at)).toEqual(
    expect.arrayContaining([
      ["placements", SETTINGS_ANCHOR, SETTINGS_ANCHOR, "shade"],
      ["placements", FPS_SEG, FPS_SEG, "shade"],
    ]),
  );
  const later = setValue(
    saved,
    ["placements", FPS_SEG, FPS_SEG, "theme"],
    '"nord"',
    JSON5_DIALECT,
  );
  const undo = applyChanges(later, invertChanges(changes));
  if (undo.kind !== "applied" || undo.text === null)
    throw Error(JSON.stringify(undo));
  expect(JSON5.parse(undo.text)).toEqual({
    placements: { [FPS_SEG]: { [FPS_SEG]: { theme: "nord" } } },
  });
});

test("a preset saved below an inherited project row carries its placement and its draft into a fresh load", () => {
  const user = '{root:"model",presets:{concert:{}}}';
  const project =
    '{root:{h:[{seg:"directory",id:"dir",settings:{shade:"muted"}}]}}';
  const { store, recorded, layer } = click([
    [USER, user],
    [PROJECT, project],
  ]);
  const { name } = writePreset(
    store,
    layer(USER),
    "concert",
    {},
    [],
    [{ id: "dir", setting: "theme", value: "nord" }],
  );
  const text = recorded[0]![1];
  const config = load(text).config;
  const settings = { shade: "muted", theme: "nord" };
  expect(JSON5.parse(text).presets[name].root).toEqual({
    v: [{ h: [{ seg: "directory", id: "dir", settings }] }],
  });
  expect(settingsAt(config, "dir", name)).toEqual(settings);

  // The copy is the user's own row now, so a save to the user's file writes
  // its node in place; the bar's own cell, which no row places, by address.
  const fresh = click([[USER, text]]);
  writeDrafts(
    fresh.store,
    fresh.layer(USER),
    [],
    [
      {
        id: "dir",
        segment: "directory",
        setting: "shade",
        value: "deepest",
        places: [{ preset: name, arrangedAt: "user" }],
      },
      cellPin(SETTINGS_ANCHOR, "theme", "dracula"),
    ],
    "user",
    settles,
  );
  const updated = fresh.recorded[0]![1];
  const reloaded = load(updated).config;
  expect(settingsAt(reloaded, "dir", name)).toEqual({
    shade: "deepest",
    theme: "nord",
  });
  expect(settingsAt(reloaded, SETTINGS_ANCHOR, name)).toEqual({
    theme: "dracula",
  });
  expect(JSON5.parse(updated).presets.concert).toEqual({});
});

// A save to a level whose own layout does not place the node the bar wears
// writes by address, never copying a row down: the user's file gains no
// layout, and the project's row keeps drawing with the user's value on it.
test("a save under a project's row writes by address, not a copied row", () => {
  const project =
    '{root:{h:[{seg:"directory",id:"dir",settings:{shade:"muted"}}]}}';
  const saved = click([
    [USER, "{}"],
    [PROJECT, project],
  ]);
  const bar = writeDrafts(
    saved.store,
    saved.layer(USER),
    [],
    [
      {
        id: "dir",
        segment: "directory",
        setting: "theme",
        value: "nord",
        places: [{ preset: "default", arrangedAt: "project" }],
      },
    ],
    "every",
    settles,
  );
  expect(JSON5.parse(saved.recorded[0]![1])).toEqual({
    placements: { dir: { directory: { theme: "nord" } } },
  });
  expect(settingsAt(bar, "dir")).toEqual({ shade: "muted", theme: "nord" });
});

// One address, placed by two presets whose nodes two levels arranged: the
// save decides one form for the address in the file it writes.
test("a pick on an address two levels arrange lands by address alone, and both presets draw it", () => {
  const user = '{root:{h:[{seg:"directory",id:"dir"}]}}';
  const project =
    '{presets:{mine:{root:{h:[{seg:"directory",id:"dir",settings:{theme:"dracula"}}]}}}}';
  const saved = click([
    [USER, user],
    [PROJECT, project],
  ]);
  const bar = writeDrafts(
    saved.store,
    saved.layer(PROJECT),
    [],
    [
      {
        id: "dir",
        segment: "directory",
        setting: "theme",
        value: "nord",
        places: [
          { preset: "mine", arrangedAt: "project" },
          { preset: "default", arrangedAt: "user" },
        ],
      },
    ],
    "every",
    settles,
  );
  const written = JSON5.parse(saved.recorded[0]![1]);
  expect(written.placements).toEqual({ dir: { directory: { theme: "nord" } } });
  expect(written.presets.mine.root.h[0]).toEqual({
    seg: "directory",
    id: "dir",
  });
  expect(settingsAt(bar, "dir", "mine")).toEqual({ theme: "nord" });
  expect(settingsAt(bar, "dir", "default")).toEqual({ theme: "nord" });
});

test("a pick on an address only the written file arranges lands on its nodes alone", () => {
  const project =
    '{placements:{dir:{directory:{shade:"muted"}}},presets:{mine:{root:{h:[{seg:"directory",id:"dir"}]}}}}';
  const saved = click([
    [USER, "{}"],
    [PROJECT, project],
  ]);
  writeDrafts(
    saved.store,
    saved.layer(PROJECT),
    [],
    [
      {
        id: "dir",
        segment: "directory",
        setting: "theme",
        value: "nord",
        places: [{ preset: "mine", arrangedAt: "project" }],
      },
    ],
    "every",
    settles,
  );
  const written = JSON5.parse(saved.recorded[0]![1]);
  expect(written.placements).toEqual({
    dir: { directory: { shade: "muted" } },
  });
  expect(written.presets.mine.root.h[0].settings).toEqual({ theme: "nord" });
});
