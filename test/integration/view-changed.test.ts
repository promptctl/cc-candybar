import { byteCountOf } from "../../src/daemon/foundations/memory-limit";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { unscriptedLauncher } from "../helpers/scripted-launcher";
import { manualDirectoryWatches } from "../../scripts/lib/draw-fixtures/directory-watches";
// brandon-unfiled-3248.8ro6 §4e: a session's view says when what it draws
// from moved, and a feed showing the session wakes on nothing else of its
// data. It says so as it opens, and when a source it reads publishes a value
// that differs from the one stored; a re-read that finds what is stored moves
// nothing, so a still source under a fast period wakes no feed.

import fs from "node:fs";
import { HOST } from "../../scripts/lib/host";
import { locs } from "../helpers/host";

import { referencedRuns } from "../../scripts/lib/draw-fixtures/referenced-runs";
import os from "node:os";
import path from "node:path";
import { RenderCache } from "../../src/renderer/render-cache";
import { WatcherRegistry } from "../../src/daemon/cache/watchers";
import { SessionState } from "../../src/renderer/session-state";
import { viewFacts } from "../../scripts/lib/draw-fixtures/view-facts";
import { writeAtomic } from "../../src/utils/atomic-write";
import { whenObserved } from "../helpers/observed-value";

import { stateDir } from "../../src/daemon/paths";
import { bareGates } from "../helpers/gates";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { DiscoveringCache, originOf } from "../helpers/config-host";
import { TEST_ENV, TEST_ENVIRONMENT } from "../helpers/session-environment";

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

let dir: string;
let cleanups: Array<() => void>;
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ccb-changed-")));
  cleanups = [() => fs.rmSync(dir, { recursive: true, force: true })];
});
afterEach(() => {
  for (const fn of cleanups.reverse()) fn();
});

// A cache whose views report each change by session, over a config whose one
// segment reads a file source re-read every 50 ms.
function setUp() {
  const status = path.join(dir, "status.txt");
  fs.writeFileSync(status, "green");
  const configFile = path.join(dir, "bar.json5");
  // The config, its one segment drawn by `template`.
  const writeConfig = (template: string): void =>
    fs.writeFileSync(
      configFile,
      JSON.stringify({
        variables: {
          status: {
            kind: "file",
            path: status,
            parse: { text: true },
            cache: { ttl: "50ms" },
            default: "?",
          },
        },
        segments: { status: { template } },
        root: { h: ["status"] },
      }),
    );
  writeConfig("{{ .status }}");
  const watchers = new WatcherRegistry({
    watchDirectory: manualDirectoryWatches().open,
    clock: systemTimekeeper,
    counters: {
      watchersOpened: 0,
      watchersClosed: 0,
      watchRefusals: 0,
      watchErrors: 0,
      dirWatchesOpened: 0,
      dirWatchesClosed: 0,
    },
    logger: () => {},
  });
  cleanups.push(() => watchers.closeAll());
  const runs = referencedRuns(unscriptedLauncher(), TEST_ENVIRONMENT, cleanups);
  const changed: string[] = [];
  // The sessions each reload said drew from its entry, in order.
  const reloads: Array<readonly string[]> = [];
  const cache = new DiscoveringCache(
    {
      region: SAMPLE_REGION,
      editRevision: () => null,
      clock: systemTimekeeper,
      stateDir: stateDir(HOST),
      locations: locs(),
      gates: bareGates(),
      sessionState: new SessionState(),
      watchers,
      source: runs.source,
    },
    {
      budgetBytes: byteCountOf(Number.MAX_SAFE_INTEGER),
      observers: {
        onViewChanged: (sid) => changed.push(sid),
        onReload: (_entry, sessions) => reloads.push(sessions),
      },
    },
  );
  cleanups.push(() => cache.close());
  // A session's request: its view, whose runs the host references from here on.
  const open = (sid: string) => {
    const reference = cache.referenceSession(
      originOf(dir, dir, configFile),
      viewFacts(dir, sid),
    );
    runs.reference(reference.view);
    return reference;
  };
  const reload = (): void => cache.configs.again();
  return { status, changed, reloads, writeConfig, reload, open };
}

test("a view says so as it opens, once per session", () => {
  const { changed, open } = setUp();
  open("a")[Symbol.dispose]();
  open("a")[Symbol.dispose]();
  open("b")[Symbol.dispose]();
  expect(changed).toEqual(["a", "b"]);
});

test("a source re-read that finds what it stored wakes nothing; a new value wakes once", async () => {
  const { status, changed, open } = setUp();
  using reference = open("s");
  await whenObserved(
    () => reference.view.store.stored("status") === "green",
    "the source's first read",
  );
  // Its first read is a change from the default the view opened with.
  const settled = changed.length;
  expect(changed).toEqual(["s", "s"]);
  // Twenty periods of re-reads of the same text.
  await sleep(1000);
  expect(changed).toHaveLength(settled);
  writeAtomic(status, "red");
  await whenObserved(
    () => reference.view.store.stored("status") === "red",
    "the new value",
  );
  expect(changed).toHaveLength(settled + 1);
  await sleep(300);
  expect(changed).toHaveLength(settled + 1);
});

// A reload wakes the feeds of the sessions that drew from its entry: those
// whose views it reopened, and those whose config failed to load and whose
// strip now says so. An entry just created was drawn by no one.
test("a reload names the sessions that drew from its entry, whether or not it loaded", () => {
  const { reloads, writeConfig, reload, open } = setUp();
  open("a")[Symbol.dispose]();
  expect(reloads).toEqual([[]]);
  writeConfig("{{ .status }}!");
  reload();
  fs.writeFileSync(path.join(dir, "bar.json5"), "{ not json5");
  reload();
  expect(reloads).toEqual([[], ["a"], ["a"]]);
});

// A view a reload replaced is no session's bar, though the render that references
// it still draws from it: what its retired sources publish wakes no feed.
test("a view a reload retired says nothing more while a render still references it", async () => {
  const { status, changed, writeConfig, reload, open } = setUp();
  using old = open("s");
  await whenObserved(
    () => old.view.store.stored("status") === "green",
    "the first read",
  );
  // An edit, and the save's reload of it. The config's watch hears the write
  // too, and its reload of the same bytes, which can land inside the window
  // counted below, keeps the state and opens no view.
  writeConfig("{{ .status }}!");
  reload();
  using now = open("s");
  expect(now.view).not.toBe(old.view);
  await whenObserved(
    () => now.view.store.stored("status") === "green",
    "the successor's first read",
  );
  await sleep(200);
  const settled = changed.length;
  writeAtomic(status, "red");
  await whenObserved(
    () =>
      old.view.store.stored("status") === "red" &&
      now.view.store.stored("status") === "red",
    "both views' new value",
  );
  await sleep(200);
  expect(changed).toHaveLength(settled + 1);
});
