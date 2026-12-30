// Attribute this process's resident memory as TEXT, for the artifact the RSS
// backstop leaves behind (brandon-daemon-limits-inw).
//
// Why text, and why a subprocess at all: the numbers Node can see are already
// published by stats.ts, and they are precisely the ones that cannot explain the
// case that trips the backstop. Measured on the maintainer's live daemon — 230 MB
// RSS against a 122 MB V8 heap and 6 MB external — the missing ~100 MB was V8's
// own mappings, the malloc side (of which macOS already called 24 MB
// reclaimable), 20 MB of kernel page tables, and 43 MB of clean file-backed
// code. No Node API reports that split, and jemalloc's stats were measured and
// rejected for it: quadrupling the JS heap moved the allocator's resident total
// by 3 MB, because V8's heap never goes through malloc at all. The platform's own
// accounting tools DO report it, so the capture is their output, verbatim
// (design-docs/peer-exploration/3-mechanisms/jemalloc-rss-accounting.md).

import fs from "node:fs";
import type { Kernel } from "../proc/kernel.js";
import type { DaemonLogger } from "../utils/logger.js";
import type { RendererEngine } from "../config/lanes.js";

import {
  span,
  OWNER_CONTEXT,
  failureText,
  type LaunchResult,
  type Launcher,
} from "../proc/launcher.js";
import type {
  MemoryCharge,
  OwnUsage,
  ProcessCharge,
} from "./foundations/memory-limit";

// [LAW:parse-dont-validate] A probe either produced text or could not, and the
// reason travels with the failure — it is what the post-mortem reads when no
// probe answered, so it can never be dropped on the floor.
export type ProbeOutcome =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "unavailable"; readonly reason: string };

const unavailable = (reason: string): ProbeOutcome => ({
  kind: "unavailable",
  reason,
});
// Output that is empty is not an answer: writing it would produce the empty
// artifact this module refuses to leave behind.
const answer = (text: string, empty: string): ProbeOutcome =>
  text.trim().length > 0 ? { kind: "text", text } : unavailable(empty);

export interface MemoryProbe {
  // How the report names what answered (or what did not) — a command line or a
  // path, so a reader can re-run it by hand.
  readonly name: string;
  readonly read: () => Promise<ProbeOutcome>;
}

// The capture runs on a path where the daemon is already dying, so it gets a
// bounded wait rather than the operator's patience.
const PROBE_TIMEOUT_MS = span(5000);

// [LAW:no-silent-failure] Total by construction: the first probe that answers,
// else a report naming every probe that did not and why. It never throws — its
// caller is mid-shutdown and has nowhere to put an exception — and it never
// returns an empty string, because an empty post-mortem file is
// indistinguishable from a probe that silently did nothing, which is the exact
// blind spot this artifact exists to remove.
export async function memoryReport(
  probes: readonly MemoryProbe[],
): Promise<string> {
  const refusals: string[] = [];
  for (const probe of probes) {
    const outcome = await probe.read();
    if (outcome.kind === "text") {
      return `# memory report from: ${probe.name}\n${outcome.text}`;
    }
    refusals.push(`# ${probe.name}: unavailable — ${outcome.reason}`);
  }
  return [
    "# memory report: no probe answered",
    ...(refusals.length > 0
      ? refusals
      : ["# no probe is known for this platform"]),
  ].join("\n");
}

// [LAW:dataflow-not-control-flow] The platform difference is a LIST in
// preference order, not a branch inside the reader: `memoryReport` folds whatever
// it is handed, so a better probe — or a platform this does not know yet — is a
// row here and nothing else anywhere.
// macOS's own tools by their paths: the detached daemon's PATH is whichever
// shell spawned it, and a stranger first on it would answer in their place.
const FOOTPRINT = "/usr/bin/footprint";
const VMMAP = "/usr/bin/vmmap";

export function platformProbes(
  launcher: Launcher,
  platform: NodeJS.Platform,
  pid: number,
): readonly MemoryProbe[] {
  if (platform === "darwin") {
    return [
      // The whole-process category table: V8's mappings, the MALLOC_* regions
      // with their reclaimable share, and page tables, each with a size.
      commandProbe(launcher, FOOTPRINT, ["-p", String(pid)]),
      // Same mappings, coarser, but present on hosts where `footprint` is not.
      commandProbe(launcher, VMMAP, ["--summary", String(pid)]),
    ];
  }
  if (platform === "linux") {
    return [
      // One line per accounting class for the whole address space — Linux's
      // answer to `footprint`, and free (no subprocess). A process may read
      // its own child's.
      fileProbe(`/proc/${pid}/smaps_rollup`),
      // Always present, coarser: VmRSS and friends, so Linux never falls all
      // the way through to "no probe answered".
      fileProbe(`/proc/${pid}/status`),
    ];
  }
  return [];
}

