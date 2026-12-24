import { statSync } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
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

// [LAW:effects-at-boundaries] Facts from one libgit2 read. A configured
// upstream may remain after its tracking ref has been removed.
export interface Checkout {
  readonly branch: string;
  readonly oid?: string;
  readonly committedAt?: number;
  readonly upstream?: string;
  readonly mergeRef?: string;
  readonly ahead?: number;
  readonly behind?: number;
  readonly staged: number;
  readonly unstaged: number;
  readonly untracked: number;
  readonly conflicts: number;
  readonly remoteConfig: string;
}

interface DarwinReader {
  info(pid: number): ProcessInfo;
  footprint(pid: number): number;
  checkout(root: string): Promise<Checkout>;
  services(pid: number): Promise<Record<string, number>>;
  terminal(device: number, capacity: number): readonly TerminalProcess[];
  tty(pid: number): string | null;
}

export interface Kernel {
  info(pid: number): ProcessInfo | Promise<ProcessInfo>;
  readonly footprint?: DarwinReader["footprint"];
  readonly services?: DarwinReader["services"];
  readonly checkout?: DarwinReader["checkout"];
  readonly terminals?: (
    ttys: ReadonlySet<string>,
  ) => Promise<Map<string, Map<number, TerminalProcess>>>;
  readonly terminal?: (
    tty: string,
    capacity: number,
  ) => readonly TerminalProcess[];
  // The controlling terminal `pid` writes to, as a /dev path, or null for a
  // process with none. Throws for a pid with no process.
  readonly tty?: DarwinReader["tty"];
}

// Linux /proc/<pid>/stat names can contain spaces and closing parentheses.
// After the final ')' the first word is field 3. Start ticks are field 22.
const linuxFields = (record: string) =>
  record.slice(record.lastIndexOf(")") + 2).split(" ");

export function linuxInfo(
  stat: string,
  boot: number,
  frequency: number,
): ProcessInfo {
  const fields = linuxFields(stat);
  const parent = Number(fields[1]);
  const start = boot + Math.floor(Number(fields[19]) / frequency);
  if (!Number.isSafeInteger(parent) || !Number.isSafeInteger(start))
    throw new Error("Incomplete Linux process record");
  return { parent, start };
}

// tty_nr is the controlling device's signed 32-bit representation. Match
// its bits against st_rdev so aliases of a terminal have the same identity.
export function linuxTerminalProcess(pid: number, record: string) {
  const fields = linuxFields(record);
  const parent = Number(fields[1]),
    group = Number(fields[2]);
  const tty = Number(fields[4]),
    foreground = Number(fields[5]);
  if (![parent, group, tty, foreground].every(Number.isSafeInteger))
    throw new Error("Incomplete Linux terminal record");
  return { device: tty >>> 0, member: { pid, parent, group, foreground } };
}

// A process can exit or a pane close while a batch is being collected.
function vanished(error: unknown): undefined {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "ENOENT" || code === "ESRCH") return;
  throw error;
}

// [LAW:effects-at-boundaries] A scan opens a bounded number of files at a
// time, however many processes are running. A pid may exit between readdir
// and readFile. Any other error leaves this scan unable to confirm a claim.
async function linuxTerminals(ttys: ReadonlySet<string>) {
  const devices = new Map<number, Map<number, TerminalProcess>>();
  const terminals = new Map<string, Map<number, TerminalProcess>>();
  for (const tty of ttys) {
    const file = await stat(tty).catch(vanished);
    if (!file) continue;
    if (!file.isCharacterDevice()) throw new Error("Not a terminal device");
    const members =
      devices.get(file.rdev) ?? new Map<number, TerminalProcess>();
    devices.set(file.rdev, members);
    terminals.set(tty, members);
  }
  const pids = (await readdir("/proc")).filter((entry) => /^\d+$/.test(entry));
  async function collect(pid: string) {
    const record = await readFile(`/proc/${pid}/stat`, "utf8").catch(
      (error: NodeJS.ErrnoException) => {
        // hidepid=1 lists other users' pids but denies their records. A
        // missing ancestor still breaks the required chain to the pane root.
        if (error.code === "EACCES" || error.code === "EPERM") return;
        return vanished(error);
      },
    );
    if (record === undefined) return;
    const { device, member } = linuxTerminalProcess(Number(pid), record);
    devices.get(device)?.set(member.pid, member);
  }
  const batch = 16;
  for (let i = 0; i < pids.length; i += batch)
    await Promise.all(pids.slice(i, i + batch).map(collect));
  return terminals;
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
      terminals: linuxTerminals,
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
    footprint: (pid) => load().footprint(pid),
    services: (pid) => load().services(pid),
    tty: (pid) => load().tty(pid),
    checkout: (root) => load().checkout(root),
    terminal(tty, capacity) {
      const device = statSync(tty);
      if (!device.isCharacterDevice()) throw new Error("Not a terminal device");
      return load().terminal(device.rdev, capacity);
    },
  };
}
