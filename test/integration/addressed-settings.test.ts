// A per-segment setting held by address (`placements.<id>.<segment>.<setting>`)
// at any level: a file sets one segment's setting without holding any part of
// the arrangement, and the most specific level's value wins, whichever form
// each level wrote.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { hostOf } from "../../scripts/lib/host";
import { worldOf } from "../helpers/host";
import type { World } from "../../src/host";
import { renderConfig, type ConfigDraw } from "../helpers/config-fixture";
import { answerRepo } from "../helpers/repo-approval";
import { textOf } from "../../src/render/frame";

let dir: string;
let project: string;
let userFile: string;
let projectFile: string;
let localFile: string;
let world: World;

// `tag` shows its `word` setting, so the bar says which value won.
const TAG = `tag: { template: "W={{ .settings.word }}", settings: { word: { label: "Word", domain: ["a", "b", "c", "2"], default: "a" } } }`;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-candybar-addressed-"));
  project = path.join(dir, "repo");
  fs.mkdirSync(path.join(dir, "xdg", "cc-candybar"), { recursive: true });
  fs.mkdirSync(project);
  answerRepo(project);
  userFile = path.join(dir, "xdg", "cc-candybar", "config.json5");
  projectFile = path.join(project, ".cc-candybar.json5");
  localFile = path.join(project, ".cc-candybar.local.json5");
  world = worldOf(
    hostOf({ ...process.env, XDG_CONFIG_HOME: path.join(dir, "xdg") }),
  );
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

async function drawn(): Promise<string> {
  const outcome: ConfigDraw = await renderConfig(world, undefined, project);
  if (outcome.kind !== "clean") throw new Error(JSON.stringify(outcome));
  return textOf(outcome.rendered);
}

test("a project file with no layout sets one segment's setting over the user's arrangement", async () => {
  fs.writeFileSync(
    userFile,
    `{ segments: { ${TAG} }, root: { h: [{ seg: "tag", id: "t" }] } }`,
  );
  fs.writeFileSync(
    projectFile,
    `{ placements: { t: { tag: { word: "b" } } } }`,
  );
  expect(await drawn()).toContain("W=b");
});

test("the local file outranks the project's address, and the global file's address applies beneath both", async () => {
  fs.writeFileSync(
    userFile,
    `{ segments: { ${TAG} }, root: { h: [{ seg: "tag", id: "t" }] }, placements: { t: { tag: { word: "b" } } } }`,
  );
  expect(await drawn()).toContain("W=b");
  fs.writeFileSync(
    projectFile,
    `{ placements: { t: { tag: { word: "c" } } } }`,
  );
  expect(await drawn()).toContain("W=c");
  fs.writeFileSync(localFile, `{ placements: { t: { tag: { word: "2" } } } }`);
  expect(await drawn()).toContain("W=2");
});

test("a more specific level wins whether the less specific one set the value by address or on its layout node", async () => {
  // The user sets it on the node; the project by address.
  fs.writeFileSync(
    userFile,
    `{ segments: { ${TAG} }, root: { h: [{ seg: "tag", id: "t", settings: { word: "b" } }] } }`,
  );
  fs.writeFileSync(
    projectFile,
    `{ placements: { t: { tag: { word: "c" } } } }`,
  );
  expect(await drawn()).toContain("W=c");
  // The user sets it by address; the project on a node of its own layout.
  fs.writeFileSync(
    userFile,
    `{ segments: { ${TAG} }, root: { h: [{ seg: "tag", id: "t" }] }, placements: { t: { tag: { word: "c" } } } }`,
  );
  fs.writeFileSync(
    projectFile,
    `{ root: { h: [{ seg: "tag", id: "t", settings: { word: "b" } }] } }`,
  );
  expect(await drawn()).toContain("W=b");
});

test("within one file the address outranks the same file's layout node", async () => {
  fs.writeFileSync(
    userFile,
    `{ segments: { ${TAG} }, root: { h: [{ seg: "tag", id: "t", settings: { word: "b" } }] }, placements: { t: { tag: { word: "c" } } } }`,
  );
  expect(await drawn()).toContain("W=c");
});

test("a layout node a file writes keeps what a file beneath set by address for the settings it leaves unset", async () => {
  fs.writeFileSync(
    userFile,
    `{ segments: { tag: { template: "W={{ .settings.word }} N={{ .settings.n }}", settings: { word: { label: "Word", domain: ["a", "b"], default: "a" }, n: { label: "N", domain: ["x", "y"], default: "x" } } } }, root: { h: [{ seg: "tag", id: "t" }] }, placements: { t: { tag: { word: "b" } } } }`,
  );
  fs.writeFileSync(
    projectFile,
    `{ root: { h: [{ seg: "tag", id: "t", settings: { n: "y" } }] } }`,
  );
  const text = await drawn();
  expect(text).toContain("W=b");
  expect(text).toContain("N=y");
});