export async function captureMemoryReport(
  launcher: Launcher,
  platform: NodeJS.Platform,
  pid: number,
  charge: SampledCharge,
  members: WebKitMembers,
): Promise<string> {
  const read = (pid: number) =>
    memoryReport(platformProbes(launcher, platform, pid));
  if (charge.kind !== "webkit") return read(pid);

  // [LAW:no-ambient-temporal-coupling] Name the original sample even if a WebKit
  // service has exited by the time the detailed probes run. Check its launchd
  // instance again before attributing output to a potentially recycled PID.
  const [helper, ...services] = charge.members;
  const domain = readDomain(members, pid);
  const verified = (service: ServiceFootprint, reading: Domain) =>
    "services" in reading &&
    reading.services.get(service.instance) === service.pid;
  const captures = services.map(async (service) => {
    if (!verified(service, await domain)) return null;
    return read(service.pid);
  });
  const [ownerReport, reports] = await Promise.all([
    read(helper.pid),
    Promise.all(captures),
  ]);
  const last = reports.some((report) => report !== null)
    ? await readDomain(members, pid)
    : await domain;
  const heading = (member: FootprintMember, name: string) =>
    `# ${name} [${member.pid}]: ${member.bytes} bytes at the limit check`;
  return [
    "# WebKit group memory report",
    [heading(helper, "helper"), ownerReport].join("\n"),
    ...services.map((service, index) =>
      [
        heading(service, webkitServiceName(service.instance)),
        (verified(service, last) && reports[index]) ||
          ("unread" in last
            ? `# detailed footprint unavailable: ${last.unread}`
            : "# detailed footprint unavailable: sampled service instance no longer verified"),
      ].join("\n"),
    ),
  ].join("\n\n");
}

export function webkitServiceName(instance: string): string {
  return instance.slice("com.apple.WebKit.".length, instance.lastIndexOf("."));
}

// A process as a reading finds it: its pid, and what it last said of its own
// memory, whose RSS is the charge itself where the platform charges RSS, and
// the stand-in where its probe fails.
export interface ReadProcess {
  readonly engine?: RendererEngine;
  readonly pid: number;
  readonly usage: OwnUsage;
}

// Reads each process's charge.
// [LAW:no-ambient-temporal-coupling] On macOS, one sample of all physical
// charges between the WebKit membership checks. A charge read off an RSS (Linux's, or a
// stand-in) is as old as its process's own last read of itself (OwnUsage): a
// renderer's is its latest ping's.
export type ChargeProbe<Charge extends SampledCharge = SampledCharge> = (
  processes: readonly ReadProcess[],
) => Promise<(process: ReadProcess) => Charge>;

interface FootprintMember {
  readonly pid: number;
  readonly bytes: number;
}

interface ServiceFootprint extends FootprintMember {
  readonly instance: string;
}

interface WebKitCharge {
  readonly kind: "webkit";
  readonly members: readonly [
    helper: FootprintMember,
    ...services: ServiceFootprint[],
  ];
}

export type SampledCharge = ProcessCharge | WebKitCharge;

// [LAW:one-source-of-truth] Derive the stats and backstop total from the same
// members kept for diagnostics. The stats wire still carries a single total.
export function totalCharge(charge: SampledCharge): MemoryCharge {
  return charge.kind === "webkit"
    ? {
        kind: "charged",
        measure: "webkit_phys_footprint",
        bytes: charge.members.reduce(
          (total, member) => total + member.bytes,
          0,
        ),
      }
    : charge;
}

// [LAW:dataflow-not-control-flow] The platform is the discriminator, chosen
// once: the backstop asks the probe it was handed, never which platform runs.
export function chargeProbe(
  launcher: Launcher,
  platform: NodeJS.Platform,
  footprint?: Kernel["footprint"],
  members = webkitMembers(launcher),
): ChargeProbe {
  if (platform !== "darwin")
    return async () =>
      ({ usage }) =>
        usage.kind === "read"
          ? { kind: "charged", measure: "rss", bytes: usage.sizes.rss }
          : { kind: "unread", unread: usage.why };
  // [LAW:one-source-of-truth] The group fold, including both ownership
  // checks, is the same whichever adapter supplied the process facts.
  return webkitFootprint(
    footprint
      ? nativeCharge(footprint)
      : footprintCharge((args) =>
          launcher.launch({
            ...OWNER_CONTEXT,
            bin: FOOTPRINT,
            args,
            timeoutMs: PROBE_TIMEOUT_MS,
            category: "limits.charge",
          }),
        ),
    members,
  );
}

