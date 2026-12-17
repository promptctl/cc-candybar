// [LAW:verifiable-goals] A session's config layer reads as the settings one
// session picks, says what of it is not read, and is written a setting at a
// time, so a file edited by hand keeps everything the bar did not change.

import {
  NO_SESSION_CONFIG,
  picksOf,
  problemsOf,
  readSessionConfig,
  refusalOf,
  sessionConfigWith,
  settingPicksOf,
} from "../../src/config/session-config";
import {
  placementSettingKey,
  placementSettingVariable,
} from "../../src/config/placement-identity";
import JSON5 from "json5";

const read = (text: string) =>
  Object.fromEntries(picksOf(readSessionConfig(text)));
// The settings a bar holds for a session, as a click's writes make them.
const settings = (picks: Record<string, string>) =>
  settingPicksOf(Object.entries(picks));

test("each setting in `globals` is the session's pick, under the key a click writes it by", () => {
  const config = readSessionConfig(
    `{ globals: { palette: "nord", nativeTransitions: true, padding: 2 } }`,
  );
  expect(Object.fromEntries(picksOf(config))).toEqual({
    theme: "nord",
    nativeTransitions: "true",
    padding: "2",
  });
  expect(problemsOf(config)).toEqual([]);
  expect(refusalOf(config)).toBeNull();
});

test("a shared pick drops on load and leaves the session file on its next write", () => {
  const layer = readSessionConfig(`{
    globals: { transitions: true, animationSpeed: "2x", webTransitions: false, padding: 1 }
  }`);
  expect(problemsOf(layer)).toEqual([
    expect.stringMatching(/globals\.transitions: .*dropped/),
    expect.stringMatching(/globals\.animationSpeed: .*dropped/),
  ]);
  expect(Object.fromEntries(picksOf(layer))).toEqual({ webTransitions: "false", padding: "1" });
  const changed = sessionConfigWith(layer, settings({ webTransitions: "false", padding: "2" }));
  expect(JSON5.parse(changed!)).toEqual({ globals: { webTransitions: false, padding: 2 } });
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
        nativeTransitions: "yes",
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
    '`globals.nativeTransitions` expects a boolean, got "yes"',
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
      settings({ theme: "nord", nativeTransitions: "true" }),
    ),
  ).toBe(
    `{\n  globals: {\n    palette: "nord",\n    nativeTransitions: true,\n  },\n}\n`,
  );
  expect(sessionConfigWith(NO_SESSION_CONFIG, settings({}))).toBeNull();
});

test("a setting that moved is spliced in place, and every other byte stays", () => {
  const text = `// mine
{
  globals: {
    // over ssh
    nativeTransitions: true, // keep
    padding: 2,
  },
}
`;
  const config = readSessionConfig(text);
  const next = sessionConfigWith(
    config,
    settings({ nativeTransitions: "true", padding: "3", theme: "nord" }),
  );
  expect(next).toBe(`// mine
{
  globals: {
    // over ssh
    nativeTransitions: true, // keep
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
    `{ globals: { nativeTransitions: true, padding: 2 } }`,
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

// A per-segment setting sits at its address in a session's file, as in every
// config file, and a write lands there.
test("a session's file holds a per-segment setting at its address", () => {
  const key = placementSettingKey({ id: "t", segment: "tag" }, "word");
  const read = readSessionConfig(
    `{ placements: { t: { tag: { word: "b" } }, __proto__: { tag: { word: "c" } } } }`,
  );
  expect(problemsOf(read)).toEqual([]);
  expect(picksOf(read).get(key)).toBe("b");
  expect(
    picksOf(read).get(
      placementSettingKey({ id: "__proto__", segment: "tag" }, "word"),
    ),
  ).toBe("c");
  const written = sessionConfigWith(
    NO_SESSION_CONFIG,
    settingPicksOf([[key, "2"]]),
  )!;
  expect(JSON5.parse(written)).toEqual({
    placements: { t: { tag: { word: "2" } } },
  });
  // Dropping the pick leaves no empty sections behind.
  expect(
    sessionConfigWith(readSessionConfig(written), settingPicksOf([])),
  ).toBeNull();
});

// A release that filed per-segment picks under their preset wrote each at
// `placements.<key>`, spelled as the per-preset variable is today.
test("a session file an earlier release wrote reads as picks at their address, and its next write moves them there", () => {
  const old = (preset: string) =>
    placementSettingVariable({ preset, id: "t", segment: "tag" }, "word");
  const key = placementSettingKey({ id: "t", segment: "tag" }, "word");
  const text = JSON5.stringify({
    globals: { palette: "nord" },
    placements: { [old("default")]: "b", [old("work")]: "c" },
  });
  const config = readSessionConfig(text);
  expect(Object.fromEntries(picksOf(config))).toEqual({
    theme: "nord",
    [key]: "c",
  });
  // Two presets' picks of one address are one pick now, and the bar says so.
  expect(problemsOf(config)).toHaveLength(1);
  expect(problemsOf(config)[0]).toContain('"work"');
  const written = sessionConfigWith(config, settingPicksOf(picksOf(config)))!;
  expect(JSON5.parse(written)).toEqual({
    globals: { palette: "nord" },
    placements: { t: { tag: { word: "c" } } },
  });
  expect(problemsOf(readSessionConfig(written))).toEqual([]);
});
