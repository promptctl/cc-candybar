// [LAW:verifiable-goals] A session's config layer reads as the settings one
// session picks, says what of it is not read, and is written a setting at a
// time, so a file edited by hand keeps everything the bar did not change.

import JSON5 from "json5";
import {
  NO_SESSION_CONFIG,
  picksOf,
  problemsOf,
  readSessionConfig,
  refusalOf,
  sessionConfigTaking,
  sessionConfigWith,
  settingPicksOf,
} from "../../src/config/session-config";
import { placementSettingKey } from "../../src/config/placement-identity";

const read = (text: string) =>
  Object.fromEntries(picksOf(readSessionConfig(text)));
// The settings a bar holds for a session, as a click's writes make them.
const settings = (picks: Record<string, string>) =>
  settingPicksOf(Object.entries(picks));

test("each setting in `globals` is the session's pick, under the key a click writes it by", () => {
  const config = readSessionConfig(
    `{ globals: { palette: "nord", transitions: true, padding: 2 } }`,
  );
  expect(Object.fromEntries(picksOf(config))).toEqual({
    theme: "nord",
    transitions: "true",
    padding: "2",
  });
  expect(problemsOf(config)).toEqual([]);
  expect(refusalOf(config)).toBeNull();
});

test("a value outside its setting's domain is still a pick, as a stale one is", () => {
  expect(read(`{ globals: { palette: "no-such-theme" } }`)).toEqual({
    theme: "no-such-theme",
  });
});

test("what is not a setting a session can pick is said, and the rest is read", () => {
  const config = readSessionConfig(
    `{
      segments: {},
      globals: {
        transitions: "yes",
        padding: 1.5,
        colorCompatibility: "truecolor",
        nothing: 1,
        endcaps: "round",
      },
    }`,
  );
  expect(Object.fromEntries(picksOf(config))).toEqual({ endcaps: "round" });
  expect(problemsOf(config)).toEqual([
    "`segments` is not read: a session's config holds `globals` and `placements`",
    '`globals.transitions` expects a boolean, got "yes"',
    '`globals.padding` expects an integer written plainly, got "1.5"',
    "`globals.colorCompatibility` is no setting a session can pick",
    "`globals.nothing` is no setting a session can pick",
  ]);
  expect(refusalOf(config)).toBeNull();
});

test.each([
  ["{ globals: ", /^JSON5 syntax error: .* \(line 1, column \d+\)$/],
  ["[]", /^is not an object$/],
  ["{ globals: [] }", /^`globals` is not an object$/],
  ["{ globals: null }", /^`globals` is not an object$/],
  ["{ globals: null, globals: {} }", /^duplicate key "globals"/],
  ["{ globals: { padding: 1, padding: 2 } }", /^duplicate key "padding"/],
  ["// nothing yet\n", /./],
])(
  "a text with no place for a setting (%j) picks nothing and takes none",
  (text, problem) => {
    const config = readSessionConfig(text);
    expect([...picksOf(config)]).toEqual([]);
    expect(problemsOf(config)).toEqual([expect.stringMatching(problem)]);
    expect(refusalOf(config)).toMatch(problem);
    // Nothing is written over what could not be read.
    expect(sessionConfigWith(config, settings({ theme: "nord" }))).toBe(text);
  },
);

test("only a setting's key whose pick a file can hold is the layer's", () => {
  expect(
    Object.fromEntries(
      settings({ theme: "nord", padding: "two", "candybar.menu": "open" }),
    ),
  ).toEqual({ theme: "nord" });
});

test("the first setting makes the layer's text", () => {
  expect(
    sessionConfigWith(
      NO_SESSION_CONFIG,
      settings({ theme: "nord", transitions: "true" }),
    ),
  ).toBe(
    `{\n  globals: {\n    palette: "nord",\n    transitions: true,\n  },\n}\n`,
  );
  expect(sessionConfigWith(NO_SESSION_CONFIG, settings({}))).toBeNull();
});

test("a setting that moved is spliced in place, and every other byte stays", () => {
  const text = `// mine
{
  globals: {
    // over ssh
    transitions: true, // keep
    padding: 2,
  },
}
`;
  const config = readSessionConfig(text);
  const next = sessionConfigWith(
    config,
    settings({ transitions: "true", padding: "3", theme: "nord" }),
  );
  expect(next).toBe(`// mine
{
  globals: {
    // over ssh
    transitions: true, // keep
    padding: 3,
    palette: "nord",
  },
}
`);
  // The same settings change nothing, however a value is spelled.
  expect(sessionConfigWith(config, picksOf(config))).toBe(text);
});

