// [LAW:verifiable-goals] A session's config layer reads as the settings one
// session picks, says what of it is not read, and is written a setting at a
// time, so a file edited by hand keeps everything the bar did not change.

import {
  NO_SESSION_CONFIG,
  readSessionConfig,
  sessionConfigWith,
  settingPicksOf,
} from "../../src/config/session-config";

const picksOf = (text: string) =>
  Object.fromEntries(readSessionConfig(text).picks);

test("each setting in `globals` is the session's pick, under the key a click writes it by", () => {
  const config = readSessionConfig(
    `{ globals: { palette: "nord", experimentalPane: true, padding: 2 } }`,
  );
  expect(Object.fromEntries(config.picks)).toEqual({
    theme: "nord",
    experimentalPane: "true",
    padding: "2",
  });
  expect(config.problems).toEqual([]);
  expect(config.editable).toBe(true);
});

test("a value outside its setting's domain is still a pick, as a stale one is", () => {
  expect(picksOf(`{ globals: { palette: "no-such-theme" } }`)).toEqual({
    theme: "no-such-theme",
  });
});

test("what is not a setting a session can pick is said, and the rest is read", () => {
  const config = readSessionConfig(
    `{
      segments: {},
      globals: {
        experimentalPane: "yes",
        padding: 1.5,
        colorCompatibility: "truecolor",
        nothing: 1,
        endcaps: "round",
      },
    }`,
  );
  expect(Object.fromEntries(config.picks)).toEqual({ endcaps: "round" });
  expect(config.problems).toEqual([
    "`segments` is not read: a session's config holds only `globals`",
    '`globals.experimentalPane` expects a boolean, got "yes"',
    '`globals.padding` expects an integer written plainly, got "1.5"',
    "`globals.colorCompatibility` is no setting a session can pick",
    "`globals.nothing` is no setting a session can pick",
  ]);
  expect(config.editable).toBe(true);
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
    expect([...config.picks]).toEqual([]);
    expect(config.problems).toEqual([expect.stringMatching(problem)]);
    expect(config.editable).toBe(false);
    // Nothing is written over what could not be read.
    expect(sessionConfigWith(config, new Map([["theme", "nord"]]))).toBe(text);
  },
);

test("only a setting's key whose pick a file can hold is the layer's", () => {
  expect(
    Object.fromEntries(
      settingPicksOf(
        new Map([
          ["theme", "nord"],
          ["padding", "two"],
          ["candybar.menu", "open"],
        ]),
      ),
    ),
  ).toEqual({ theme: "nord" });
});

test("the first setting makes the layer's text", () => {
  expect(
    sessionConfigWith(
      NO_SESSION_CONFIG,
      new Map([
        ["theme", "nord"],
        ["experimentalPane", "true"],
      ]),
    ),
  ).toBe(
    `{\n  globals: {\n    palette: "nord",\n    experimentalPane: true,\n  },\n}\n`,
  );
  expect(sessionConfigWith(NO_SESSION_CONFIG, new Map())).toBeNull();
});

test("a setting that moved is spliced in place, and every other byte stays", () => {
  const text = `// mine
{
  globals: {
    // over ssh
    experimentalPane: true, // keep
    padding: 2,
  },
}
`;
  const config = readSessionConfig(text);
  const next = sessionConfigWith(
    config,
    new Map([
      ["experimentalPane", "true"],
      ["padding", "3"],
      ["theme", "nord"],
    ]),
  );
  expect(next).toBe(`// mine
{
  globals: {
    // over ssh
    experimentalPane: true, // keep
    padding: 3,
    palette: "nord",
  },
}
`);
  // The same settings change nothing, however a value is spelled.
  expect(sessionConfigWith(config, config.picks)).toBe(text);
});

test("a setting no longer picked leaves the layer, and a layer left holding nothing is none", () => {
  const config = readSessionConfig(
    `{ globals: { experimentalPane: true, padding: 2 } }`,
  );
  const one = sessionConfigWith(config, new Map([["padding", "2"]]));
  expect(picksOf(one!)).toEqual({ padding: "2" });
  expect(sessionConfigWith(config, new Map())).toBeNull();
});

test("a layer with no `globals` yet is given one", () => {
  const next = sessionConfigWith(
    readSessionConfig(`{\n  // settings go here\n}\n`),
    new Map([["theme", "nord"]]),
  );
  expect(picksOf(next!)).toEqual({ theme: "nord" });
  expect(next).toContain("// settings go here");
});

test("a setting the layer could not read is replaced by the pick written over it", () => {
  const config = readSessionConfig(`{ globals: { padding: "wide" } }`);
  expect(config.problems).toHaveLength(1);
  const next = sessionConfigWith(config, new Map([["padding", "3"]]));
  expect(readSessionConfig(next).problems).toEqual([]);
  expect(picksOf(next!)).toEqual({ padding: "3" });
});
