// A feeder's own log, in its place: a start's refusal from a hook, whose
// stderr goes wherever its agent puts it, and a detached feeder's whole life,
// whose stderr goes nowhere.

import fs from "node:fs";

import type { FeederPlace } from "./place.js";

// [LAW:no-silent-failure] A line that cannot be written is said on the
// writer's own stderr, the one place left to say it: a hook's reaches
// wherever its agent keeps hook output, and a detached feeder's goes
// nowhere, so a feeder whose place cannot be written relays unseen.
export function appendFeederLog(
  place: FeederPlace,
  now: number,
  line: string,
): void {
  try {
    fs.mkdirSync(place.dir, { recursive: true, mode: 0o700 });
    fs.appendFileSync(place.log, `${new Date(now).toISOString()} ${line}\n`, {
      mode: 0o600,
    });
  } catch (error) {
    process.stderr.write(
      `cc-candybar feeder: cannot write ${place.log}: ${(error as Error).message}\n${line}\n`,
    );
  }
}
