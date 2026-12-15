// A per-segment setting resolves across the levels the way every setting
// does: the most specific level that holds it wins, whether it holds it on
// the node its own layout places or by the placement's address. The load is
// what decides, so these read the bar a chain of files loads as.

import { FPS_SEG, SETTINGS_ANCHOR } from "../../src/config/door";
import { contentOfText, type Layer } from "../../src/config/config-snapshot";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { loadSnapshot } from "../../src/config/dsl-loader";
import { placementId, walkNodes } from "../../src/config/dsl-types";
import { LAYER_ROLES, type LayerRole } from "../../src/config/layer-role";
import { presetRoot } from "../../src/config/presets";

const PATHS: Record<LayerRole, string> = {
  user: "/home/u/.config/cc-candybar/config.json5",
  project: "/p/.cc-candybar.json5",
  local: "/p/.cc-candybar.local.json5",
};

// A gauge whose error threshold must stay at least its warning one.
const GAUGE = `segments: {
  gauge: {
    template: "{{ .settings.warn }}/{{ .settings.error }}",
    settings: {
      warn: { label: "warn", domain: { min: 0, max: 9 }, default: 3 },
      error: { label: "error", domain: { min: 0, max: 9, atLeast: "warn" }, default: 6 },
      tone: { label: "tone", domain: ["a", "b", "c"], default: "a" },
    },
  },
}`;
const placed = (settings: string) =>
  `root: { h: [{ seg: "gauge", id: "gauge", settings: ${settings} }] }`;

const brokenBy = (files: Partial<Record<LayerRole, string>>) =>
  load(files).broken.map((b) => [b.file, b.message]);

function load(files: Partial<Record<LayerRole, string>>) {
  const chain: Layer[] = LAYER_ROLES.flatMap((role) =>
    files[role] === undefined
      ? []
      : [
          {
            role,
            path: PATHS[role],
            content: contentOfText(files[role]),
            listed: {},
          },
        ],
  );
  return loadSnapshot(
    { chain, plugins: [], strays: [] },
    "/home/u",
    DEFAULT_DSL_CONFIG,
    { warned: () => {} },
  );
}

const settingsOf = (files: Partial<Record<LayerRole, string>>, id = "gauge") =>
  [...walkNodes(presetRoot(load(files).config, "default").node)].flatMap(
    (node) =>
      node.kind === "segment" && placementId(node) === id
        ? [node.settings]
        : [],
  )[0];

test("the most specific level holding a setting wins, whichever way it holds it", () => {
  const user = `{ ${GAUGE}, ${placed("{ warn: 1, error: 7 }")} }`;
  expect(settingsOf({ user })).toEqual({ warn: 1, error: 7 });
  const project = `{ placements: { gauge: { gauge: { warn: 2 } } } }`;
  expect(settingsOf({ user, project })).toEqual({ warn: 2, error: 7 });
  const local = `{ placements: { gauge: { gauge: { warn: 4, tone: "c" } } } }`;
  expect(settingsOf({ user, project, local })).toEqual({
    warn: 4,
    error: 7,
    tone: "c",
  });
});

test("an address ranks under a layout a more specific level arranged", () => {
  const user = `{ ${GAUGE}, root: "model", placements: { gauge: { gauge: { warn: 2, tone: "b" } } } }`;
  const project = `{ ${placed("{ warn: 5 }")} }`;
  expect(settingsOf({ user, project })).toEqual({ warn: 5, tone: "b" });
  const local = `{ placements: { gauge: { gauge: { warn: 1 } } } }`;
  expect(settingsOf({ user, project, local })).toEqual({ warn: 1, tone: "b" });
});

test("an address reaches only the segment it names at that id", () => {
  const user = `{ ${GAUGE}, ${placed("{}")}, placements: { gauge: { "clock": { format: "24h" } } } }`;
  expect(settingsOf({ user })).toEqual({});
});

test("the bar's own cell takes a setting by address, as no layout places it", () => {
  const user = `{ placements: { "${FPS_SEG}": { "${FPS_SEG}": { shade: "muted" } } } }`;
  expect(settingsOf({ user }, FPS_SEG)).toEqual({ shade: "muted" });
});

test("one file holding one setting both ways is left out of the chain", () => {
  const user = `{ ${GAUGE}, ${placed("{ warn: 1 }")}, placements: { gauge: { gauge: { warn: 2 } } } }`;
  expect(brokenBy({ user })).toEqual([
    [
      PATHS.user,
      expect.stringMatching(/sets "warn" for placement "gauge" twice/),
    ],
  ]);
});

test("an address of a segment nothing declares is dropped and reported against its file", () => {
  const user = `{ ${GAUGE}, ${placed("{}")} }`;
  const project = `{ placements: { mine: { "nothing": { n: 1 } } } }`;
  const { dropped } = load({ user, project });
  expect(dropped.map((d) => [d.file, d.message])).toEqual([
    [PATHS.project, expect.stringMatching(/placements\.mine.*"nothing"/)],
  ]);
});