type WebKitMembers = (pid: number) => Promise<ReadonlyMap<string, number>>;

export function webkitMembers(
  launcher: Launcher,
  services?: Kernel["services"],
  log?: DaemonLogger,
): WebKitMembers {
  return async (pid) => {
    if (services) {
      try {
        return webkitServices(Object.entries(await services(pid)));
      } catch (error) {
        log?.(
          "warn",
          `WebKit ownership for ${pid} unavailable, using launchctl: ${String(error)}`,
        );
      }
    }
    const result = await launcher.launch({
      ...OWNER_CONTEXT,
      bin: "/bin/launchctl",
      args: ["print", `pid/${pid}`],
      timeoutMs: PROBE_TIMEOUT_MS,
      category: "limits.charge",
    });
    if (!result.ok)
      throw new Error(
        `cannot read WebKit process domain of pid ${pid}: ${result.reason}`,
      );
    return domainServices(result.stdout);
  };
}

function nativeCharge(
  read: (pid: number) => number,
): ChargeProbe<ProcessCharge> {
  return async (processes) => {
    const measured = new Map<number, ProcessCharge>();
    for (const { pid, usage } of processes) {
      try {
        measured.set(pid, {
          kind: "charged",
          measure: "phys_footprint",
          bytes: read(pid),
        });
      } catch (error) {
        measured.set(pid, standIn(usage, String(error)));
      }
    }
    return ({ pid }) => measured.get(pid)!;
  };
}

function standIn(usage: OwnUsage, unread: string): ProcessCharge {
  return usage.kind === "read"
    ? { kind: "stand-in", rss: usage.sizes.rss, unread }
    : { kind: "unread", unread: `${unread}, and ${usage.why}` };
}

// launchd is the parent of WebKit XPC processes. Its domain for this exact
// owner identifies the active instances. Environment data stays in this reader.
export function domainServices(domain: string): ReadonlyMap<string, number> {
  const table = /^\s*services = \{\n([\s\S]*?)^\s*\}/m.exec(domain)?.[1] ?? "";
  return webkitServices(
    Array.from(
      table.matchAll(/^\s*([1-9]\d*)\s+\S+\s+(\S+)\s*$/gm),
      (match) => [match[2]!, Number(match[1]!)] as const,
    ),
  );
}

function webkitServices(entries: ReadonlyArray<readonly [string, number]>) {
  const instances = new Map(
    entries.filter(([name]) =>
      /^com\.apple\.WebKit\.(?:WebContent(?:\.[a-zA-Z]+)?|GPU|Networking)\.[a-fA-F0-9-]+$/.test(
        name,
      ),
    ),
  );
  if (
    ![...instances.keys()].some((key) =>
      key.startsWith("com.apple.WebKit.WebContent."),
    )
  )
    throw new Error("the helper domain has no identifiable WebContent service");
  return instances;
}

type Domain = { services: ReadonlyMap<string, number> } | { unread: string };

async function readDomain(
  members: WebKitMembers,
  pid: number,
): Promise<Domain> {
  try {
    return { services: await members(pid) };
  } catch (error) {
    return { unread: String(error) };
  }
}

export function webkitFootprint(
  read: ChargeProbe<ProcessCharge>,
  members: WebKitMembers,
): ChargeProbe {
  return async (processes) => {
    const owners = processes.filter((item) => item.engine === "webkit");
    if (!owners.length) return read(processes);
    const domains = await Promise.all(
      owners.map((owner) => readDomain(members, owner.pid)),
    );
    const sampled = new Map(processes.map((item) => [item.pid, item]));
    for (const domain of domains)
      if ("services" in domain) {
        for (const pid of domain.services.values())
          if (!sampled.has(pid))
            sampled.set(pid, {
              pid,
              usage: { kind: "unread", why: "WebKit service" },
            });
      }
    const charge = await read([...sampled.values()]);
    const totals = new Map<number, SampledCharge>();
    await Promise.all(
      owners.map(async (owner, index) => {
        const first = domains[index]!;
        const unread = (why: string) => {
          totals.set(owner.pid, { kind: "unread", unread: why });
        };
        if ("unread" in first) return unread(first.unread);
        const last = await readDomain(members, owner.pid);
        if ("unread" in last) return unread(last.unread);
        if (
          last.services.size !== first.services.size ||
          [...first.services].some(
            ([instance, pid]) => last.services.get(instance) !== pid,
          )
        )
          return unread(
            "WebKit service membership changed during the footprint reading",
          );
        const readMember = (
          pid: number,
        ): FootprintMember | { unread: string } => {
          const part = charge(sampled.get(pid)!);
          return part.kind === "charged" && part.measure === "phys_footprint"
            ? { pid, bytes: part.bytes }
            : {
                unread: `WebKit pid ${pid}: ${"unread" in part ? part.unread : "no physical footprint"}`,
              };
        };
        const helper = readMember(owner.pid);
        if ("unread" in helper) return unread(helper.unread);
        const parts: [FootprintMember, ...ServiceFootprint[]] = [helper];
        const seen = new Set([owner.pid]);
        for (const [instance, pid] of first.services) {
          if (seen.has(pid)) continue;
          seen.add(pid);
          const part = readMember(pid);
          if ("unread" in part) return unread(part.unread);
          parts.push({ ...part, instance });
        }
        totals.set(owner.pid, {
          kind: "webkit",
          members: parts,
        });
      }),
    );
    return (process) => totals.get(process.pid) ?? charge(process);
  };
}

