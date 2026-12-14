// An entry's config reads render-bound values, so a failed match that prints
// one throws instead of failing: entries are compared by identity, as
// booleans.
//
// The level view in the render cache: a session drawn from the saved levels up
// to the one its level key holds, while every other session at the origin
// draws the whole bar (src/renderer/render-cache.ts `getOrCreate`,
// `settleViews`). The renderer opens no file, so each case hands the cache the
// three files' texts as discovery would.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { byteCountOf } from "../../src/daemon/foundations/memory-limit";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { viewFacts } from "../../scripts/lib/draw-fixtures/view-facts";
import { HOST } from "../../scripts/lib/host";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import {
  COMPILE_BYTES,
  RenderCache,
  presetSaveIssue,
  SOURCES_NOTHING,
  type CacheEntry,
  type SourceOf,
} from "../../src/renderer/render-cache";
import type { ViewSource } from "../../src/dsl/view-source";
import { SessionState } from "../../src/renderer/session-state";
import {
  sessionIdOf,
  type SessionId,
} from "../../src/daemon/foundations/session-id";
import { locations } from "../../src/daemon/paths";
import type { ConfigSnapshot, Layer } from "../../src/config/config-snapshot";
import type { RenderOrigin } from "../../src/config-hint";
import type { LayerRole } from "../../src/config/layer-role";
import { LEVEL_KEY } from "../../src/config/view-level";
import { ASKER_GROUPS, askerOf } from "../helpers/level-groups";
import { DISCLOSURE_CLOSED } from "../../src/config/disclosure";
import { QUIET_OBSERVERS } from "../helpers/quiet-observers";
import { handedIn } from "../helpers/stored-state";
import { brokenOf } from "../helpers/discovered-load";
import { walkNodes } from "../../src/config/dsl-types";
import { rootNode } from "../../src/config/root";

const S1 = sessionIdOf("s1");
const S2 = sessionIdOf("s2");

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cc-candybar-level-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const origin = (): RenderOrigin => ({
  projectDir: dir,
  cwd: dir,
  target: { source: "search" },
});

const layer = (role: LayerRole, content: Layer["content"]): Layer => ({
  role,
  path: join(dir, `${role}.json5`),
  content,
  listed: {},
});
// The user's file places the level groups a session holds a level through.
const ASKERS = JSON.stringify(ASKER_GROUPS);
const ASKER_NODES = ASKERS.slice(1, -1);
const padded = (role: LayerRole, padding: number): Layer =>
  layer(role, {
    kind: "text",
    text:
      role === "user"
        ? `{ globals: { padding: ${padding} }, root: { h: ${ASKERS} } }`
        : `{ globals: { padding: ${padding} } }`,
  });

// Global, the project and local each set the same setting.
const snapshot = (chain: Layer[]): ConfigSnapshot => ({
  chain,
  repo: { standing: "approved", dir, unproven: null },
  plugins: [],
  strays: [],
  checkout: null,
  notices: [],
  watch: null,
});
const THREE = () =>
  snapshot([padded("user", 1), padded("project", 2), padded("local", 3)]);

function levelCache(
  source: SourceOf<ViewSource> = SOURCES_NOTHING,
  maxEntries?: number,
  // A log line the cache throws on instead of writing, as a defect would.
  refuses: (line: string) => boolean = () => false,
) {
  const sessionState = new SessionState();
  for (const sid of [S1, S2]) handedIn(sessionState, sid);
  const logs: string[] = [];
  const cache = new RenderCache(
    {
      region: SAMPLE_REGION,
      editRevision: () => null,
      clock: systemTimekeeper,
      locations: locations(HOST),
      sessionState,
      source,
      log: (_level, line) => {
        if (refuses(line)) throw new Error(`refused: ${line}`);
        logs.push(line);
      },
    },
    {
      observers: QUIET_OBSERVERS,
      budgetBytes: byteCountOf(64 * COMPILE_BYTES),
      ...(maxEntries !== undefined && { maxEntries }),
    },
  );
  const hold = (sid: SessionId, level: LayerRole) =>
    sessionState.set(sid, LEVEL_KEY, askerOf(level));
  const letGo = (sid: SessionId) =>
    sessionState.set(sid, LEVEL_KEY, DISCLOSURE_CLOSED);
  const padding = (entry: CacheEntry) => entry.state.config.globals.padding;
  // A render's opening of the session's view, as a request makes it.
  const request = (sid: SessionId) => {
    using reference = cache.referenceSession(origin(), viewFacts(dir, sid));
    return reference.entry;
  };
  const drawn = (sid: SessionId) => {
    using reference = cache.referenceView(sid);
    return reference?.entry;
  };
  return { cache, sessionState, logs, hold, letGo, padding, request, drawn };
}

