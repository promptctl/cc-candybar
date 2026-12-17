// The daemon's forward reads: a transcript window is read and parsed once for
// the folds that read it together, which keeps a restart's folds of one
// transcript from parsing it once per fold.

import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionUsageStore } from "../../src/daemon/cache/session-usage-store";
import { ContextProvider } from "../../src/daemon/cache/context-provider";
import { MetricsProvider } from "../../src/daemon/cache/metrics-provider";
import { ActivityProvider } from "../../src/segments/activity";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { RefreshLedger } from "../../src/utils/refresh-ledger";
import { failed } from "../../src/utils/outcome";
import { foldAppended } from "../../src/utils/claude";
import {
  FOLD_WINDOW_BYTES,
  TranscriptWindows,
} from "../../src/utils/transcript-fs";
import {
  inProcessParser,
  type TranscriptParser,
} from "../../src/utils/transcript-parser";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { HOST } from "../../scripts/lib/host";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { settledPrices } from "../helpers/prices";
import { mainChain, transcriptRecords } from "../helpers/transcript-records";
import { transcriptWindows } from "../helpers/transcript-windows";

import { claudeTranscript } from "../helpers/transcript-windows";
import { CLAUDE_TRANSCRIPT_FORMAT } from "../../src/utils/transcript-line";
const SID = sessionIdOf("windows-session");
const at = new Date("2026-12-07T10:00:00.000Z");

// A parser that counts its parses, and fails while `failing` says so.
function countingParser(failing: () => boolean = () => false): {
  readonly parser: TranscriptParser;
  readonly parses: () => number;
} {
  const inner = inProcessParser();
  let parses = 0;
  return {
    parser: {
      parse: (bytes) => {
        parses++;
        return failing()
          ? Promise.resolve(failed("transcript parse threw: boom", "parse"))
          : inner.parse(bytes, CLAUDE_TRANSCRIPT_FORMAT);
      },
      close: () => inner.close(),
    },
    parses: () => parses,
  };
}

const response = (
  chain: ReturnType<typeof transcriptRecords>,
  i: number,
  text = "ok",
) =>
  chain.assistant({
    at,
    id: `m-${i}`,
    requestId: `r-${i}`,
    model: "claude-opus-5-5",
    usage: { input_tokens: 10, output_tokens: 5 },
    stopReason: "end_turn",
    content: [{ type: "text", text }],
  });

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "transcript-windows-"));
});
// Every store a case built, closed as it ends: its sweep period is armed.
const stores: SessionUsageStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  rmSync(dir, { recursive: true, force: true });
});

function lanes(windows: TranscriptWindows) {
  const ledger = new RefreshLedger();
  const clock = systemTimekeeper;
  const store = new SessionUsageStore({
    windows,
    ledger,
    timeZone: SAMPLE_REGION.timeZone,
    prices: settledPrices,
    clock,
    host: HOST,
  });
  stores.push(store);
  return {
    store,
    context: new ContextProvider({ windows, clock, ledger }),
    metrics: new MetricsProvider({ windows, clock, ledger }),
    activity: new ActivityProvider({ windows, clock, ledger }),
  };
}

// How many windows one fold of `path` reads, parsed by a parser of its own.
async function windowsOf(path: string): Promise<number> {
  const alone = countingParser();
  const read = await foldAppended(
    new TranscriptWindows(alone.parser),
    claudeTranscript(path),
    undefined,
    0,
    (n, entries) => n + entries.length,
  );
  if (read.kind !== "ok") throw new Error(`fold ${read.kind}`);
  return alone.parses();
}