test("a value its setting does not take leaves out the file that wrote it", () => {
  const user = `{ ${GAUGE}, ${placed("{}")}, placements: { other: { "gauge": { warn: 12 } } } }`;
  const project = `{ globals: { padding: 1 } }`;
  expect(brokenBy({ user, project })).toEqual([
    [PATHS.user, expect.stringMatching(/placements\.other[^]*"warn" to 12/)],
  ]);
});

test("values each level may hold alone leave out the file that breaks a relation over them", () => {
  const user = `{ ${GAUGE}, ${placed("{ error: 4 }")} }`;
  const project = `{ placements: { gauge: { gauge: { warn: 6 } } } }`;
  expect(brokenBy({ user, project })).toEqual([
    [
      PATHS.project,
      expect.stringMatching(
        /placement "gauge" of segment "gauge", with every level's settings laid over it/,
      ),
    ],
  ]);
});

test.each(LAYER_ROLES)(
  "a %s file holding only an address retunes a placement the bundled layout places",
  (role) => {
    const file = `{ placements: { block: { block: { warnAt: 70 } } } }`;
    expect(settingsOf({ [role]: file }, "block")).toMatchObject({ warnAt: 70 });
  },
);

test("an address of an id no layout places changes nothing and reports nothing", () => {
  const user = `{ ${GAUGE}, ${placed("{ warn: 1 }")} }`;
  const project = `{ placements: { ghost: { "gauge": { warn: 2 } } } }`;
  const loaded = load({ user, project });
  expect(loaded.dropped).toEqual([]);
  expect(settingsOf({ user, project })).toEqual({ warn: 1 });
});

test("an address of an absent plugin's segment is data, like its placement", () => {
  const user = `{ ${GAUGE}, ${placed("{}")} }`;
  const project = `{ placements: { ticket: { "repo.lit.ticket": { n: 1 } } } }`;
  const loaded = load({ user, project });
  expect(loaded.dropped).toEqual([]);
  expect(settingsOf({ user, project })).toEqual({});
});

test("an address naming the settings anchor as its segment leaves out its file, and the bar loads", () => {
  const user = `{ ${GAUGE}, ${placed("{}")}, placements: { gauge: { "${SETTINGS_ANCHOR}": { shade: "muted" } } } }`;
  expect(brokenBy({ user })).toEqual([
    [PATHS.user, expect.stringMatching(/is the bar's own name/)],
  ]);
});

test("one file holds two segments' settings at one id, each reaching only its own", () => {
  const user = `{ ${GAUGE}, ${placed("{}")}, placements: { gauge: { gauge: { warn: 2 }, clock: { format: "24h" } } } }`;
  expect(brokenBy({ user })).toEqual([]);
  expect(settingsOf({ user })).toEqual({ warn: 2 });
});

test("a preset's fixedPlacements points at the placements that replace it", () => {
  const user = `{ presets: { default: { fixedPlacements: {} } } }`;
  expect(brokenBy({ user })).toEqual([
    [
      PATHS.user,
      expect.stringMatching(/fixedPlacements[^]*top-level `placements`/),
    ],
  ]);
});

test.each(["__proto__", "constructor", "valueOf"])(
  "an address whose id is %s is held as an ordinary key or refused, and the load does not throw",
  (id) => {
    const user = `{ ${GAUGE}, ${placed("{}")}, placements: { ${JSON.stringify(id)}: { gauge: { warn: 2 } }, gauge: { ${JSON.stringify(id)}: { n: 1 } } } }`;
    const loaded = load({ user });
    expect(settingsOf({ user })).toEqual({});
    // The id is an ordinary placement id no layout places; the segment is
    // an ordinary name nothing declares, reported against its file.
    expect(loaded.broken).toEqual([]);
    expect(loaded.dropped.map((d) => [d.file, d.message])).toEqual([
      [
        PATHS.user,
        expect.stringContaining(
          `placements.gauge.${id} entry "${id}" does not match any declared segment`,
        ),
      ],
    ]);
  },
);

test("an action's placement write that leaves out its segment leaves out its file", () => {
  const user = `{ ${GAUGE}, ${placed("{}")}, actions: { tune: { settings: [{ placement: "gauge", setting: "warn", value: "3" }] } } }`;
  expect(brokenBy({ user })).toEqual([
    [
      PATHS.user,
      expect.stringMatching(/a placement, its segment and a setting/),
    ],
  ]);
});

test("a wrong value in a middle file's address is blamed on that file, not the file above it", () => {
  const user = `{ ${GAUGE}, ${placed("{}")} }`;
  const project = `{ placements: { gauge: { gauge: { warn: 12 } } } }`;
  const local = `{ globals: { padding: 1 } }`;
  expect(
    load({ user, project, local }).broken.map((b) => [b.file, b.message]),
  ).toEqual([
    [
      PATHS.project,
      expect.stringMatching(/^Invalid config in \/p\/[^]*"warn" to 12/),
    ],
  ]);
});

test("a node's values that break a relation only with defaults load once a level above fills the gap", () => {
  const user = `{ ${GAUGE}, ${placed("{ error: 2 }")} }`;
  const project = `{ placements: { gauge: { gauge: { warn: 1 } } } }`;
  expect(brokenBy({ user, project })).toEqual([]);
  expect(settingsOf({ user, project })).toEqual({ error: 2, warn: 1 });
});
