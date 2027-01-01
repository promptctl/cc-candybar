import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { attributedMemory, hashFile } from "./memory-evidence.mjs";
import { normalize, reduceCapture } from "./run.mjs";

// [LAW:effects-at-boundaries] Replay preserves the original capture and adds
// only independently attributed memory. Other capture failures remain visible.
export async function replayMemory(capture, evidencePath, output) {
  const rawPath = join(capture, "events.jsonl");
  const rawBytes = readFileSync(rawPath);
  const raw = rawBytes.toString("utf8").trim().split("\n").map((line) => JSON.parse(line));
  const manifest = JSON.parse(readFileSync(join(capture, "manifest.json"), "utf8"));
  const previous = JSON.parse(readFileSync(join(capture, "report.json"), "utf8"));
  if (!Array.isArray(previous.missing)) throw Error("capture report lacks missing evidence");
  const normalized = normalize(raw);
  const evidence = JSON.parse(readFileSync(evidencePath, "utf8"));
  const active = normalized.events.find((event) => event.kind === "active");
  const captureSha256 = createHash("sha256").update(rawBytes).digest("hex");
  const { events, sources } = await attributedMemory(evidence, {
    revision: manifest.revision, captureHash: captureSha256, active,
  }, evidencePath);
  const observations = [...normalized.events, ...events].sort((a, b) => a.ms - b.ms);
  const missing = [...previous.missing, ...normalized.missing].filter((reason) =>
    !/attributed (process-family and GPU|GPU and shared WebKit) memory$/.test(reason));
  const config = { ...manifest, memoryEvidence: "memory-evidence.json", captureSha256 };
  const report = reduceCapture(observations, config, missing, true);
  mkdirSync(output);
  mkdirSync(join(output, "sources"));
  const savedSources = [];
  for (const [index, source] of sources.entries()) {
    const path = join("sources", `${index}-${basename(source.path)}`);
    const originalPath = join("sources", `${index}-original-${basename(source.original.path)}`);
    copyFileSync(source.path, join(output, path));
    copyFileSync(source.original.path, join(output, originalPath));
    if (await hashFile(join(output, path)) !== source.sha256 ||
        await hashFile(join(output, originalPath)) !== source.original.sha256)
      throw Error("memory source changed during replay");
    savedSources.push({ ...source, path, original: { ...source.original, path: originalPath } });
  }
  writeFileSync(join(output, "events.jsonl"), rawBytes);
  writeFileSync(join(output, "manifest.json"), JSON.stringify(config, null, 2));
  writeFileSync(join(output, "memory-evidence.json"), JSON.stringify({ ...evidence, sources: savedSources }, null, 2));
  writeFileSync(join(output, "normalized.jsonl"), observations.map((e) => JSON.stringify(e)).join("\n") + "\n");
  writeFileSync(join(output, "report.json"), JSON.stringify(report, null, 2));
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [capture, evidence, output] = process.argv.slice(2);
  if (!capture || !evidence || !output) throw Error("usage: node replay-memory.mjs CAPTURE EVIDENCE NEW_DIRECTORY");
  const report = await replayMemory(resolve(capture), resolve(evidence), resolve(output));
  console.log(JSON.stringify({ status: report.status, certified: report.certified,
    failures: report.failures, missing: report.missing }, null, 2));
  if (report.status !== "pass") process.exitCode = 1;
}
