import { execFile } from "node:child_process";
import { promisify } from "node:util";

// [LAW:nothing-unseen] CPU charged to each named process, from ps:
// accumulated time over every thread, in milliseconds.
export async function processCpuMs(
  pids: Readonly<Record<string, number>>,
): Promise<Record<string, number>> {
  const { stdout } = await promisify(execFile)("ps", [
    "-o",
    "pid=,time=",
    "-p",
    Object.values(pids).join(","),
  ]);
  const byPid = new Map<number, number>();
  for (const line of stdout.trim().split("\n")) {
    const m = /^\s*(\d+)\s+(?:(\d+):)?(\d+):(\d+\.\d+)$/.exec(line);
    if (!m) throw new Error(`unreadable ps line: ${line}`);
    byPid.set(
      Number(m[1]),
      ((Number(m[2] ?? 0) * 60 + Number(m[3])) * 60 + Number(m[4])) * 1000,
    );
  }
  return Object.fromEntries(
    Object.entries(pids).map(([role, pid]) => {
      const ms = byPid.get(pid);
      if (ms === undefined) throw new Error(`process ${role} (${pid}) is gone`);
      return [role, ms];
    }),
  );
}

// [LAW:one-source-of-truth] The comparison's pace, for the renderer replay
// and the host alike: one statusline per session per second, the sessions
// spread evenly over each second. `measuring` takes its readings after the
// warmup, before the measured window's first statusline is due, and they are
// returned once every statusline has resolved. A failed reading ends the run
// there.
export async function paced<T>(
  ids: readonly string[],
  warmupS: number,
  measureS: number,
  measuring: () => Promise<T>,
  statusline: (session: string, second: number, dueAt: number) => Promise<void>,
): Promise<T> {
  const runStart = performance.now() + 100;
  const pending: Array<Promise<void>> = [];
  let readings: { taken: T } | undefined;
  for (let second = 0; second < warmupS + measureS; second++)
    for (let i = 0; i < ids.length; i++) {
      const dueAt = runStart + (second + i / ids.length) * 1000;
      if (second === warmupS && i === 0)
        readings = { taken: await measuring() };
      await new Promise((wake) =>
        setTimeout(wake, Math.max(0, dueAt - performance.now())),
      );
      pending.push(statusline(ids[i]!, second, dueAt));
    }
  await Promise.all(pending);
  if (!readings) throw new Error("the run measured nothing: --seconds is 0");
  return readings.taken;
}

export function quantiles(xs: readonly number[]) {
  const sorted = [...xs].sort((a, b) => a - b);
  const at = (q: number) =>
    sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  return { p50: at(0.5), p95: at(0.95), max: at(1) };
}
