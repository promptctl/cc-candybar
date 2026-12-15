// [LAW:verifiable-goals] candybar-normal-app-lx3m.4w1: one broken config file
// never takes the others down. The loader takes the largest set of the chain's
// files that loads together, names every file it leaves out, and the render
// cache draws that set the same however it came to load it: a running entry
// whose file broke, a cache started after the break, a directory first opened
// after it. Each case hands the files' texts in as discovery would.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { viewFacts } from "../../scripts/lib/draw-fixtures/view-facts";
import { HOST } from "../../scripts/lib/host";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import type { ConfigSnapshot, Layer } from "../../src/config/config-snapshot";
import type { RenderOrigin } from "../../src/config-hint";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { loadSnapshot } from "../../src/config/dsl-loader";
import type { LayerRole } from "../../src/config/layer-role";
import { byteCountOf } from "../../src/daemon/foundations/memory-limit";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { locations } from "../../src/daemon/paths";
import {
  COMPILE_BYTES,
  RenderCache,
  SOURCES_NOTHING,
} from "../../src/renderer/render-cache";
import { SessionState } from "../../src/renderer/session-state";
import { handedIn } from "../helpers/stored-state";

const S1 = sessionIdOf("s1");

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cc-candybar-broken-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const pathOf = (role: LayerRole) => join(dir, `${role}.json5`);

// The chain as discovery hands it in: each role's text, or a read that failed.
type Files = Partial<Record<LayerRole, string | { readonly unreadable: string }>>;
const snapshot = (files: Files): ConfigSnapshot => ({
  chain: (["user", "project", "local"] as const).map(
    (role): Layer => ({
      role,
      path: pathOf(role),
      listed: {},
      content: ((file) =>
        file === undefined
          ? { kind: "absent" }
          : typeof file === "string"
            ? { kind: "text", text: file }
            : { kind: "unreadable", error: file.unreadable })(files[role]),
    }),
  ),
  repo: { standing: "approved", dir, unproven: null },
  plugins: [],
  strays: [],
  checkout: null,
  notices: [],
  watch: null,
});

const load = (files: Files) =>
  loadSnapshot(snapshot(files), HOST.home, DEFAULT_DSL_CONFIG);

// What a load takes and leaves: the files drawn, and each broken one by role
// with its message.
const outcome = (files: Files) => {
  const loaded = load(files);
  const roleOf = (path: string) =>
    (["user", "project", "local"] as const).find((r) => pathOf(r) === path);
  return {
    taken: loaded.layers.map((l) => roleOf(l.path)),
    broken: loaded.broken.map((e) => [roleOf(e.file), e.message] as const),
    glyph: loaded.config.globals.menuGlyph,
  };
};

const USER = `{ globals: { menuGlyph: "U" }, segments: { mine: { template: "USERSEG" } }, root: { h: ["mine"] } }`;
const PROJECT = `{ globals: { menuGlyph: "P" } }`;
const LOCAL = `{ globals: { menuGlyph: "L" } }`;
// A segment reading a variable nothing declares.
const UNDECLARED = `{ segments: { bad: { template: "{{ .nope }}" } }, root: { h: ["bad"] } }`;
// A non-integer literal aimed at a key another action bounds as a range: an
// action table that cannot gate its clicks.
const UNGATABLE = JSON.stringify({
  actions: {
    lit: { set: "k", to: "x" },
    step: { set: "k", min: 0, max: 3, by: 1 },
  },
  segments: {
    s: { template: '{{ action "lit" "a" }} {{ action "step" "b" }}' },
  },
  root: { h: ["s"] },
});