test("an address reaches a placement inside a group's body", async () => {
  fs.writeFileSync(
    userFile,
    `{ segments: { ${TAG} }, root: { h: [{ kind: "group", name: "g", label: "g", open: true, children: [{ seg: "tag", id: "t" }] }] } }`,
  );
  fs.writeFileSync(
    projectFile,
    `{ placements: { t: { tag: { word: "b" } } } }`,
  );
  expect(await drawn()).toContain("W=b");
});

test("an address reaches a cell a file inserts", async () => {
  fs.writeFileSync(
    userFile,
    `{ segments: { ${TAG} }, root: { h: [{ seg: "tag", id: "t" }] } }`,
  );
  fs.writeFileSync(
    projectFile,
    `{ insert: [{ seg: "tag", id: "halo", after: "t" }], placements: { halo: { tag: { word: "b" } } } }`,
  );
  const text = await drawn();
  expect(text).toContain("W=a");
  expect(text).toContain("W=b");
});

test("a node and an address that together hold a valid placement load and draw", async () => {
  fs.writeFileSync(
    userFile,
    `{ segments: { rng: { template: "L={{ .settings.low }} H={{ .settings.high }}", settings: { low: { label: "low", domain: { min: 0, max: 9 }, default: 5 }, high: { label: "high", domain: { min: 0, max: 9, atLeast: "low" }, default: 9 } } } }, root: { h: [{ seg: "rng", id: "r", settings: { high: 3 } }] }, placements: { r: { rng: { low: 1 } } } }`,
  );
  expect(await drawn()).toContain("L=1 H=3");
});

test("an address no layout places changes nothing and breaks nothing", async () => {
  fs.writeFileSync(
    userFile,
    `{ segments: { ${TAG} }, root: { h: [{ seg: "tag", id: "t" }] } }`,
  );
  fs.writeFileSync(
    projectFile,
    `{ placements: { gone: { tag: { word: "b" } }, t: { "plugins.absent.cell": { x: "1" } } } }`,
  );
  expect(await drawn()).toContain("W=a");
});

test("an address that sets what its segment does not declare leaves only its own file out", async () => {
  fs.writeFileSync(
    userFile,
    `{ segments: { ${TAG} }, root: { h: [{ seg: "tag", id: "t" }] }, placements: { t: { tag: { word: "b" } } } }`,
  );
  fs.writeFileSync(
    projectFile,
    `{ placements: { t: { tag: { nope: "1", word: "zzz" } } } }`,
  );
  const outcome = await renderConfig(world, undefined, project);
  expect(JSON.stringify(outcome)).toContain("does not declare");
  expect(JSON.stringify(outcome)).toContain("zzz");
});

test("ids such as __proto__, constructor and valueOf are ordinary addresses", async () => {
  fs.writeFileSync(
    userFile,
    `{ segments: { ${TAG} }, root: { h: [{ seg: "tag", id: "__proto__" }, { seg: "tag", id: "constructor" }, { seg: "tag", id: "valueOf" }] } }`,
  );
  fs.writeFileSync(
    projectFile,
    `{ placements: { __proto__: { tag: { word: "b" } }, constructor: { tag: { word: "c" } }, valueOf: { tag: { word: "2" } } } }`,
  );
  const text = await drawn();
  expect(text).toContain("W=b");
  expect(text).toContain("W=c");
  expect(text).toContain("W=2");
  expect(({} as Record<string, unknown>).tag).toBeUndefined();
});

test("a bar cell's setting can be held by address", async () => {
  fs.writeFileSync(
    projectFile,
    `{ placements: { "candybar.fps": { "candybar.fps": { theme: "no-such-theme-anywhere" } } } }`,
  );
  const outcome = await renderConfig(world, undefined, project);
  // The address reaches the cell's declaration: an out-of-domain theme is
  // judged, not ignored.
  expect(JSON.stringify(outcome)).toContain("no-such-theme-anywhere");
});

test("a config that sets a setting on its layout node loads and draws as before", async () => {
  fs.writeFileSync(
    userFile,
    `{ segments: { ${TAG} }, root: { h: [{ seg: "tag", id: "t", settings: { word: "b" } }] } }`,
  );
  expect(await drawn()).toContain("W=b");
});
