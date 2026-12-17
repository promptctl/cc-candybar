// Contract tests for the prompt-cache warmth provider. The provider answers
// one question — the epoch-seconds instant the prompt cache expires — by
// tail-reading the transcript for the last cache-bearing entry and projecting
// it forward by the 1h TTL. These assert the BEHAVIOR (which timestamp wins,
// when the outcome is absent), not the tail-read mechanics.

import { RefreshLedger } from "../../src/utils/refresh-ledger";
import {
  chmodSync,
  mkdtempSync,
  renameSync,
  utimesSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { CacheExpiryProvider, cacheExpiresAt } from "../../src/segments/cache";
import { ABSENT, PENDING, ok } from "../../src/utils/outcome";
import { mainChain } from "../helpers/transcript-records";
import { systemTimekeeper } from "../../scripts/lib/system-clock";

import { claudeTranscript } from "../helpers/transcript-windows";
const TTL_SEC = 60 * 60;

let responses = 0;
// One finished response's line, with the cache tokens it read and wrote.
function entry(opts: {
  ts: string;
  cacheRead?: number;
  cacheCreation?: number;
}): string {
  const tag = responses++;
  return mainChain.assistant({
    at: new Date(opts.ts),
    id: `msg-${tag}`,
    requestId: `req-${tag}`,
    model: "claude-opus-4-8",
    usage: {
      input_tokens: 10,
      output_tokens: 5,
      cache_read_input_tokens: opts.cacheRead ?? 0,
      cache_creation_input_tokens: opts.cacheCreation ?? 0,
    },
    stopReason: "end_turn",
    content: [],
  });
}

// [LAW:one-source-of-truth] The temp dir is tracked at the moment it is created,
// so afterAll removes the exact directories that exist — not a file path's
// guessed-at parent. Every transcript this suite writes is cleaned up.
const createdDirs: string[] = [];

function writeTranscript(lines: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "cc-cache-"));
  createdDirs.push(dir);
  const path = join(dir, "transcript.jsonl");
  writeFileSync(path, lines.join(""));
  return path;
}

describe("cacheExpiresAt", () => {
  afterAll(() => {
    for (const dir of createdDirs)
      rmSync(dir, { recursive: true, force: true });
  });

  it("projects the LAST cache-bearing entry forward by the TTL", async () => {
    const last = "2026-05-30T12:00:00.000Z";
    const path = writeTranscript([
      entry({ ts: "2026-05-30T11:00:00.000Z", cacheRead: 100 }),
      entry({ ts: "2026-05-30T11:30:00.000Z", cacheCreation: 200 }),
      entry({ ts: last, cacheRead: 50 }),
    ]);
    const expected = Math.floor(Date.parse(last) / 1000) + TTL_SEC;
    expect(await cacheExpiresAt(claudeTranscript(path))).toEqual(ok(expected));
  });

  it("ignores entries with zero cache tokens", async () => {
    const cacheHit = "2026-05-30T11:00:00.000Z";
    const path = writeTranscript([
      entry({ ts: cacheHit, cacheRead: 100 }),
      // Later in the file but NO cache activity — must not win.
      entry({ ts: "2026-05-30T12:00:00.000Z", cacheRead: 0, cacheCreation: 0 }),
    ]);
    const expected = Math.floor(Date.parse(cacheHit) / 1000) + TTL_SEC;
    expect(await cacheExpiresAt(claudeTranscript(path))).toEqual(ok(expected));
  });

  it("returns absent when no entry ever touched the cache", async () => {
    const path = writeTranscript([
      entry({ ts: "2026-05-30T11:00:00.000Z" }),
      entry({ ts: "2026-05-30T12:00:00.000Z" }),
    ]);
    expect(await cacheExpiresAt(claudeTranscript(path))).toEqual(ABSENT);
  });

  it("returns absent for a missing transcript", async () => {
    expect(await cacheExpiresAt(claudeTranscript("/no/such/transcript.jsonl"))).toEqual(ABSENT);
  });

  it("returns failed for an unreadable transcript", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cc-cache-"));
    createdDirs.push(dir);
    const path = join(dir, "transcript.jsonl");
    writeFileSync(path, entry({ ts: "2026-05-30T11:00:00.000Z" }));
    chmodSync(path, 0o000);
    // A transcript that EXISTS but can't be read is a real failure, not the
    // everyday "no transcript yet" — it must not silently hide the segment.
    expect(await cacheExpiresAt(claudeTranscript(path))).toMatchObject({ kind: "failed" });
    chmodSync(path, 0o644);
  });

  it("finds a cache hit beyond the first 64KB tail chunk", async () => {
    const cacheHit = "2026-05-30T10:00:00.000Z";
    const filler = Array.from({ length: 2000 }, (_, i) =>
      entry({ ts: `2026-05-30T11:${String(i % 60).padStart(2, "0")}:00.000Z` }),
    );
    // One cache-bearing entry, then >64KB of zero-cache filler after it.
    const path = writeTranscript([
      entry({ ts: cacheHit, cacheRead: 1 }),
      ...filler,
    ]);
    const expected = Math.floor(Date.parse(cacheHit) / 1000) + TTL_SEC;
    expect(await cacheExpiresAt(claudeTranscript(path))).toEqual(ok(expected));
  });

  it("ignores a cache-token string that appears in message CONTENT, not usage", async () => {
    // The regex is only a candidate filter — authority is `message.usage`. A
    // later line whose CONTENT quotes the token string (zero actual usage) must
    // NOT win over an earlier real cache hit.
    const realHit = "2026-05-30T10:00:00.000Z";
    const decoy = mainChain.assistant({
      at: new Date("2026-05-30T12:00:00.000Z"), // later, but content-only
      id: "msg-decoy",
      requestId: "req-decoy",
      model: "claude-opus-4-8",
      usage: {
        input_tokens: 1,
        output_tokens: 1,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
      stopReason: "end_turn",
      content: [
        { type: "text", text: 'pasted "cache_read_input_tokens":999 from a log' },
      ],
    });
    const path = writeTranscript([
      entry({ ts: realHit, cacheRead: 100 }),
      decoy,
    ]);
    const expected = Math.floor(Date.parse(realHit) / 1000) + TTL_SEC;
    expect(await cacheExpiresAt(claudeTranscript(path))).toEqual(ok(expected));
  });
});

