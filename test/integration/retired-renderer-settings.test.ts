// A config written for the three display switches, or for the `claude`
// renderer, still loads: a switch is read by nothing, `claude` reads as the
// renderer it was renamed to, and each retired key is a ⚠ naming the renderer
// value to write instead.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NO_PROJECT } from "../helpers/no-project";
import { loadFile } from "../helpers/discovered-load";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { advisory } from "../../src/config/loader/diagnostics";

let dir: string;
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-retired-renderer-"));
});
afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});
const load = (name: string, text: string) => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, text);
  return { file, ...loadFile(file, DEFAULT_DSL_CONFIG, NO_PROJECT) };
};
const retired = (file: string, key: string, message: string) =>
  advisory(["retired-setting", file, key], message);

test.each([
  ["experimentalStatusline", "juiced", "juiced statusline"],
  ["experimentalPane", "tmux", "tmux pane"],
  ["experimentalWindow", "web", "WebKit window"],
])(
  "a switch %s left on chooses nothing and names globals.renderer %s",
  (key, renderer, label) => {
    const { file, config, warnings } = load(
      `${key}.json5`,
      `{\n  globals: {\n    ${key}: true,\n  },\n}\n`,
    );
    expect(config.globals.renderer).toBeUndefined();
    expect(warnings).toEqual([
      retired(
        file,
        `globals.${key}`,
        `${file}:3: globals.${key} is no longer read — set globals.renderer: "${renderer}" (${label}) instead`,
      ),
    ]);
  },
);

test("a switch left off is only to delete", () => {
  const { file, warnings } = load(
    "off.json5",
    `{ globals: { experimentalPane: false } }`,
  );
  expect(warnings).toEqual([
    retired(
      file,
      "globals.experimentalPane",
      `${file}:1: globals.experimentalPane is no longer read — delete it`,
    ),
  ]);
});

test("two switches on name both choices, since a session has one renderer", () => {
  const { file, warnings } = load(
    "both.json5",
    `{\n  globals: {\n    experimentalPane: true,\n    experimentalWindow: true,\n  },\n}\n`,
  );
  const fix = `a session has one renderer, so set globals.renderer to one of "tmux" (tmux pane), "web" (WebKit window) instead`;
  expect(warnings).toEqual([
    retired(
      file,
      "globals.experimentalPane",
      `${file}:3: globals.experimentalPane is no longer read — ${fix}`,
    ),
    retired(
      file,
      "globals.experimentalWindow",
      `${file}:4: globals.experimentalWindow is no longer read — ${fix}`,
    ),
  ]);
});

test("a switch beside a renderer is stale: the renderer decides", () => {
  const { file, config, warnings } = load(
    "beside.json5",
    `{ globals: { renderer: "web", experimentalPane: true } }`,
  );
  expect(config.globals.renderer).toBe("web");
  expect(warnings).toEqual([
    retired(
      file,
      "globals.experimentalPane",
      `${file}:1: globals.experimentalPane is no longer read — globals.renderer: "web" (WebKit window) chooses how the bar is drawn: delete it`,
    ),
  ]);
});

test("the claude renderer reads as native, its new name, and says to write that", () => {
  const { file, config, warnings } = load(
    "claude.json5",
    `{ globals: { renderer: "claude" } }`,
  );
  expect(config.globals.renderer).toBe("native");
  expect(warnings).toEqual([
    retired(
      file,
      "globals.renderer",
      `${file}:1: globals.renderer "claude" was renamed — write globals.renderer: "native" (native statusline)`,
    ),
  ]);
});

test("a switch beside the claude renderer is stale: native decides", () => {
  const { file, warnings } = load(
    "claude-beside.json5",
    `{ globals: { renderer: "claude", experimentalStatusline: true } }`,
  );
  expect(warnings.map((w) => w.message)).toContain(
    `${file}:1: globals.experimentalStatusline is no longer read — globals.renderer: "native" (native statusline) chooses how the bar is drawn: delete it`,
  );
});

// One concept, one behaviour: every retired globals key is a ⚠, the
// renderer's switches and the older keys alike.
test.each(["updateNotice", "experimentalBand", "experimentalTmuxStatus"])(
  "the retired %s is a ⚠ to delete it",
  (key) => {
    const { file, warnings } = load(
      `${key}-old.json5`,
      `{ globals: { ${key}: true } }`,
    );
    expect(warnings).toEqual([
      retired(
        file,
        `globals.${key}`,
        `${file}:1: globals.${key} is no longer read — delete it`,
      ),
    ]);
  },
);

// Speed is each renderer's own: the one session-wide speed sets none of them.
test("the retired session-wide animationSpeed sets no renderer's speed, and is a ⚠ naming each renderer's", () => {
  const { file, config, warnings } = load(
    "animation-speed.json5",
    `{ globals: { animationSpeed: "10x" } }`,
  );
  expect(config.globals).not.toHaveProperty("animationSpeed");
  expect(config.globals).not.toHaveProperty("nativeSpeed");
  expect(warnings).toEqual([
    retired(
      file,
      "globals.animationSpeed",
      `${file}:1: globals.animationSpeed is no longer read — set the speed of each renderer it should apply to instead: nativeSpeed, juicedSpeed, tmuxSpeed, webSpeed`,
    ),
  ]);
});

test("a preset's globals are read the same way", () => {
  const { file, warnings } = load(
    "preset.json5",
    `{ presets: { compact: { globals: { experimentalStatusline: true } } } }`,
  );
  expect(warnings).toEqual([
    retired(
      file,
      "presets.compact.globals.experimentalStatusline",
      `${file}:1: presets.compact.globals.experimentalStatusline is no longer read — set presets.compact.globals.renderer: "juiced" (juiced statusline) instead`,
    ),
  ]);
});

test("a renderer outside the four is a load error listing them", () => {
  expect(() =>
    load("unknown.json5", `{ globals: { renderer: "kitty" } }`),
  ).toThrow(/native.*juiced.*tmux.*web/su);
});
