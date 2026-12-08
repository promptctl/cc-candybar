// [LAW:parse-dont-validate] A session's menu visits and its open edit, as a
// load reads them from their files: what the shape cannot say is held at the
// load, so a file no renderer could have written is dropped, said, and never
// handed to a renderer whose Back or Save would then act on it.

import {
  EDIT_FILE,
  NAVIGATION_FILE,
} from "../../src/daemon/open-state-files";
import { MAX_VISITS } from "../../src/renderer-interface/navigation-storage";
import type {
  StoredNavigation,
  StoredVisit,
} from "../../src/renderer-interface/navigation-storage";
import type { StoredEdit } from "../../src/renderer-interface/edit-storage";
import type { ConfigSnapshot } from "../../src/config/config-snapshot";

const opened: StoredVisit = {
  from: [],
  to: [{ key: "menus.tab", value: "open" }],
};
const navigation = (n: Partial<StoredNavigation>): unknown => ({
  visits: [opened],
  cursor: 1,
  ...n,
});

const USER = "/home/config.json5";
const base: ConfigSnapshot = {
  chain: [
    {
      role: "user",
      path: USER,
      content: { kind: "text", text: "{}" },
      listed: {},
    },
  ],
  repo: null,
  plugins: [],
  strays: [],
  checkout: { root: "/checkout", git: false },
  notices: [],
  watch: null,
};
const edit = (e: Partial<StoredEdit>): unknown => ({
  origin: { projectDir: "/checkout", cwd: "/checkout", target: { source: "search" } },
  base,
  writes: [],
  files: [],
  history: { past: [], future: [] },
  navigation: null,
  ...e,
});

const reasonOf = (parsed: { kind: string; reason?: string }) =>
  parsed.kind === "failed" ? parsed.reason : null;

describe("a session's menu visits", () => {
  test("load as their file holds them", () => {
    expect(NAVIGATION_FILE.parse(navigation({}))).toEqual({
      kind: "ok",
      value: { value: navigation({}), dropped: [] },
    });
  });

  test.each([
    ["holds no visit", navigation({ visits: [], cursor: 0 }), "holds no visit"],
    [
      "holds more visits than are kept",
      navigation({
        visits: Array.from({ length: MAX_VISITS + 1 }, () => opened),
        cursor: 0,
      }),
      `holds ${MAX_VISITS + 1} visits, more than the ${MAX_VISITS} kept`,
    ],
    [
      "has its cursor past its visits",
      navigation({ cursor: 2 }),
      "its cursor 2 stands outside its 1 visits",
    ],
    [
      "has a visit that moves no key",
      navigation({ visits: [{ from: opened.to, to: opened.to }] }),
      "visit 0 moves no key",
    ],
    [
      "has a visit naming a key twice",
      navigation({
        visits: [{ from: [], to: [...opened.to, ...opened.to] }],
      }),
      "visit 0 names a key twice",
    ],
  ])("are refused when the file %s", (_, file, reason) => {
    expect(reasonOf(NAVIGATION_FILE.parse(file))).toBe(reason);
  });

  test("are refused when the file is no visits at all, by the wire's parse", () => {
    expect(reasonOf(NAVIGATION_FILE.parse({ visits: "none" }))).toEqual(
      expect.any(String),
    );
  });
});

describe("a session's open edit", () => {
  test("loads as its file holds it", () => {
    const file = edit({ files: [{ path: USER, text: "{ x: 1 }" }] });
    expect(EDIT_FILE.parse(file)).toEqual({
      kind: "ok",
      value: { value: file, dropped: [] },
    });
  });

  test("is refused when it wrote a file that is no layer of the config it pinned, which no save could write", () => {
    expect(
      reasonOf(
        EDIT_FILE.parse(edit({ files: [{ path: "/elsewhere.json5", text: "{}" }] })),
      ),
    ).toBe('writes "/elsewhere.json5", which is no layer of the config it pinned');
  });

  // [LAW:no-silent-failure] The unsaved work outlives a convenience that
  // does not read: the Back steps are dropped, named, and the work kept.
  test("keeps its unsaved work and drops, named, Back steps that would be refused on their own", () => {
    const work = { files: [{ path: USER, text: "{ x: 1 }" }] };
    expect(
      EDIT_FILE.parse(
        edit({ ...work, navigation: { visits: [opened], cursor: 5 } }),
      ),
    ).toEqual({
      kind: "ok",
      value: {
        value: edit({ ...work, navigation: null }),
        dropped: [
          {
            part: "navigation",
            why: "its cursor 5 stands outside its 1 visits",
          },
        ],
      },
    });
  });

  test.each([
    ["a file", { files: [{ path: USER, text: "a" }, { path: USER, text: null }] }, USER],
    [
      "a key",
      {
        writes: [
          { key: "padding", value: "1" },
          { key: "padding", value: null },
        ],
      },
      "padding",
    ],
  ])("is refused when it writes %s twice, so a save's write is unknown", (_, twice, name) => {
    expect(reasonOf(EDIT_FILE.parse(edit(twice as Partial<StoredEdit>)))).toBe(
      `writes ${JSON.stringify(name)} twice, so what a save would write is unknown`,
    );
  });
});