describe("the chain a broken file leaves", () => {
  test("a syntax error leaves that file out, and the files around it draw as they stand", () => {
    expect(
      outcome({ user: USER, project: `{ globals: { menuGlyph: `, local: LOCAL }),
    ).toEqual({
      taken: ["user", "local"],
      broken: [["project", expect.stringMatching(/JSON5 syntax error/)]],
      glyph: "L",
    });
  });

  test("a validation error in the top file leaves it out, and the files beneath draw", () => {
    expect(outcome({ user: USER, project: PROJECT, local: UNDECLARED })).toEqual(
      {
        taken: ["user", "project"],
        broken: [["local", expect.stringMatching(/nope/)]],
        glyph: "P",
      },
    );
  });

  test("helpers that parse alone but collide as a set leave only their file out", () => {
    const colliding = JSON.stringify({
      globals: { menuGlyph: "X" },
      helpers: { a: '{{ define "b" }}x{{ end }}', b: "y" },
    });
    expect(outcome({ user: USER, project: colliding })).toEqual({
      taken: ["user"],
      broken: [["project", expect.stringMatching(/helpers\.b[\s\S]*redefinition/)]],
      glyph: "U",
    });
  });

  test("a validation error in a lower file leaves it out, and the files above merge over the rest", () => {
    expect(outcome({ user: UNDECLARED, project: PROJECT })).toEqual({
      taken: ["project"],
      broken: [["user", expect.stringMatching(/nope/)]],
      glyph: "P",
    });
  });

  test("a file that could not be read is left out, naming the read's error", () => {
    expect(
      outcome({ user: USER, project: { unreadable: "EACCES: permission denied" } }),
    ).toEqual({
      taken: ["user"],
      broken: [
        ["project", expect.stringMatching(/could not be read: EACCES/)],
      ],
      glyph: "U",
    });
  });

  // The build compiles every template the chain holds, and a build that
  // throws can name no file, so the loader reads each one first.
  test.each([
    ["a segment's template", `{ segments: { bad: { template: "{{ foo" } }, root: { h: ["bad"] } }`],
    ["a segment's background", `{ segments: { bad: { template: "b", bg: "{{ foo" } }, root: { h: ["bad"] } }`],
    ["a segment's partial", `{ segments: { bad: { template: "b", partials: { p: "{{ foo" } } }, root: { h: ["bad"] } }`],
    ["a helper", `{ helpers: { h: "{{ foo" } }`],
    ["an action's text", `{ actions: { cp: { copy: "{{ foo" } } }`],
    ["an include of a helper nothing defines", `{ segments: { bad: { template: '{{ include "nope" . }}' } }, root: { h: ["bad"] } }`],
  ])("a template that does not compile in %s leaves that file out", (_, project) => {
    expect(outcome({ user: USER, project })).toEqual({
      taken: ["user"],
      broken: [["project", expect.stringContaining(pathOf("project"))]],
      glyph: "U",
    });
  });

  // U and P give one key two shapes; L agrees with P. No set holding U loads,
  // so U is left out, though it loads alone: its error says what it does not
  // load beside.
  test("a file that loads alone but not beside the files taken says so, naming itself", () => {
    const literal = `{ actions: { lit: { set: "k", to: "x" } } }`;
    const ranged = `{ actions: { step: { set: "k", min: 0, max: 3, by: 1 } } }`;
    const { broken } = load({ user: literal, project: ranged, local: ranged });
    expect(broken.map((e) => e.file)).toEqual([pathOf("user")]);
    expect(broken[0]!.message).toMatch(
      new RegExp(`^${pathOf("user")} does not load beside the files the bar draws`),
    );
    expect(broken[0]!.message).toMatch(/key "k"/);
  });

  test("a file whose actions cannot gate their clicks is left out, naming the conflict", () => {
    expect(outcome({ user: USER, project: UNGATABLE })).toEqual({
      taken: ["user"],
      broken: [["project", expect.stringMatching(/key "k" is an integer spec/)]],
      glyph: "U",
    });
  });

  // A lower file may read a name only a higher one declares: the whole chain
  // loads, so both are taken — and still are when a third file is broken.
  test("a lower file leaning on a higher one is taken beside it, also when a third file is broken", () => {
    const leaning = `{ segments: { u: { template: "{{ .fromLocal }}" } }, root: { h: ["u"] } }`;
    const declares = `{ variables: { fromLocal: { kind: "literal", value: "L" } } }`;
    expect(outcome({ user: leaning, local: declares })).toMatchObject({
      taken: ["user", "local"],
      broken: [],
    });
    expect(
      outcome({ user: leaning, project: UNDECLARED, local: declares }),
    ).toMatchObject({
      taken: ["user", "local"],
      broken: [["project", expect.stringMatching(/nope/)]],
    });
  });

  test("a broken file's error copies a prompt that names the file to fix", () => {
    const { broken } = load({ user: USER, project: UNDECLARED });
    expect(broken[0]!.file).toBe(pathOf("project"));
    expect(broken[0]!.prompt).toContain(`Config file to fix: ${pathOf("project")}`);
    expect(broken[0]!.prompt).toContain(broken[0]!.message);
  });
});