// brandon-unfiled-3248.8ro6: a draw takes the expiry its session's last
// request left, and a request reads the transcript again when its file
// version changes.
describe("CacheExpiryProvider", () => {
  const at = (iso: string): number =>
    Math.floor(Date.parse(iso) / 1000) + TTL_SEC;
  const A = "2026-01-01T00:00:00.000Z";
  const B = "2026-01-01T00:00:09.000Z"; // same length as A

  test("a draw before any request reads it as not answered yet", () => {
    expect(new CacheExpiryProvider(systemTimekeeper, new RefreshLedger()).expiryOf("s")).toEqual(
      PENDING,
    );
  });

  test("a transcript is read again when its permissions let it be read", async () => {
    const path = writeTranscript([entry({ ts: A, cacheRead: 1 })]);
    const provider = new CacheExpiryProvider(systemTimekeeper, new RefreshLedger());
    chmodSync(path, 0o000);
    try {
      expect((await provider.refresh("s", claudeTranscript(path), "change")).kind).toBe("failed");
    } finally {
      chmodSync(path, 0o600);
    }
    expect(await provider.refresh("s", claudeTranscript(path), "change")).toEqual(ok(at(A)));
  });

  // [LAW:nothing-unseen] Each read of the tail is a refresh: counted under the
  // trigger that asked. It is a step of its transcript entry's refresh, whose
  // line says it, so a read that answers writes none; a hit is no refresh.
  test("each read of the tail is one refresh, counted but not said; an answer believed under its stamp is none", async () => {
    const lines: string[] = [];
    const path = writeTranscript([entry({ ts: A, cacheRead: 1 })]);
    const ledger = new RefreshLedger((level, msg) => lines.push(`${level} ${msg}`));
    const provider = new CacheExpiryProvider(systemTimekeeper, ledger);
    await provider.refresh("s", claudeTranscript(path), "change");
    await provider.refresh("s", claudeTranscript(path), "change");
    expect(ledger.snapshot()).toMatchObject([
      { name: "cache", refreshes: { change: 1 } },
    ]);
    expect(lines).toEqual([]);
    expect(provider.getStats()).toEqual({
      entries: 1,
      refreshes: { first: 0, period: 0, change: 1 },
      failures: 0,
      abandoned: 0,
      lastMs: expect.any(Number),
    });
  });

  test("a same-size replacement with the same mtime is read again", async () => {
    const MTIME = 1_700_000_000;
    const path = writeTranscript([entry({ ts: A, cacheRead: 1 })]);
    utimesSync(path, MTIME, MTIME);
    const provider = new CacheExpiryProvider(systemTimekeeper, new RefreshLedger());
    expect(await provider.refresh("s", claudeTranscript(path), "change")).toEqual(ok(at(A)));
    expect(provider.expiryOf("s")).toEqual(ok(at(A)));

    const replacement = join(dirname(path), "replacement.jsonl");
    writeFileSync(replacement, entry({ ts: B, cacheRead: 1 }));
    utimesSync(replacement, MTIME, MTIME);
    renameSync(replacement, path);
    expect(await provider.refresh("s", claudeTranscript(path), "change")).toEqual(ok(at(B)));
    expect(provider.expiryOf("s")).toEqual(ok(at(B)));
  });
});