test("a setting no longer picked leaves the layer, and a layer left holding nothing is none", () => {
  const config = readSessionConfig(
    `{ globals: { transitions: true, padding: 2 } }`,
  );
  const one = sessionConfigWith(config, settings({ padding: "2" }));
  expect(read(one!)).toEqual({ padding: "2" });
  expect(sessionConfigWith(config, settings({}))).toBeNull();
});

test("a layer left holding no setting keeps its file while a comment is written there", () => {
  for (const text of [
    `// why this session differs\n{ globals: { padding: 2 } }`,
    `{ globals: { /* was 4 */ padding: 2 } }`,
  ]) {
    const left = sessionConfigWith(readSessionConfig(text), settings({}));
    expect(left).not.toBeNull();
    expect(read(left!)).toEqual({});
    expect(left).toContain(text.includes("//") ? "// why" : "/* was 4 */");
  }
});

test("a layer with no `globals` yet is given one", () => {
  const next = sessionConfigWith(
    readSessionConfig(`{\n  // settings go here\n}\n`),
    settings({ theme: "nord" }),
  );
  expect(read(next!)).toEqual({ theme: "nord" });
  expect(next).toContain("// settings go here");
});

test("a setting the layer could not read is replaced by the pick written over it", () => {
  const config = readSessionConfig(`{ globals: { padding: "wide" } }`);
  expect(problemsOf(config)).toHaveLength(1);
  const next = sessionConfigWith(config, settings({ padding: "3" }));
  expect(problemsOf(readSessionConfig(next))).toEqual([]);
  expect(read(next!)).toEqual({ padding: "3" });
});

// A placement's setting is held by its address, in the `placements` block
// every level's file writes, with the value its setting takes.
describe("a placement's setting in the session's layer", () => {
  const dir = (setting: string) =>
    placementSettingKey({ id: "dir", segment: "directory" }, setting);

  test("is read by its address, each value spelled as the pick a click writes", () => {
    const config = readSessionConfig(
      `{ placements: { dir: { seg: "directory", settings: { shade: "muted", n: 3, on: true } } } }`,
    );
    expect(Object.fromEntries(picksOf(config))).toEqual({
      [dir("shade")]: "muted",
      [dir("n")]: "3",
      [dir("on")]: "true",
    });
    expect(problemsOf(config)).toEqual([]);
  });

  test("is written under its address, and reads back as the pick it was", () => {
    const picks = { [dir("n")]: "3", [dir("word")]: "03", [dir("on")]: "false" };
    const text = sessionConfigWith(NO_SESSION_CONFIG, settings(picks));
    expect(JSON5.parse(text!)).toEqual({
      placements: {
        dir: { seg: "directory", settings: { n: 3, word: "03", on: false } },
      },
    });
    expect(read(text!)).toEqual(picks);
  });

  test("leaves the layer with its address once its last setting goes", () => {
    const config = readSessionConfig(
      `{ globals: { padding: 2 }, placements: { dir: { seg: "directory", settings: { n: 3 } } } }`,
    );
    const left = sessionConfigWith(config, settings({ padding: "2" }));
    expect(JSON5.parse(left!)).toEqual({ globals: { padding: 2 } });
  });

  test("is refused for another segment at an id the layer holds", () => {
    const config = readSessionConfig(
      `{ placements: { dir: { seg: "directory", settings: { n: 3 } } } }`,
    );
    const other = placementSettingKey({ id: "dir", segment: "git" }, "n");
    expect(sessionConfigTaking(config, [[other, "4"]])).toEqual({
      refused: expect.stringMatching(
        /holds placement "dir" for segment "directory", not "git"/,
      ),
    });
  });

  test("an entry the block's parse refuses is said, and the rest is read", () => {
    const config = readSessionConfig(
      `{ placements: { "edit.done": { settings: { n: 1 } }, dir: { seg: "directory", settings: { n: 3 } } } }`,
    );
    expect(Object.fromEntries(picksOf(config))).toEqual({ [dir("n")]: "3" });
    expect(problemsOf(config)).toEqual([
      expect.stringMatching(/^`placements\.edit\.done` "edit\.done" is not a placement id/),
    ]);
  });
});
