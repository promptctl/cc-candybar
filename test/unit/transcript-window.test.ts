import {
  droppedThrough,
  parseLines,
} from "../../src/utils/transcript-window";
import { lineOf } from "../../src/utils/transcript-line";
import { mainChain } from "../helpers/transcript-records";

import { CLAUDE_TRANSCRIPT_FORMAT } from "../../src/utils/transcript-line";
const at = new Date("2026-12-07T10:00:00.000Z");
const records = mainChain;
const response = (id: string) =>
  records.assistant({
    at,
    id,
    requestId: `req-${id}`,
    model: "claude-opus-5-5",
    usage: { input_tokens: 3, output_tokens: 5 },
    stopReason: "end_turn",
    content: [{ type: "text", text: "done ✓" }],
  });
const prompt = records.user({ at, content: "go" });

const bytes = (text: string) => new TextEncoder().encode(text);

describe("parseLines — one window's lines as the folds read them", () => {
  test("every whole line read as lineOf reads it, and the count of lines", () => {
    const text = prompt + "\n" + response("m1") + '{"type":"summary"}\n';
    const parsed = parseLines(bytes(text), CLAUDE_TRANSCRIPT_FORMAT);
    expect(parsed.lines).toBe(4);
    const expected = text
      .split("\n")
      .slice(0, 4)
      .map((line) => lineOf(line, CLAUDE_TRANSCRIPT_FORMAT))
      .flatMap((read) => (read.kind === "entry" ? [read.entry] : []));
    expect(parsed.entries).toEqual(expected);
    expect(parsed.entries.map((e) => e.kind)).toEqual(["prompt", "response"]);
    expect(parsed.dropped).toBeNull();
  });

  test("the lines the folds drop: how many, the first by its index and why", () => {
    const text =
      prompt + "not json\n" + response("m1") + '{"no":"type"}\n' + "[1]\n";
    const parsed = parseLines(bytes(text), CLAUDE_TRANSCRIPT_FORMAT);
    expect(parsed.entries).toHaveLength(2);
    expect(parsed.dropped).toEqual({
      lines: 3,
      firstIndex: 1,
      reason: expect.stringMatching(/^is not JSON \(/),
    });
  });

  test("decodes as Buffer#toString does: multibyte text, a byte-order mark, a malformed byte", () => {
    const raw = Buffer.concat([
      Buffer.from("\uFEFF" + prompt + response("m2"), "utf8"),
      Buffer.from([0xff, 0x0a]),
    ]);
    const asHostDecoded = Buffer.from(raw)
      .toString("utf8")
      .split("\n")
      .slice(0, -1)
      .map((line) => lineOf(line, CLAUDE_TRANSCRIPT_FORMAT));
    const parsed = parseLines(new Uint8Array(raw), CLAUDE_TRANSCRIPT_FORMAT);
    expect(parsed.lines).toBe(asHostDecoded.length);
    expect(parsed.entries).toEqual(
      asHostDecoded.flatMap((r) => (r.kind === "entry" ? [r.entry] : [])),
    );
    expect(parsed.dropped).toEqual({
      lines: 1,
      firstIndex: 2,
      reason: (asHostDecoded[2] as { reason: string }).reason,
    });
  });

  test("the first line's head says whose file it is", () => {
    expect(parseLines(bytes(""), CLAUDE_TRANSCRIPT_FORMAT).firstLine).toEqual({ kind: "none" });
    expect(parseLines(bytes("\n"), CLAUDE_TRANSCRIPT_FORMAT).firstLine).toEqual({ kind: "blank" });
    expect(parseLines(bytes("nope\n"), CLAUDE_TRANSCRIPT_FORMAT).firstLine).toEqual({
      kind: "unparsed",
      reason: expect.stringMatching(/^is not JSON/),
    });
    expect(parseLines(bytes('{"sessionId":"s-1"}\n'), CLAUDE_TRANSCRIPT_FORMAT).firstLine).toEqual({
      kind: "object",
      sessionId: "s-1",
    });
    expect(parseLines(bytes('{"sessionId":7}\n'), CLAUDE_TRANSCRIPT_FORMAT).firstLine).toEqual({
      kind: "object",
      sessionId: null,
    });
  });

  test("survives the worker's structured clone unchanged", () => {
    const parsed = parseLines(bytes(prompt + response("m3") + "bad\n"), CLAUDE_TRANSCRIPT_FORMAT);
    const cloned = structuredClone(parsed);
    expect(cloned).toEqual(parsed);
    expect(Object.keys(cloned.entries[1]?.message ?? {})).toEqual(
      Object.keys(parsed.entries[1]?.message ?? {}),
    );
  });
});

describe("droppedThrough — a fold's drops, window after window", () => {
  test("the first drop's line is counted from the file's start", () => {
    expect(
      droppedThrough(null, 40, { lines: 2, firstIndex: 3, reason: "r" }),
    ).toEqual({ lines: 2, firstLine: 44, reason: "r" });
  });

  test("a later window adds to the count and keeps the first drop", () => {
    const prior = { lines: 1, firstLine: 7, reason: "first" };
    expect(
      droppedThrough(prior, 90, { lines: 4, firstIndex: 0, reason: "later" }),
    ).toEqual({ lines: 5, firstLine: 7, reason: "first" });
  });

  test("a window with no drops leaves the fold's as they were", () => {
    const prior = { lines: 1, firstLine: 7, reason: "first" };
    expect(droppedThrough(prior, 90, null)).toBe(prior);
    expect(droppedThrough(null, 90, null)).toBeNull();
  });
});
