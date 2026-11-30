import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  liveness,
  readOwnStartTime,
  type ProcessProbe,
} from "../proc/process-fingerprint";

// [LAW:no-ambient-temporal-coupling] Publish a unique claim before listing
// other installers. Two contenders may both refuse, but they cannot both
// enter: the first one to scan is already visible to the second. A dead
// owner's name never gets reused, so two peers reclaiming it cannot remove
// a newer install's claim. The kernel's start time distinguishes reused PIDs.
const CLAIM =
  /^\.cc-candybar-install\.(\d+)\.([A-Za-z0-9_-]+)\.[0-9a-f-]{36}\.lock$/;

export async function withInstallClaim<T>(
  home: string,
  probe: ProcessProbe,
  install: () => Promise<T>,
): Promise<T> {
  const started = await readOwnStartTime(process.pid, probe.startTime);
  const token = Buffer.from(started).toString("base64url");
  const mine = `.cc-candybar-install.${process.pid}.${token}.${randomUUID()}.lock`;
  const file = path.join(home, mine);
  fs.writeFileSync(file, "", { flag: "wx", mode: 0o600 });
  try {
    for (const name of fs.readdirSync(home)) {
      if (name === mine) continue;
      const match = CLAIM.exec(name);
      if (!match) continue;
      const pid = Number(match[1]);
      const claim = path.join(home, name);
      // [LAW:single-enforcer] Whether a claim's installer still runs is the
      // one liveness verdict every owner record is judged by.
      const holder = await liveness(
        pid,
        Buffer.from(match[2]!, "base64url").toString("utf8"),
        probe,
      );
      if (holder.live)
        throw new Error(
          `Another install holds ${claim} (pid ${pid} ${holder.why}). Retry after it finishes.`,
        );
      fs.rmSync(claim, { force: true });
    }
    // [LAW:no-ambient-temporal-coupling] Awaited here, so the claim stands
    // until the install has finished.
    return await install();
  } finally {
    try {
      fs.rmSync(file, { force: true });
    } catch (error) {
      process.stderr.write(
        `install: could not release ${file}: ${String(error)}\n`,
      );
    }
  }
}
