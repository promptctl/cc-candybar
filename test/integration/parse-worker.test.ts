// The parse worker: a real worker thread parses as the line parse does in
// place, a worker that dies fails the parses it held and the next parse
// starts another, and a closed parser starts nothing.

import path from "node:path";
import { workerParserPort } from "../../src/daemon/parse-worker";
import { parseWorkerScript } from "../../src/daemon/parse-worker-script";
import type { TranscriptParser } from "../../src/utils/transcript-parser";
import { parseLines } from "../../src/utils/transcript-window";
import { REPO } from "../../scripts/lib/repo.cjs";
import { mainChain } from "../helpers/transcript-records";
import { atTestEnd } from "../helpers/test-end";

import { CLAUDE_TRANSCRIPT_FORMAT } from "../../src/utils/transcript-line";
const at = new Date("2026-12-07T10:00:00.000Z");
const records = mainChain;
const text =
  records.user({ at, content: "go" }) +
  "not json\n" +
  records.assistant({
    at,
    id: "m-1",
    requestId: "r-1",
    model: "claude-opus-5-5",
    usage: { input_tokens: 3, output_tokens: 5 },
    stopReason: "end_turn",
    content: [{ type: "text", text: "done ✓" }],
  });
const bytesOf = (s: string) => new TextEncoder().encode(s).buffer;

function parserOver(script: string): {
  readonly parser: TranscriptParser;
  readonly logged: string[];
} {
  const logged: string[] = [];
  const parser = workerParserPort({ script, heapMb: 64 })({
    log: (level, message) => logged.push(`${level} ${message}`),
  });
  atTestEnd("the parse worker", () => parser.close());
  return { parser, logged };
}

// A worker that answers every window as parsed empty, and exits with code 7
// on a window that starts with `!`.
const EXITS_ON_MARK = `
  const { parentPort } = require("node:worker_threads");
  parentPort.on("message", ({ id, bytes }) => {
    if (new Uint8Array(bytes)[0] === 0x21) process.exit(7);
    parentPort.postMessage({
      id,
      parsed: { entries: [], lines: 0, dropped: null, firstLine: { kind: "none" } },
    });
  });
`;

describe("workerParserPort — the transcript parse on a thread of its own", () => {
  test("a daemon run from source has its worker parse as parseLines does", async () => {
    const { parser } = parserOver(
      parseWorkerScript(path.join(REPO, "src", "transcript-parse-worker.ts")),
    );
    const parsed = await parser.parse(bytesOf(text), CLAUDE_TRANSCRIPT_FORMAT);
    expect(parsed).toEqual({
      kind: "ok",
      value: parseLines(new TextEncoder().encode(text), CLAUDE_TRANSCRIPT_FORMAT),
    });
  });

  test("a worker that dies fails the window it died on, and the windows behind it parse on the next", async () => {
    const { parser, logged } = parserOver(EXITS_ON_MARK);
    const [marked, behind] = await Promise.all([
      parser.parse(bytesOf("!\n"), CLAUDE_TRANSCRIPT_FORMAT),
      parser.parse(bytesOf("{}\n"), CLAUDE_TRANSCRIPT_FORMAT),
    ]);
    expect(marked).toEqual({
      kind: "failed",
      failedAt: "parse",
      reason: "transcript parse worker exited with code 7",
    });
    expect(behind.kind).toBe("ok");
    expect(logged).toContain(
      "warn transcript parse worker exited with code 7; parses failed=1 reposted=1",
    );
    expect(
      logged.filter((line) =>
        line.startsWith("info transcript parse worker started"),
      ),
    ).toHaveLength(2);
  });

  test("the worker runs under the heap cap it is given", async () => {
    // A worker that answers with its own old-generation cap as the line count.
    const { parser } = parserOver(`
      const { parentPort, resourceLimits } = require("node:worker_threads");
      parentPort.on("message", ({ id }) => {
        parentPort.postMessage({
          id,
          parsed: {
            entries: [],
            lines: resourceLimits.maxOldGenerationSizeMb,
            dropped: null,
            firstLine: { kind: "none" },
          },
        });
      });
    `);
    const parsed = await parser.parse(bytesOf("{}\n"), CLAUDE_TRANSCRIPT_FORMAT);
    expect(parsed.kind === "ok" && parsed.value.lines).toBe(64);
  });

  test("a window that cannot be posted fails its parse instead of throwing", async () => {
    const { parser } = parserOver(
      parseWorkerScript(path.join(REPO, "src", "transcript-parse-worker.ts")),
    );
    // A buffer detached by a transfer elsewhere cannot be copied to a worker.
    const bytes = bytesOf(text);
    structuredClone(bytes, { transfer: [bytes] });
    expect(await parser.parse(bytes, CLAUDE_TRANSCRIPT_FORMAT)).toEqual({
      kind: "failed",
      failedAt: "parse",
      reason: expect.stringMatching(/^transcript parse not posted: /),
    });
  });

  test("a close fails the parses in flight and refuses every later one", async () => {
    // A worker that never answers, so a parse is in flight at the close.
    const { parser, logged } = parserOver(
      `require("node:worker_threads").parentPort.on("message", () => {});`,
    );
    const inFlight = parser.parse(bytesOf("{}\n"), CLAUDE_TRANSCRIPT_FORMAT);
    await parser.close();
    const closed = {
      kind: "failed",
      failedAt: "parse",
      reason: "transcript parse: the daemon has closed",
    };
    expect(await inFlight).toEqual(closed);
    expect(await parser.parse(bytesOf("{}\n"), CLAUDE_TRANSCRIPT_FORMAT)).toEqual(closed);
    // One worker started, and its end was the close's alone.
    expect(logged).toEqual([
      "info transcript parse worker started heapMb=64",
      "info transcript parse: the daemon has closed; parses failed=1",
    ]);
  });
});
