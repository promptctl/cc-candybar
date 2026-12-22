// [LAW:behavior-not-structure] The binary watch (brandon-unfiled-3248.bsz):
// a daemon whose bundle is rebuilt or deleted exits; one whose bundle is
// untouched, or merely unreadable, runs on — measured over real files by
// whether `exit` was called and what the log says.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeBinaryWatch, stampMoved } from "../../src/daemon/binary-watch";
import { ABSENT } from "../../src/utils/outcome";
import type { LogLevel } from "../../src/utils/logger";
import { systemTimekeeper } from "../../scripts/lib/system-clock";

let dir: string;
let bundle: string;
let exits: number;
let lines: Array<[LogLevel, string]>;

const watch = (
  targets = [bundle],
  stat: (p: string) => { mtimeMs: number } = fs.statSync,
  replace?: () => Promise<void>,
) =>
  makeBinaryWatch({
    clock: systemTimekeeper,
    targets,
    intervalMs: 60_000,
    stat,
    replace,
    exit: () => exits++,
    log: (level, msg) => lines.push([level, msg]),
  });

// The install's record of the host's bundle is a target like the bundle: an
// install that points it at other code changes no file this host runs.
describe("the install's record of the host's bundle", () => {
  test("a record first written under a running host ends it", () => {
    const record = path.join(dir, "host-bundle");
    watch([bundle, record]).arm();
    fs.writeFileSync(record, `${bundle}\n`);
    jest.advanceTimersByTime(60_000);
    expect(exits).toBe(1);
    expect(lines).toEqual([
      ["info", `binary changed (${record}); shutting down`],
    ]);
  });

  test("a record pointed at other code ends the host that boot read it from", () => {
    const record = path.join(dir, "host-bundle");
    fs.writeFileSync(record, `${bundle}\n`);
    watch([bundle, record]).arm();
    const later = new Date(fs.statSync(record).mtimeMs + 5_000);
    fs.writeFileSync(record, "/elsewhere/dist/index.mjs\n");
    fs.utimesSync(record, later, later);
    jest.advanceTimersByTime(60_000);
    expect(exits).toBe(1);
  });

  test("an untouched record keeps the host running", () => {
    const record = path.join(dir, "host-bundle");
    fs.writeFileSync(record, `${bundle}\n`);
    watch([bundle, record]).arm();
    jest.advanceTimersByTime(120_000);
    expect(exits).toBe(0);
  });
});

test("a closed watch samples no more", () => {
  const closing = watch();
  closing.arm();
  closing.close();
  fs.rmSync(bundle);
  jest.advanceTimersByTime(120_000);
  expect(exits).toBe(0);
});

test("a pending replacement stands alone and a failed one retries at the next check", async () => {
  let fail!: (error: Error) => void;
  const first = new Promise<void>((_, reject) => {
    fail = reject;
  });
  const replace = jest
    .fn()
    .mockReturnValueOnce(first)
    .mockResolvedValue(undefined);
  watch([bundle], fs.statSync, replace).arm();
  const later = new Date(fs.statSync(bundle).mtimeMs + 5_000);
  fs.utimesSync(bundle, later, later);
  jest.advanceTimersByTime(120_000);
  expect(replace).toHaveBeenCalledTimes(1);
  fail(new Error("not ready"));
  await jest.advanceTimersByTimeAsync(60_000);
  expect(replace).toHaveBeenCalledTimes(2);
  jest.advanceTimersByTime(60_000);
  expect(replace).toHaveBeenCalledTimes(2);
  expect(exits).toBe(0);
});

beforeEach(() => {
  jest.useFakeTimers();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "binary-watch-"));
  fs.mkdirSync(path.join(dir, "dist"));
  bundle = path.join(dir, "dist", "index.mjs");
  fs.writeFileSync(bundle, "// bundle");
  exits = 0;
  lines = [];
});

