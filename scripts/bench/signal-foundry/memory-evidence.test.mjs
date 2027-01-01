import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { attributedMemory, hashFile } from "./memory-evidence.mjs";
import { replayMemory } from "./replay-memory.mjs";

test("memory replay requires complete, capture-bound, independently sourced attribution", async () => {
  const dir = mkdtempSync(join(tmpdir(), "foundry-memory-"));
  try {
    const source = join(dir, "footprint.csv"), original = join(dir, "profile.trace");
    const rows = ["ms,role,mib"];
    for (let i = 0; i < 7; i++) {
      const ms = 100 + i * 5000;
      for (const [role, mib] of [["process-family", 20], ["shared-webkit", 3], ["gpu", 4]])
        rows.push(`${ms},${role},${mib}`);
    }
    writeFileSync(source, rows.join("\n"));
    writeFileSync(original, "independent profiler export");
    const sha256 = await hashFile(source);
    const context = { revision: "revision", captureHash: "capture", active: { ms: 100, end: 30100 } };
    const evidence = {
      revision: "revision", captureSha256: "capture", clock: "host-monotonic-ms",
      scope: "disjoint-physical-footprint", method: "instrument attribution", clockAlignment: "paired clock samples",
      sources: [{ path: "footprint.csv", sha256, format: "footprint-csv-v1",
        roles: ["process-family", "shared-webkit", "gpu"],
        original: { path: "profile.trace", sha256: await hashFile(original) } }],
    };
    const path = join(dir, "evidence.json");
    const result = await attributedMemory(evidence, context, path);
    assert.equal(result.events.length, 7);
    assert.equal(result.events[0]?.mib, 27);
    writeFileSync(source, rows.join("\n").replaceAll(",gpu,4", ",gpu,12000"));
    const high = { ...evidence, sources: [{ ...evidence.sources[0], sha256: await hashFile(source) }] };
    assert.equal((await attributedMemory(high, context, path)).events[0]?.mib, 12023);
    writeFileSync(source, rows.filter((line) => line !== "15100,gpu,4").join("\n"));
    const missingRole = { ...evidence, sources: [{ ...evidence.sources[0], sha256: await hashFile(source) }] };
    await assert.rejects(attributedMemory(missingRole, context, path), /coverage/);
    writeFileSync(source, rows.join("\n"));
    await assert.rejects(attributedMemory({ ...evidence, captureSha256: "other" }, context, path));
    await assert.rejects(attributedMemory({ ...evidence, sources: [{ ...evidence.sources[0], roles: ["process-family"] }] }, context, path));
    await assert.rejects(attributedMemory({ ...evidence, sources: [{ ...evidence.sources[0], sha256: "0".repeat(64) }] }, context, path));
    await assert.rejects(attributedMemory({ ...evidence, samples: [{ ms: 100, gpuMiB: 0 }] }, context, path));
    // Two missing middle samples leave a gap beyond the allowed coverage.
    writeFileSync(source, rows.filter((line) => !line.startsWith("15100,") && !line.startsWith("20100,")).join("\n"));
    const incomplete = { ...evidence, sources: [{ ...evidence.sources[0], sha256: await hashFile(source) }] };
    await assert.rejects(attributedMemory(incomplete, context, path), /coverage/);
    writeFileSync(source, rows.join("\n"));

    const capture = join(dir, "capture"), output = join(dir, "replay");
    mkdirSync(capture);
    const raw = [{ kind: "active", ms: 100, end: 30100 }, { kind: "processMemory", ms: 200, gpuAttributed: false }];
    writeFileSync(join(capture, "events.jsonl"), raw.map((e) => JSON.stringify(e)).join("\n") + "\n");
    writeFileSync(join(capture, "manifest.json"), JSON.stringify({ revision: "revision", host: "native", mode: "reference120", environment: { smoke: true } }));
    writeFileSync(join(capture, "report.json"), JSON.stringify({ missing: ["attributed GPU and shared WebKit memory", "unrelated capture failure"] }));
    evidence.captureSha256 = await hashFile(join(capture, "events.jsonl"));
    writeFileSync(path, JSON.stringify(evidence));
    const report = await replayMemory(capture, path, output);
    assert.equal(report.certified, false);
    assert.ok(report.missing.includes("unrelated capture failure"));
    assert.ok(!report.missing.includes("attributed GPU and shared WebKit memory"));
    assert.equal(readFileSync(join(output, "events.jsonl"), "utf8"), readFileSync(join(capture, "events.jsonl"), "utf8"));
    const saved = JSON.parse(readFileSync(join(output, "memory-evidence.json"), "utf8"));
    assert.equal(await hashFile(join(output, saved.sources[0].path)), sha256);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