describe("a session's bar at one saved level", () => {
  test("each level draws its own file's value, and no level draws every file", () => {
    const { cache, hold, letGo, padding } = levelCache();
    try {
      cache.configure(origin(), THREE());
      expect(padding(cache.getOrCreate(origin(), S1))).toBe(3);
      for (const [level, value] of [
        ["user", 1],
        ["project", 2],
        ["local", 3],
      ] as const) {
        hold(S1, level);
        expect(padding(cache.getOrCreate(origin(), S1))).toBe(value);
      }
      letGo(S1);
      expect(padding(cache.getOrCreate(origin(), S1))).toBe(3);
    } finally {
      cache.close();
    }
  });

  test("each level draws a placement's settings from the files up to it, held by address or on the node", () => {
    const { cache, hold, letGo } = levelCache();
    const gauge = `{ seg: "gauge", settings: { tone: "a" } }`;
    const segments = `segments: { gauge: { template: "{{ .settings.tone }}", settings: { tone: { label: "tone", domain: ["a", "b", "c"], default: "a" } } } }`;
    const addressed = (tone: string) =>
      `{ placements: { gauge: { settings: { tone: "${tone}" } } } }`;
    const toneOf = (entry: CacheEntry) =>
      [...walkNodes(rootNode(entry.state.config.root))].flatMap((node) =>
        node.kind === "segment" && node.name === "gauge" ? [node.settings] : [],
      )[0];
    try {
      cache.configure(
        origin(),
        snapshot([
          layer("user", {
            kind: "text",
            text: `{ ${segments}, root: { h: [${ASKER_NODES}, ${gauge}] } }`,
          }),
          layer("project", { kind: "text", text: addressed("b") }),
          layer("local", { kind: "text", text: addressed("c") }),
        ]),
      );
      expect(toneOf(cache.getOrCreate(origin(), S1))).toEqual({ tone: "c" });
      for (const [level, tone] of [
        ["user", "a"],
        ["project", "b"],
        ["local", "c"],
      ] as const) {
        hold(S1, level);
        expect(toneOf(cache.getOrCreate(origin(), S1))).toEqual({ tone });
      }
      letGo(S1);
      expect(toneOf(cache.getOrCreate(origin(), S1))).toEqual({ tone: "c" });
    } finally {
      cache.close();
    }
  });

  test("a view is one session's: another session at the origin draws every level", () => {
    const { cache, hold, padding, request, drawn } = levelCache();
    try {
      cache.configure(origin(), THREE());
      hold(S1, "user");
      request(S1);
      request(S2);
      expect(padding(drawn(S1)!)).toBe(1);
      expect(padding(drawn(S2)!)).toBe(3);
      expect(drawn(S2) === cache.getOrCreate(origin())).toBe(true);
    } finally {
      cache.close();
    }
  });

  test("sessions at one origin and level share one entry", () => {
    const { cache, hold, request } = levelCache();
    try {
      cache.configure(origin(), THREE());
      hold(S1, "project");
      hold(S2, "project");
      expect(request(S1) === request(S2)).toBe(true);
    } finally {
      cache.close();
    }
  });

  // Viewing global in a repository with no file of its own draws what the
  // whole bar draws, so it is the whole bar's entry, never a copy that would
  // run the directory's sources again.
  test("a level that cuts nothing is the whole bar's entry", () => {
    const { cache, hold } = levelCache();
    try {
      cache.configure(
        origin(),
        snapshot([
          padded("user", 1),
          layer("project", { kind: "absent" }),
          layer("local", { kind: "absent" }),
        ]),
      );
      hold(S1, "user");
      expect(
        cache.getOrCreate(origin(), S1) === cache.getOrCreate(origin()),
      ).toBe(true);
      expect(cache.size).toBe(1);
    } finally {
      cache.close();
    }
  });

  test("holding and letting go move the session's view between requests, and back onto the very whole entry", () => {
    const { cache, hold, letGo, padding, request, drawn } = levelCache();
    try {
      cache.configure(origin(), THREE());
      const whole = request(S1);
      const state = whole.state;
      hold(S1, "user");
      cache.settleViews();
      expect(padding(drawn(S1)!)).toBe(1);
      expect(drawn(S1)!.whole === whole).toBe(true);
      letGo(S1);
      cache.settleViews();
      expect(drawn(S1) === whole).toBe(true);
      // Letting go rebuilt nothing: the whole bar stayed loaded throughout.
      expect(whole.state === state).toBe(true);
    } finally {
      cache.close();
    }
  });

  test("what a session may write is the whole bar's at every level", () => {
    const { cache, hold, request } = levelCache();
    try {
      cache.configure(origin(), THREE());
      const access = () => {
        using reference = cache.referenceView(S1);
        return reference!.view.configAccess();
      };
      request(S1);
      const whole = access();
      expect(whole).toEqual({
        kind: "available",
        roles: ["user", "project", "local"],
        unreadable: [],
      });
      for (const level of ["user", "project"] as const) {
        hold(S1, level);
        cache.settleViews();
        expect(access()).toEqual(whole);
      }
    } finally {
      cache.close();
    }
  });

  // A view held while every file loads; then the local file it cuts can no
  // longer be read. The view at global still loads, a file nobody could read
  // is never written over, and a new preset, whose name must avoid every name
  // that file could hold, is withheld; every other save stays offered.
  test("a file the view cuts that could not be read withholds only itself and a new preset", () => {
    const { cache, hold, request, padding } = levelCache();
    try {
      cache.configure(origin(), THREE());
      request(S1);
      hold(S1, "user");
      cache.configure(
        origin(),
        snapshot([
          padded("user", 1),
          padded("project", 2),
          layer("local", { kind: "unreadable", error: "EACCES" }),
        ]),
      );
      request(S1);
      using reference = cache.referenceView(S1);
      expect(padding(reference!.entry)).toBe(1);
      const access = reference!.view.configAccess();
      expect(access).toMatchObject({
        kind: "available",
        roles: ["user", "project"],
      });
      expect(presetSaveIssue(access)).toContain("could not be read");
    } finally {
      cache.close();
    }
  });

  // A view held while every file loads; then the local file it cuts stops
  // loading. The whole bar draws without it and names it, and a save from
  // the view to another file still lands.
  test("a file the view cuts that does not load leaves every other save offered", () => {
    const { cache, hold, request, padding } = levelCache();
    try {
      cache.configure(origin(), THREE());
      request(S1);
      hold(S1, "user");
      cache.configure(
        origin(),
        snapshot([
          padded("user", 1),
          padded("project", 2),
          layer("local", {
            kind: "text",
            text: "{ globals: { padding: 'wide' } }",
          }),
        ]),
      );
      request(S1);
      using reference = cache.referenceView(S1);
      expect(padding(reference!.entry)).toBe(1);
      expect(reference!.view.configAccess().kind).toBe("available");
      expect(brokenOf(reference!.entry.whole.state)).toContain("padding");
    } finally {
      cache.close();
    }
  });

  // The user's file draws an action only the project's declares: the whole
  // bar loads, while the files up to global leave the user's out, and the
  // bar at that level names it. A save is judged on the whole bar, where the
  // user's file loads, so saves stay offered.
  test("a level whose own files do not load names the file on its bar", () => {
    const { cache, hold, request } = levelCache();
    try {
      cache.configure(
        origin(),
        snapshot([
          layer("user", {
            kind: "text",
            text: `{ segments: { said: { template: '{{ action "extra" "X" }}' } }, root: { h: ['said', ${ASKER_NODES}] } }`,
          }),
          layer("project", {
            kind: "text",
            text: "{ actions: { extra: { set: 'k', to: 'v' } } }",
          }),
        ]),
      );
      request(S1);
      const access = () => {
        using reference = cache.referenceView(S1);
        return reference!.view.configAccess();
      };
      expect(access().kind).toBe("available");
      hold(S1, "user");
      cache.settleViews();
      expect(access().kind).toBe("available");
      using reference = cache.referenceView(S1);
      expect(brokenOf(reference!.entry.state)).toContain("extra");
    } finally {
      cache.close();
    }
  });

  test("a config offered while a view is held reaches the view", () => {
    const { cache, hold, padding, request, drawn } = levelCache();
    try {
      cache.configure(origin(), THREE());
      hold(S1, "user");
      request(S1);
      cache.configure(
        origin(),
        snapshot([padded("user", 4), padded("project", 2), padded("local", 3)]),
      );
      cache.settleViews();
      expect(padding(drawn(S1)!)).toBe(4);
      expect(padding(cache.getOrCreate(origin()))).toBe(3);
    } finally {
      cache.close();
    }
  });

  // An entry the map no longer serves cannot decide a view's access.
  test("evicting the whole entry takes its level entries with it", () => {
    const { cache, hold, request, drawn } = levelCache(SOURCES_NOTHING, 2);
    const elsewhere = mkdtempSync(join(tmpdir(), "cc-candybar-level-"));
    try {
      cache.configure(origin(), THREE());
      hold(S1, "user");
      request(S1);
      expect(cache.size).toBe(2);
      // A third entry evicts the oldest, the whole bar S1's view cuts.
      const other = {
        projectDir: elsewhere,
        cwd: elsewhere,
        target: { source: "search" },
      } as const;
      cache.configure(other, snapshot([padded("user", 1)]));
      cache.getOrCreate(other);
      expect(cache.size).toBe(1);
      expect(drawn(S1) === undefined).toBe(true);
    } finally {
      cache.close();
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  // An open feed draws its session's level entry, and the access it shows
  // is read off the whole entry beneath it: pressure evicts neither.
  test("a pinned session keeps its level entry and the whole entry it cuts", () => {
    const { cache, hold, request, drawn, logs } = levelCache(
      SOURCES_NOTHING,
      2,
    );
    const elsewhere = mkdtempSync(join(tmpdir(), "cc-candybar-level-"));
    try {
      cache.configure(origin(), THREE());
      hold(S1, "user");
      const level = request(S1);
      const unpin = cache.pin(S1);
      const other = {
        projectDir: elsewhere,
        cwd: elsewhere,
        target: { source: "search" },
      } as const;
      cache.configure(other, snapshot([padded("user", 1)]));
      cache.getOrCreate(other);
      expect(drawn(S1) === level).toBe(true);
      expect(cache.size).toBe(3);
      expect(logs).toContainEqual(
        expect.stringMatching(/render-cache over budget/),
      );
      unpin();
    } finally {
      cache.close();
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  test("one session whose view fails to open on its level stalls no other's", () => {
    let failing = true;
    const { cache, hold, padding, request, drawn, logs } = levelCache(
      (view) => {
        if (
          failing &&
          view.sessionId === S1 &&
          view.state.config.globals.padding === 1
        )
          throw new Error("the level view broke");
        return SOURCES_NOTHING(view);
      },
    );
    try {
      cache.configure(origin(), THREE());
      request(S1);
      request(S2);
      hold(S1, "user");
      hold(S2, "project");
      cache.settleViews();
      expect(String(cache.openFailure(S1)?.error)).toBe(
        "Error: the level view broke",
      );
      expect(logs).toContainEqual(
        expect.stringMatching(/^session view settle failed sid="s1"/),
      );
      expect(padding(drawn(S2)!)).toBe(2);
      failing = false;
    } finally {
      cache.close();
    }
  });
  // [LAW:no-ambient-temporal-coupling] A settle runs as every turn ends and
  // before every due draw, so a load that throws is tried once for what the
  // session draws, and again by its next request, which says so on its bar.
  test("a level whose load throws is tried once per move, and the session's next request tries it again", () => {
    let refusing = false;
    let attempts = 0;
    const { cache, hold, logs, padding, request } = levelCache(
      SOURCES_NOTHING,
      undefined,
      (line) => {
        if (!refusing || !line.startsWith("render-cache compile built"))
          return false;
        attempts++;
        return true;
      },
    );
    // Each file draws its own words, so each level compiles on its own.
    const worded = (role: LayerRole, value: number): Layer =>
      layer(role, {
        kind: "text",
        text: `{ globals: { padding: ${value} }, segments: { said: { template: '${role}' } }, root: { h: ['said'${role === "user" ? `, ${ASKER_NODES}` : ""}] } }`,
      });
    try {
      cache.configure(
        origin(),
        snapshot([worded("user", 1), worded("project", 2), worded("local", 3)]),
      );
      request(S1);
      hold(S1, "user");
      refusing = true;
      for (const _turn of [1, 2, 3]) cache.settleViews();
      expect(attempts).toBe(1);
      expect(
        logs.filter((line) =>
          line.startsWith('session view settle failed sid="s1"'),
        ),
      ).toHaveLength(1);
      expect(() => request(S1)).toThrow(/refused: render-cache compile built/);
      expect(attempts).toBe(2);
      refusing = false;
      expect(padding(request(S1))).toBe(1);
    } finally {
      cache.close();
    }
  });
});
