// [LAW:behavior-not-structure] The shared incremental fold's own contract
// (brandon-activity-ue7), which two providers now depend on: the metrics message
// count and the activity record. Both of its subtle policies are here because
// neither is exercised by an ordinary session — the `reset` arm fires only when a
// /compact rewrites a transcript, and retention only shows itself when the file
// a fold was built from goes away.

import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { RefreshLedger } from "../../src/utils/refresh-ledger";
import {
  renameSync,
  symlinkSync,
  unlinkSync,
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  appendFileSync,
  statSync,
  utimesSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { TranscriptFold } from "../../src/utils/transcript-fold";
import type { ParsedEntry } from "../../src/utils/transcript-line";
import {
  FOLD_WINDOW_BYTES,
  readTailText,
  transcriptReads,
} from "../../src/utils/transcript-fs";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { mainChain } from "../helpers/transcript-records";
import { transcriptWindows } from "../helpers/transcript-windows";

import { claudeTranscript } from "../helpers/transcript-windows";
let dir: string;
let tick = 0;

const line = (text: string): string =>
  mainChain.user({
    at: new Date(1_700_000_000_000 + tick++ * 1000),
    content: text,
  });

const REFRESHES = new RefreshLedger().declare({
  name: "count",
  scope: "session",
  refresh: ["change"],
  lines: [],
});

// Every fold here counts entries: the smallest projection that makes "how much
// was folded, and from where" visible without reading any internal state.
const counting = (max?: number) =>
  new TranscriptFold<number>(transcriptWindows(), 
    0,
    (n: number, _e: ParsedEntry) => n + 1,
    REFRESHES,
    systemTimekeeper,
    undefined,
    max,
  );

// The fold reads only when the mtime moved, so a test that rewrites a file in the
// same millisecond must say so explicitly.
function moveMtime(path: string): void {
  const future = new Date(Date.now() + 10_000 + tick * 1000);
  utimesSync(path, future, future);
}

function write(path: string, ...lines: string[]): void {
  writeFileSync(path, lines.join(""));
  moveMtime(path);
}

const valueOf = async (
  fold: TranscriptFold<number>,
  id: string,
  path: string,
) => {
  const out = await fold.read(sessionIdOf(id), claudeTranscript(path), "change");
  if (out.kind !== "ok") throw new Error(`expected ok, got ${out.reason}`);
  return out.value;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fold-"));
  tick = 0;
});

test("only the appended bytes are folded onto the prior value", async () => {
  const path = join(dir, "a.jsonl");
  write(path, line("one"), line("two"));
  const fold = counting();
  expect(await valueOf(fold, "s", path)).toBe(2);

  appendFileSync(path, line("three"));
  moveMtime(path);
  expect(await valueOf(fold, "s", path)).toBe(3);
});

// [LAW:one-source-of-truth] The arm the module's comment calls the one that
// drifts first: the prior fold is no longer a PREFIX of this file, so splicing
// the new bytes onto it would count a transcript that no longer exists.
test("a rewrite that shrinks the file re-folds from zero, not onto the prior value", async () => {
  const path = join(dir, "b.jsonl");
  write(path, line("one"), line("two"), line("three"), line("four"));
  const fold = counting();
  expect(await valueOf(fold, "s", path)).toBe(4);

  // What a /compact leaves behind: a much shorter file at the same path.
  write(path, line("summary"));
  expect(await valueOf(fold, "s", path)).toBe(1);
});

test("an append inside the mtime tick of the last read is still read", async () => {
  const path = join(dir, "c.jsonl");
  write(path, line("one"));
  const fold = counting();
  expect(await valueOf(fold, "s", path)).toBe(1);
  // A coarse-timestamp filesystem leaves the mtime where the last read saw it;
  // the size still moves, and the stamp carries it.
  const before = statSync(path).mtime;
  appendFileSync(path, line("two"));
  utimesSync(path, before, before);
  expect(await valueOf(fold, "s", path)).toBe(2);
});

test("a session with no transcript is a real zero, never a failure", async () => {
  expect(await valueOf(counting(), "s", join(dir, "missing.jsonl"))).toBe(0);
});

