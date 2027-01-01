import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const roles = ["process-family", "shared-webkit", "gpu"];
const maximumGapMs = 10000;
const text = (value) => typeof value === "string" && value.trim().length > 0;

export async function hashFile(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

// [LAW:parse-dont-validate] Only complete, capture-bound attribution enters
// the reducer. The source files remain available for a human to audit.
export async function attributedMemory(evidence, context, evidencePath) {
  const { revision, captureHash, active } = context;
  if (!evidence || evidence.revision !== revision || evidence.captureSha256 !== captureHash ||
      evidence.clock !== "host-monotonic-ms" || evidence.scope !== "disjoint-physical-footprint" ||
      !text(evidence.method) || !text(evidence.clockAlignment) || "samples" in evidence ||
      !Number.isFinite(active?.ms) || !Number.isFinite(active?.end) || !(active.ms < active.end))
    throw Error("memory evidence does not identify this capture, clock and accounting method");
  if (!Array.isArray(evidence.sources) || !evidence.sources.length)
    throw Error("memory evidence needs source files");
  const covered = new Set();
  const samples = new Map();
  const sources = [];
  for (const source of evidence.sources) {
    if (!text(source.path) || source.format !== "footprint-csv-v1" || !/^[a-f0-9]{64}$/.test(source.sha256) ||
        !text(source.original?.path) || !/^[a-f0-9]{64}$/.test(source.original?.sha256) ||
        !Array.isArray(source.roles) || !source.roles.length ||
        source.roles.some((role) => !roles.includes(role)))
      throw Error("invalid memory source declaration");
    const path = resolve(dirname(evidencePath), source.path);
    const contents = await readFile(path);
    if (createHash("sha256").update(contents).digest("hex") !== source.sha256)
      throw Error("memory source hash mismatch");
    const original = resolve(dirname(evidencePath), source.original.path);
    if (await hashFile(original) !== source.original.sha256) throw Error("original profiler trace hash mismatch");
    const [header, ...lines] = contents.toString("utf8").trim().split(/\r?\n/);
    if (header !== "ms,role,mib" || !lines.length) throw Error("invalid footprint CSV header");
    const seen = new Set();
    for (const line of lines) {
      const [time, role, amount, extra] = line.split(",");
      if (extra !== undefined || !/^\d+(?:\.\d+)?$/.test(time ?? "") ||
          !/^\d+(?:\.\d+)?$/.test(amount ?? "") || !source.roles.includes(role))
        throw Error("invalid footprint CSV row");
      const ms = Number(time), mib = Number(amount);
      if (!Number.isFinite(ms) || !Number.isFinite(mib)) throw Error("invalid footprint value");
      const sample = samples.get(ms) ?? new Map();
      if (sample.has(role)) throw Error("duplicate footprint role at timestamp");
      sample.set(role, mib);
      samples.set(ms, sample);
      seen.add(role);
      covered.add(role);
    }
    if (source.roles.some((role) => !seen.has(role))) throw Error("declared memory role has no source rows");
    sources.push({ ...source, path, original: { ...source.original, path: original } });
  }
  if (roles.some((role) => !covered.has(role))) throw Error("memory attribution is incomplete");
  if (!samples.size) throw Error("memory evidence needs samples");
  let previous = active.ms;
  const events = [];
  for (const [ms, sample] of [...samples].sort(([a], [b]) => a - b)) {
    const mib = [...sample.values()].reduce((sum, value) => sum + value, 0);
    if (roles.some((role) => !sample.has(role)) || ms < active.ms || ms > active.end ||
        ms - previous > maximumGapMs || !Number.isFinite(mib) || mib <= 0)
      throw Error("invalid or incomplete memory sample coverage");
    events.push({ kind: "memory", ms, mib, gpuAttributed: true });
    previous = ms;
  }
  if (active.end - previous > maximumGapMs) throw Error("memory samples end too early");
  return { events, sources };
}