describe("the bar a broken file leaves", () => {
  const origin = (cwd = dir): RenderOrigin => ({
    projectDir: dir,
    cwd,
    target: { source: "search" },
  });

  function cache() {
    const sessionState = new SessionState();
    handedIn(sessionState, S1);
    return new RenderCache(
      {
        region: SAMPLE_REGION,
        editRevision: () => null,
        clock: systemTimekeeper,
        locations: locations(HOST),
        sessionState,
        source: SOURCES_NOTHING,
      },
      { budgetBytes: byteCountOf(64 * COMPILE_BYTES) },
    );
  }

  // What a session at `at` draws, its broken files, and what it may write.
  const drawnAt = (c: RenderCache, at: RenderOrigin) => {
    const entry = (() => {
      using reference = c.referenceSession(at, viewFacts(at.cwd, S1));
      return reference.entry;
    })();
    const access = (() => {
      using reference = c.referenceView(S1);
      return reference!.view.configAccess();
    })();
    return {
      glyph: entry.state.config.globals.menuGlyph,
      broken: entry.lastBroken?.map((e) => [e.file, e.message]),
      error: entry.lastError,
      access,
      key: entry.state.load.key,
    };
  };

  test("a running entry, a cache started after the break, and a directory first opened after it draw the same bar", () => {
    const running = cache();
    const restarted = cache();
    try {
      running.configure(origin(), snapshot({ user: USER, project: PROJECT }));
      expect(drawnAt(running, origin())).toMatchObject({
        glyph: "P",
        broken: [],
      });

      // The project file breaks while the user's changes.
      const broken = snapshot({
        user: USER.replace(`menuGlyph: "U"`, `menuGlyph: "V"`),
        project: UNDECLARED,
      });
      running.configure(origin(), broken);
      const live = drawnAt(running, origin());
      expect(live).toEqual({
        glyph: "V",
        broken: [[pathOf("project"), expect.stringMatching(/nope/)]],
        error: null,
        access: {
          kind: "available",
          roles: ["user", "project", "local"],
          unreadable: [],
        },
        key: expect.any(String),
      });

      // A cache that starts after the break, and a directory first opened
      // after it, load the same files to the same.
      restarted.configure(origin(), broken);
      expect(drawnAt(restarted, origin())).toEqual(live);
      const sub = join(dir, "sub");
      running.configure(origin(sub), broken);
      expect(drawnAt(running, origin(sub))).toEqual(live);
    } finally {
      running.close();
      restarted.close();
    }
  });

  test("a template that does not compile draws the rest of the chain, with no load error", () => {
    const c = cache();
    try {
      c.configure(
        origin(),
        snapshot({
          user: USER,
          project: `{ segments: { bad: { template: "{{ foo" } }, root: { h: ["bad"] } }`,
        }),
      );
      expect(drawnAt(c, origin())).toMatchObject({
        glyph: "U",
        broken: [[pathOf("project"), expect.stringMatching(/Template parse error/)]],
        error: null,
        access: { kind: "available" },
      });
    } finally {
      c.close();
    }
  });
});
