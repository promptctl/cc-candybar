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
import { walkNodes } from "../../src/config/dsl-types";
import { presetRoot } from "../../src/config/presets";
import { loadSnapshot } from "../../src/config/dsl-loader";
import {
  deleteValue,
  EMPTY_DOCUMENT,
  HOLDS_NO_VALUE,
  insertValue,
  JSON5_DIALECT,
  setValue,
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
    "%j: the loader refuses it in the words the editor refuses it in",
    (text) => {
      expect(() => load(text)).toThrow(ConfigError);
      expect(() => load(text)).toThrow(HOLDS_NO_VALUE);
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

  test("a save-as-preset under a layer above that holds no value is refused naming that layer", () => {
    const { store, recorded, layer } = click([
      [USER, "{}\n"],
      [PROJECT, "  \n"],
    ]);
    const save = () => writePreset(store, layer(USER), "default", {}, [], []);
    expect(save).toThrow(BadVerbArgs);
    expect(save).toThrow(`${PROJECT}, above ${USER}, does not load`);
    expect(save).toThrow(HOLDS_NO_VALUE);
    expect(recorded).toEqual([]);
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

const presetLook = (settings: object) =>
  JSON.stringify({
    presets: { default: { fixedPlacements: { [SETTINGS_ANCHOR]: settings } } },
  });

test("an inherited fixed style must exist in the final catalogue", () => {
  const user = presetLook({ paletteStyle: "projectStyle" });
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
  expect(() => loaded("{}")).toThrow(/paletteStyle.*projectStyle/);
  expect(() => loaded("{styles:{projectStyle:{}}}")).not.toThrow();
});

// A save drawn at the user level: nothing a bar draws there is left unsettled.
const settles = () => [];

// A save drawn at the level it writes returns the bar at that level: what a
// more specific level sets over it is the whole bar's to draw, never a refusal.
test.each([{ theme: "nord" }, { shade: "deepest" }])(
  "a save lands a user shade in the user's file under a project preset holding %j",
  (project) => {
    const pin = {
      preset: "default",
      id: SETTINGS_ANCHOR,
      setting: "shade",
      value: "muted",
    };
    const saved = click([
      [USER, "{presets:{default:{}}}"],
      [PROJECT, presetLook(project)],
    ]);
    const level = writeDrafts(
      saved.store,
      saved.layer(USER),
      [],
      [pin],
      "user",
      settles,
    );
    expect(level.presets.default!.fixedPlacements![SETTINGS_ANCHOR]).toEqual({
      shade: "muted",
    });
    expect(saved.recorded.map(([file]) => file)).toEqual([USER]);
    expect(JSON5.parse(saved.recorded[0]![1])).toEqual(
      JSON.parse(presetLook({ shade: "muted" })),
    );
  },
);

// The user's file names a preset only the project declares: the whole chain
// loads, and the user level, which that level's view draws, does not. A save
// to it promises that level holds the picks, so it is refused before the
// click records anything.
test("a save to a level whose files do not load is refused before it is recorded", () => {
  const saved = click([
    [USER, '{globals:{preset:"proj"}}'],
    [PROJECT, "{presets:{proj:{}}}"],
  ]);
  expect(() =>
    writeDrafts(
      saved.store,
      saved.layer(USER),
      [["padding", "3"]],
      [],
      "user",
      settles,
    ),
  ).toThrow(/the files up to the user level do not load .*"proj"/s);
  expect(saved.recorded).toEqual([]);
});

// The project sets padding 2 over the user's file. A save of padding 3 to
// the user's file promises the bar it was drawn on draws 3 once it lands:
// drawn at every level, the project's 2 would still show, so it is refused
// before anything is recorded; drawn at the user level, it lands.
// Every session outside the project reads the user's file without the
// project's above it, so no write may leave that file loading only with it.
describe("a write to a file with a level above it", () => {
  test("is refused when the file would load only with that level", () => {
    const saved = click([
      [USER, "{}"],
      [PROJECT, "{presets:{proj:{}}}"],
    ]);
    expect(() =>
      writeValues(saved.store, saved.layer(USER), [["preset", "proj"]]),
    ).toThrow(/config\.json5 would not load without the levels above it .*"proj"/s);
    expect(saved.recorded).toEqual([]);
  });

  test("is not blamed for a file that already loaded only with that level", () => {
    const saved = click([
      [USER, '{globals:{preset:"proj"}}'],
      [PROJECT, "{presets:{proj:{}}}"],
    ]);
    writeValues(saved.store, saved.layer(USER), [["padding", "3"]]);
    expect(saved.recorded.map(([file]) => file)).toEqual([USER]);
  });
});

describe("a save of a value a level above sets", () => {
  const saving = (at: "every" | "user") => {
    const saved = click([
      [USER, "{}"],
      [PROJECT, "{globals:{padding:2}}"],
    ]);
    const write = () =>
      writeDrafts(saved.store, saved.layer(USER), [["padding", "3"]], [], at, (bar) =>
        bar.globals.padding === 3 ? [] : ["padding"],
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
  "{presets:{default:{}}}",
  "{presets:{default:{fixedPlacements:{}}}}",
])(
  "the first fixed pin in %s undoes independently of later edits",
  (before) => {
    const at = [
      "presets",
      "default",
      "fixedPlacements",
      SETTINGS_ANCHOR,
      "shade",
    ];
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
      setValue(text, [...at.slice(0, 3), id, key], '"nord"', JSON5_DIALECT);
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

test("saving concert to the user layer copies the project's shown layout and fixed look", () => {
  const user =
    '{presets:{concert:{root:"model",fixedPlacements:{"candybar.menu":{theme:"nord"}}}}}';
  const project =
    '{presets:{concert:{root:{h:[{seg:"directory",id:"dir",settings:{shade:"deepest"}}]},fixedPlacements:{"candybar.menu":{shade:"muted"}}}}}';
  const { store, recorded, layer } = click([
    [USER, user],
    [PROJECT, project],
  ]);
  const { name } = writePreset(store, layer(USER), "concert", {}, [], []);
  const saved = load(recorded[0]![1]).config.presets[name]!;
  expect(JSON5.parse(recorded[0]![1]).presets[name].root).toEqual(
    JSON5.parse(project).presets.concert.root,
  );
  expect(saved.fixedPlacements![SETTINGS_ANCHOR]).toEqual({
    theme: "nord",
    shade: "muted",
  });
});

test("a save with global and fixed drafts keeps separate guards for both fixed cells", () => {
  const before = "{}";
  const target = click([[USER, before]]);
  const pin = (id: string) => ({
    preset: "default",
    id,
    setting: "shade",
    value: "muted",
  });
  writeDrafts(
    target.store,
    target.layer(USER),
    [["padding", "3"]],
    [pin(SETTINGS_ANCHOR), pin(FPS_SEG)],
    "user",
    settles,
  );
  const saved = target.recorded[0]![1];
  const changes = diffChanges(before, saved);
  const fixed = ["presets", "default", "fixedPlacements"];
  expect(changes.map((c) => c.at)).toEqual(
    expect.arrayContaining([
      [...fixed, SETTINGS_ANCHOR, "shade"],
      [...fixed, FPS_SEG, "shade"],
    ]),
  );
  const later = setValue(
    saved,
    [...fixed, FPS_SEG, "theme"],
    '"nord"',
    JSON5_DIALECT,
  );
  const undo = applyChanges(later, invertChanges(changes));
  if (undo.kind !== "applied" || undo.text === null)
    throw Error(JSON.stringify(undo));
  expect(JSON5.parse(undo.text)).toEqual({
    presets: { default: { fixedPlacements: { [FPS_SEG]: { theme: "nord" } } } },
  });
});

test("a preset saved below an inherited project row carries its placement and its draft into a fresh load", () => {
  const user = '{root:"model",presets:{concert:{}}}';
  const project =
    '{root:{h:[{seg:"directory",id:"dir",settings:{shade:"muted"}}]},presets:{concert:{fixedPlacements:{"candybar.menu":{shade:"deepest"}}}}}';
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
  const directory = (state: typeof config) =>
    [...walkNodes(presetRoot(state, name).node)].find(
      (node) => node.kind === "segment" && node.id === "dir",
    );
  expect(directory(config)).toMatchObject({ name: "directory", settings });
  expect(config.presets[name]!.fixedPlacements![SETTINGS_ANCHOR]).toEqual({
    shade: "deepest",
  });

  const fresh = click([[USER, text]]);
  writeDrafts(
    fresh.store,
    fresh.layer(USER),
    [],
    [
      { preset: name, id: "dir", setting: "shade", value: "deepest" },
      { preset: name, id: SETTINGS_ANCHOR, setting: "theme", value: "dracula" },
    ],
    "user",
    settles,
  );
  const updated = fresh.recorded[0]![1];
  const reloaded = load(updated).config;
  expect(directory(reloaded)).toMatchObject({
    name: "directory",
    settings: { shade: "deepest", theme: "nord" },
  });
  expect(reloaded.presets[name]!.fixedPlacements![SETTINGS_ANCHOR]).toEqual({
    shade: "deepest",
    theme: "dracula",
  });
  expect(JSON5.parse(updated).presets.concert).toEqual({});
});