// [LAW:no-silent-failure] The other side of that zero: a transcript the daemon
// cannot stat is not "no transcript". The stamp is empty, so nothing is
// believed; the read answers with the reason, cold and warm alike, and a
// warm fold's prior value is not served as current.
test(
  "a transcript whose stat fails is a failure with its reason, never an empty fold",
  async () => {
    const sub = join(dir, "locked");
    mkdirSync(sub);
    const path = join(sub, "d.jsonl");
    write(path, line("one"));
    // A re-fold from zero would count 1 again, so the step itself is counted:
    // that is what "nothing re-folded" means.
    let steps = 0;
    const warm = new TranscriptFold<number>(transcriptWindows(), 
      0,
      (n: number) => {
        steps++;
        return n + 1;
      },
      REFRESHES,
      systemTimekeeper,
    );
    expect(await valueOf(warm, "s", path)).toBe(1);
    expect(steps).toBe(1);
    expect(warm.answer(sessionIdOf("s")).kind).toBe("ok");
    const saved = path + ".saved";
    renameSync(path, saved);
    symlinkSync(path, path);
    try {
      for (const fold of [warm, counting()]) {
        const out = await fold.read(sessionIdOf("s"), claudeTranscript(path), "change");
        expect(out.kind).toBe("failed");
        // The open is what classifies, so the reason names it.
        if (out.kind === "failed")
          expect(out.reason).toMatch(/ELOOP: .*open /);
        // What a draw reads is the failure too, not the prior ok.
        expect(fold.answer(sessionIdOf("s")).kind).toBe("failed");
      }
    } finally {
      unlinkSync(path);
      renameSync(saved, path);
    }
    // Readable again: the warm fold's cursor still stands, nothing re-folded.
    expect(await valueOf(warm, "s", path)).toBe(1);
    expect(steps).toBe(1);
    expect(warm.answer(sessionIdOf("s")).kind).toBe("ok");
  },
);

// Retention is observable: the `absent` arm hands back what the session had, so a
// fold that is still retained survives its file going away and an evicted one
// starts from empty. That is what makes the READ-recency re-ordering testable —
// without it, touching an old session through the fast path would not save it.
test("the fast path re-orders for eviction, so a read keeps a session alive", async () => {
  const paths = ["x", "y", "z"].map((n) => join(dir, `${n}.jsonl`));
  for (const p of paths) write(p, line("one"), line("two"));
  const fold = counting(2);

  expect(await valueOf(fold, "x", paths[0]!)).toBe(2);
  expect(await valueOf(fold, "y", paths[1]!)).toBe(2);
  // A fast-path hit on the OLDEST session — no bytes read, but it must count as
  // use, or the next insert evicts the session that was just asked about.
  expect(await valueOf(fold, "x", paths[0]!)).toBe(2);
  expect(await valueOf(fold, "z", paths[2]!)).toBe(2);

  // `y` was the least recently used, so it went; `x` stayed.
  rmSync(paths[0]!);
  rmSync(paths[1]!);
  expect(await valueOf(fold, "x", paths[0]!)).toBe(2);
  expect(await valueOf(fold, "y", paths[1]!)).toBe(0);
});

// The fast hit's condition: a held fold whose cursor's version is the file's
// version now answers without a read; any other version reads.
test("an unchanged transcript answers from the held fold, with no read", async () => {
  const path = join(dir, "hit.jsonl");
  write(path, line("one"));
  const fold = counting();
  expect(await valueOf(fold, "s", path)).toBe(1);
  const reads = transcriptReads().reads;
  expect(await valueOf(fold, "s", path)).toBe(1);
  expect(transcriptReads().reads).toBe(reads);

  appendFileSync(path, line("two"));
  moveMtime(path);
  expect(await valueOf(fold, "s", path)).toBe(2);
  expect(transcriptReads().reads).toBeGreaterThan(reads);
});

// No stamp matches nothing: a transcript no stat can see shares no kept read,
// so its next read is a read of the file, which then exists.
test("a tail no stat could see is never served from a kept read", async () => {
  const path = join(dir, "later.jsonl");
  expect((await readTailText(path, 1024)).kind).toBe("absent");
  writeFileSync(path, "now\n");
  const read = await readTailText(path, 1024);
  expect(read.kind === "ok" && read.value.text).toBe("now\n");
});

// brandon-unfiled-3248.bfnj: the fold reads one window at a time, and a line
// longer than the window is read whole and logged through the fold's sink.
test("a multi-window transcript folds every entry, and a long line is logged", async () => {
  const path = join(dir, "big.jsonl");
  const pad = "x".repeat(1000);
  const lines = Array.from({ length: 3000 }, (_, i) => line(`${i} ${pad}`));
  lines.splice(1500, 0, line("y".repeat(Math.floor(FOLD_WINDOW_BYTES * 2.5))));
  write(path, ...lines);
  const logged: string[] = [];
  const fold = new TranscriptFold<number>(transcriptWindows(), 
    0,
    (n: number, _e: ParsedEntry) => n + 1,
    REFRESHES,
    systemTimekeeper,
    (_level, msg) => logged.push(msg),
  );

  expect(await valueOf(fold, "s", path)).toBe(3001);
  expect(logged).toEqual([
    expect.stringMatching(/^transcript long line path=".*big\.jsonl" offset=\d+ bytes=\d+$/),
  ]);
});
