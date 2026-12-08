import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
const exec = promisify(execFile);

export interface Usage {
  readonly pid: number;
  readonly name: string;
  readonly cpuMs: number;
  readonly rssKiB: number;
}

// ps reports accumulated minutes:seconds.centiseconds, including CPU time
// spent by every thread. Bound the list before retaining any process details.
export async function processes(owned: readonly number[]): Promise<Usage[]> {
  const { stdout } = await exec("ps", ["-Ao", "pid=,time=,rss=,comm="], {
    maxBuffer: 8 * 1024 * 1024,
  });
  const rows: Usage[] = [];
  for (const line of stdout.trimEnd().split("\n")) {
    const match = /^\s*(\d+)\s+(\d+):(\d+\.\d+)\s+(\d+)\s+(.+)$/.exec(line);
    if (!match) continue;
    const [, pid, minutes, seconds, rss, command] = match;
    const name = path.basename(command!);
    if (
      owned.includes(Number(pid)) ||
      name === "WindowServer" ||
      name.startsWith("com.apple.WebKit.")
    )
      rows.push({
        pid: Number(pid),
        name,
        cpuMs: (+minutes! * 60 + +seconds!) * 1000,
        rssKiB: Number(rss),
      });
  }
  if (
    !rows.some((p) => p.name === "WindowServer") ||
    owned.some((pid) => !rows.some((p) => p.pid === pid))
  )
    throw new Error(
      "ps did not return the requested processes and WindowServer",
    );
  return rows;
}

export async function gpuBusy(): Promise<number | null> {
  const { stdout } = await exec("ioreg", [
    "-r",
    "-c",
    "AGXAccelerator",
    "-d",
    "1",
  ]);
  const value = /"Device Utilization %"=(\d+(?:\.\d+)?)/.exec(stdout);
  return value ? Number(value[1]) : null;
}
