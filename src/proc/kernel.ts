import { statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { macBinary, PROCESS_READER } from "../install/platforms.js";

interface ProcessInfo {
  readonly parent: number;
  readonly start: number;
}

export interface TerminalProcess {
  readonly pid: number;
  readonly parent: number;
  readonly group: number;
  readonly foreground: number;
}

interface DarwinReader {
  info(pid: number): ProcessInfo;
  footprint(): number;
  terminal(device: number, capacity: number): readonly TerminalProcess[];
}

export interface Kernel {
  info(pid: number): ProcessInfo | Promise<ProcessInfo>;
  readonly footprint?: () => number;
  readonly terminal?: (
    tty: string,
    capacity: number,
  ) => readonly TerminalProcess[];
}

// Linux /proc/<pid>/stat names can contain spaces and closing parentheses.
// After the final ')' the first word is field 3. Start ticks are field 22.
export function linuxInfo(
  stat: string,
  boot: number,
  frequency: number,
): ProcessInfo {
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  const parent = Number(fields[1]);
  const start = boot + Math.floor(Number(fields[19]) / frequency);
  if (!Number.isSafeInteger(parent) || !Number.isSafeInteger(start))
    throw new Error("Incomplete Linux process record");
  return { parent, start };
}

// The supported Linux targets are 64-bit little-endian. AT_CLKTCK (17)
// is the frequency used by procfs, independent of the scheduler's tick.
export function clockTicks(auxv: Buffer): number {
  for (let offset = 0; offset + 16 <= auxv.length; offset += 16)
    if (auxv.readBigUInt64LE(offset) === 17n)
      return Number(auxv.readBigUInt64LE(offset + 8));
  throw new Error("Missing AT_CLKTCK in /proc/self/auxv");
}

async function linuxClock() {
  const [stat, auxv] = await Promise.all([
    readFile("/proc/stat", "utf8"),
    readFile("/proc/self/auxv"),
  ]);
  const boot = Number(/^btime (\d+)$/m.exec(stat)?.[1]);
  return { boot, frequency: clockTicks(auxv) };
}

// [LAW:effects-at-boundaries] A source-only checkout may lack the compiled
// reader. Choose the old command probe there and on other Unix platforms.
export function kernelFor(bundle: string): Kernel | undefined {
  if (
    process.platform === "linux" &&
    (process.arch === "x64" || process.arch === "arm64")
  ) {
    let clock: ReturnType<typeof linuxClock> | undefined;
    return {
      async info(pid) {
        const { boot, frequency } = await (clock ??= linuxClock());
        return linuxInfo(
          await readFile(`/proc/${pid}/stat`, "utf8"),
          boot,
          frequency,
        );
      },
    };
  }
  if (process.platform !== "darwin") return;
  const file = macBinary(bundle, PROCESS_READER);
  if (!file) return;
  // [LAW:no-silent-failure] Loading is part of reading the first identity.
  // The daemon has installed its boot logger by then, so an unloadable
  // module reaches the same refusal log as an unreadable kernel record.
  let reader: DarwinReader | undefined;
  const load = () => {
    if (!reader) {
      const addon = { exports: {} };
      process.dlopen(addon, file);
      reader = addon.exports as DarwinReader;
    }
    return reader;
  };
  return {
    info: (pid) => load().info(pid),
    footprint: () => load().footprint(),
    terminal(tty, capacity) {
      const device = statSync(tty);
      if (!device.isCharacterDevice()) throw new Error("Not a terminal device");
      return load().terminal(device.rdev, capacity);
    },
  };
}