describe("TranscriptWindows — each window parsed once for every fold of it", () => {
  test("a session's four lanes, started in one turn, parse each window once", async () => {
    const t = join(dir, `${SID}.jsonl`);
    const padding = "x".repeat(4096);
    const lines: string[] = [];
    for (let i = 0; lines.join("").length < FOLD_WINDOW_BYTES * 2.5; i++)
      lines.push(response(mainChain, i, padding));
    writeFileSync(t, lines.join(""));
    const windowCount = await windowsOf(t);
    expect(windowCount).toBeGreaterThanOrEqual(3);

    const counted = countingParser();
    const { store, context, metrics, activity } = lanes(
      new TranscriptWindows(counted.parser),
    );
    try {
      const [usage, ctx, msgs, act] = await Promise.all([
        store.refresh(SID, claudeTranscript(t), "first").usage(),
        context.refresh(SID, claudeTranscript(t), "first"),
        metrics.refresh(SID, claudeTranscript(t), "first"),
        activity.refresh(SID, claudeTranscript(t), "first"),
      ]);
      expect([usage.kind, ctx.kind, msgs.kind, act.kind]).toEqual([
        "ok",
        "ok",
        "ok",
        "ok",
      ]);
      expect(counted.parses()).toBe(windowCount);
    } finally {
      store.close();
    }
  });

  test("folds that start together share every window, though the transcript grows between their reads", async () => {
    const t = join(dir, `${SID}.jsonl`);
    const padding = "x".repeat(4096);
    const lines: string[] = [];
    for (let i = 0; lines.join("").length < FOLD_WINDOW_BYTES * 2.5; i++)
      lines.push(response(mainChain, i, padding));
    writeFileSync(t, lines.join(""));
    const windowCount = await windowsOf(t);
    const before = statSync(t).size;

    const counted = countingParser();
    // A session writing a line just before each later read of either fold,
    // so each fold asks for its next window of a file that has grown since
    // the other one asked.
    let written = 0;
    class Growing extends TranscriptWindows {
      override read(...args: Parameters<TranscriptWindows["read"]>) {
        if (args[2] !== undefined)
          appendFileSync(t, response(mainChain, 10_000 + written++));
        return super.read(...args);
      }
    }
    const windows = new Growing(counted.parser);
    const fold = () =>
      foldAppended(
        windows,
        claudeTranscript(t),
        undefined,
        0,
        (n, entries) => n + entries.length,
      );
    const [a, b] = await Promise.all([fold(), fold()]);
    if (a.kind !== "ok" || b.kind !== "ok") throw new Error("a fold failed");

    expect(counted.parses()).toBe(windowCount);
    expect(b.value.folded).toEqual(a.value.folded);
    // Both end where their shared first read saw the file end; what was
    // written since is the next fold's.
    expect(a.value.folded.cursor.offset).toBe(before);
    expect(windows.stats()).toEqual({
      reads: 2 * windowCount,
      shared: windowCount,
      parsed: windowCount,
      unread: 0,
      parseFailed: 0,
      waiting: 0,
    });
  });

  test("a long line still being written is read again once it is whole", async () => {
    const t = join(dir, `${SID}.jsonl`);
    const whole = response(mainChain, 0);
    const long = response(mainChain, 1, "y".repeat(FOLD_WINDOW_BYTES + 10));
    // The long line written but for its newline, then a second fold of the
    // file once it is whole and another line follows it.
    writeFileSync(t, whole + long.slice(0, -1));
    const windows = transcriptWindows();
    const count = (n: number, entries: readonly unknown[]) =>
      n + entries.length;
    const partial = await foldAppended(windows, claudeTranscript(t), undefined, 0, count);
    if (partial.kind !== "ok") throw new Error("the first fold failed");
    expect(partial.value.folded.value).toBe(1);

    appendFileSync(t, "\n" + response(mainChain, 2));
    const grown = await foldAppended(
      windows,
      claudeTranscript(t),
      partial.value.folded,
      0,
      count,
    );
    if (grown.kind !== "ok") throw new Error("the second fold failed");
    expect(grown.value.folded.value).toBe(3);
    expect(grown.value.folded.cursor.offset).toBe(statSync(t).size);
  });

  test("a sidechain's ownership check and its fold share one parse", async () => {
    const t = join(dir, `${SID}.jsonl`);
    writeFileSync(t, response(mainChain, 0));
    const subagents = join(dir, SID, "subagents");
    mkdirSync(subagents, { recursive: true });
    const side = transcriptRecords({ isSidechain: true, sessionId: SID });
    writeFileSync(join(subagents, "agent-a.jsonl"), response(side, 1));

    const counted = countingParser();
    const { store } = lanes(new TranscriptWindows(counted.parser));
    try {
      const usage = await store.refresh(SID, claudeTranscript(t), "first").usage();
      expect(usage.kind).toBe("ok");
      // The main transcript's one window and the sidechain's one window.
      expect(counted.parses()).toBe(2);
    } finally {
      store.close();
    }
  });

  test("a failed parse fails every fold that joined it, and is parsed again by the next read", async () => {
    const t = join(dir, `${SID}.jsonl`);
    writeFileSync(t, response(mainChain, 0));
    let failing = true;
    const counted = countingParser(() => failing);
    const { context, metrics, activity } = lanes(
      new TranscriptWindows(counted.parser),
    );
    const reads = () =>
      Promise.all([
        context.refresh(SID, claudeTranscript(t), "first"),
        metrics.refresh(SID, claudeTranscript(t), "first"),
        activity.refresh(SID, claudeTranscript(t), "first"),
      ]);

    const broken = await reads();
    expect(broken).toEqual(
      broken.map(() =>
        expect.objectContaining({
          kind: "failed",
          failedAt: "parse",
          reason: expect.stringMatching(/: transcript parse threw: boom$/),
        }),
      ),
    );
    expect(counted.parses()).toBe(1);

    failing = false;
    const mended = await reads();
    expect(mended.map((r) => r.kind)).toEqual(["ok", "ok", "ok"]);
    expect(counted.parses()).toBe(2);
  });

  test("a window held whole for a line longer than a window is not kept for the next fold", async () => {
    const kept = join(dir, "kept.jsonl");
    const long = join(dir, "long.jsonl");
    writeFileSync(kept, response(mainChain, 0));
    writeFileSync(
      long,
      response(mainChain, 1, "y".repeat(FOLD_WINDOW_BYTES + 10)),
    );
    const counted = countingParser();
    const windows = new TranscriptWindows(counted.parser);
    const foldTwice = async (path: string) => {
      for (let i = 0; i < 2; i++) {
        const read = await foldAppended(windows, claudeTranscript(path), undefined, 0, (n) => n);
        expect(read.kind).toBe("ok");
      }
    };

    await foldTwice(kept);
    expect(counted.parses()).toBe(1);
    await foldTwice(long);
    expect(counted.parses()).toBe(3);
  });
});