// `footprint --noCategories -f bytes` prints each process's auxiliary data as
// exact byte counts under a `name [pid]:` header, in one call for every
// process.
export function footprintCharge(
  run: (args: string[]) => Promise<LaunchResult>,
): ChargeProbe<ProcessCharge> {
  return async (processes) => {
    const result = await run([
      ...processes.flatMap(({ pid }) => ["-p", String(pid)]),
      "--noCategories",
      "-f",
      "bytes",
    ]);
    const printed: Footprints = result.ok
      ? physFootprintsOf(result.stdout)
      : { byPid: new Map<number, number>(), unnamed: [] };
    const unnamed = printed.unnamed.map(
      (header) => `; its section ${JSON.stringify(header)} names no pid`,
    );
    // [LAW:no-silent-failure] A process the call printed no footprint for
    // (one that ended between the read and the call), or every process when
    // the call failed, stands in on its own RSS, saying why.
    return ({ pid, usage }) => {
      const bytes = printed.byPid.get(pid);
      const unread = result.ok
        ? `footprint printed no phys_footprint for pid ${pid}${unnamed.join("")}`
        : `footprint ${failureText(result)}`;
      return bytes !== undefined
        ? { kind: "charged", measure: "phys_footprint", bytes }
        : standIn(usage, unread);
    };
  };
}

// What footprint printed: each process's footprint by the pid its section's
// header names, and the header of each section that printed a footprint under
// a header naming no pid.
export interface Footprints {
  readonly byPid: ReadonlyMap<number, number>;
  readonly unnamed: readonly string[];
}

// Each process's `phys_footprint:` (`phys_footprint_peak:` is another line),
// read in its own section: a header between two rules of `=`, then the
// section's lines. [LAW:no-silent-failure] A section whose header names no
// pid is credited to no process, and said.
export function physFootprintsOf(text: string): Footprints {
  const byPid = new Map<number, number>();
  const unnamed: string[] = [];
  let header: string | null = null;
  let pid: number | null = null;
  let opened = false;
  for (const line of text.split("\n")) {
    if (/^=+$/.test(line)) {
      // The rule above a header opens a section; the rule below it closes
      // the header.
      if (!opened) [header, pid] = [null, null];
      opened = !opened;
      continue;
    }
    if (opened) {
      const named = /^\S.*\[(\d+)\]:/.exec(line);
      [header, pid] = [line, named === null ? null : Number(named[1])];
      continue;
    }
    const footprint = /^\s*phys_footprint:\s+(\d+) B\s*$/.exec(line);
    if (footprint === null) continue;
    if (pid !== null) byPid.set(pid, Number(footprint[1]));
    else unnamed.push(header ?? "");
  }
  return { byPid, unnamed };
}

function commandProbe(
  launcher: Launcher,
  bin: string,
  args: readonly string[],
): MemoryProbe {
  return {
    name: `${bin} ${args.join(" ")}`,
    read: async () => {
      // [LAW:single-enforcer] Through `launch` like every other spawn in this
      // codebase: it is the one place that carries the timeout, the category
      // accounting, and a TOTAL result — a raw child_process call here would be
      // both an unaccounted child and a throw on the death path.
      const result = await launcher.launch({
        ...OWNER_CONTEXT,
        bin,
        args: [...args],
        timeoutMs: PROBE_TIMEOUT_MS,
        category: "limits.memory-report",
      });
      return result.ok
        ? answer(result.stdout, "exited 0 but printed nothing")
        : unavailable(failureText(result));
    },
  };
}

function fileProbe(path: string): MemoryProbe {
  return {
    name: path,
    read: async () => {
      try {
        return answer(fs.readFileSync(path, "utf8"), "empty file");
      } catch (e) {
        return unavailable((e as Error).message);
      }
    },
  };
}