afterEach(() => {
  jest.useRealTimers();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("an untouched bundle keeps the daemon running", () => {
  watch().arm();
  jest.advanceTimersByTime(60_000);
  expect(exits).toBe(0);
  expect(lines).toEqual([]);
});

test("a rebuilt bundle ends the daemon", () => {
  const w = watch();
  w.arm();
  const later = new Date(fs.statSync(bundle).mtimeMs + 5_000);
  fs.utimesSync(bundle, later, later);
  jest.advanceTimersByTime(60_000);
  expect(exits).toBe(1);
  expect(lines).toEqual([
    ["info", `binary changed (${bundle}); shutting down`],
  ]);
});

test("an old bundle removed by a relocation still checks for a replacement", async () => {
  const replace = jest.fn().mockResolvedValue(undefined);
  watch([bundle], fs.statSync, replace).arm();
  fs.rmSync(bundle);
  await jest.advanceTimersByTimeAsync(60_000);
  expect(replace).toHaveBeenCalledTimes(1);
  expect(exits).toBe(0);
});

test("a deleted bundle ends the daemon", () => {
  const w = watch();
  w.arm();
  fs.rmSync(dir, { recursive: true, force: true });
  jest.advanceTimersByTime(60_000);
  expect(exits).toBe(1);
  expect(lines).toEqual([["info", `binary gone (${bundle}); shutting down`]]);
});

test("a bundle under a file where its directory was is gone", () => {
  const w = watch();
  w.arm();
  fs.rmSync(path.join(dir, "dist"), { recursive: true });
  fs.writeFileSync(path.join(dir, "dist"), "not a directory");
  jest.advanceTimersByTime(60_000);
  expect(exits).toBe(1);
});

// A stat that fails other than ENOENT/ENOTDIR, driven through the watch's
// stat edge: a chmod cannot refuse a stat to root.
const refusing = (refused: () => boolean) => (p: string) => {
  if (refused()) {
    throw Object.assign(new Error(`EACCES: permission denied, stat '${p}'`), {
      code: "EACCES",
    });
  }
  return fs.statSync(p);
};

test("a bundle the daemon cannot read says nothing about the bundle: it warns and runs on", () => {
  let refused = false;
  const w = watch(
    [bundle],
    refusing(() => refused),
  );
  w.arm();
  refused = true;
  jest.advanceTimersByTime(60_000);
  expect(exits).toBe(0);
  expect(lines).toEqual([
    [
      "warn",
      `binary stat failed (${bundle}): EACCES: permission denied, stat '${bundle}'`,
    ],
  ]);
});

test("a bundle unreadable at boot is reported once, when the watch arms, and not watched", () => {
  let refused = true;
  const w = watch(
    [bundle],
    refusing(() => refused),
  );
  refused = false;
  w.arm();
  const later = new Date(fs.statSync(bundle).mtimeMs + 5_000);
  fs.utimesSync(bundle, later, later);
  jest.advanceTimersByTime(3 * 60_000);
  jest.advanceTimersByTime(60_000);
  expect(exits).toBe(0);
  expect(lines).toEqual([
    [
      "warn",
      `binary stat failed at boot (${bundle}): EACCES: permission denied, stat '${bundle}'; not watched`,
    ],
  ]);
});

test("one moved target among several ends the daemon once", () => {
  const other = path.join(dir, "shim");
  fs.writeFileSync(other, "#!/bin/sh");
  const w = watch([other, bundle]);
  w.arm();
  fs.rmSync(bundle);
  jest.advanceTimersByTime(60_000);
  expect(exits).toBe(1);
});

// [LAW:one-source-of-truth] The one rule a shipped feeder hands over by too:
// a stat that failed, then or now, moves nothing.
test("a stamp moves when its mtime changes or the file comes or goes, never on a failed stat", () => {
  const at = (value: number) => ({ kind: "ok", value }) as const;
  const unread = { kind: "failed", reason: "EIO", during: "read" } as never;
  expect(stampMoved(at(1), at(1))).toBe(false);
  expect(stampMoved(at(1), at(2))).toBe(true);
  expect(stampMoved(at(1), ABSENT)).toBe(true);
  expect(stampMoved(ABSENT, at(1))).toBe(true);
  expect(stampMoved(at(1), unread)).toBe(false);
  expect(stampMoved(unread, at(1))).toBe(false);
});
