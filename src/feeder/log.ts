// A feeder's own log, in its place: a start's outcome from a hook, whose
// stderr goes wherever its agent puts it, and a detached feeder's whole life,
// whose stderr goes nowhere.

import fs from "node:fs";

import { logLine, MAX_BYTES } from "../daemon/log.js";
import type { LogLevel } from "../utils/logger.js";
import type { FeederPlace } from "./place.js";

// [LAW:no-silent-failure] A line that cannot be written is said on the
// writer's own stderr, the one place left to say it: a hook's reaches
// wherever its agent keeps hook output, and a detached feeder's goes
// nowhere, so a feeder whose place cannot be written relays unseen.
//
// [LAW:carrying-cost] An agent's hook starts on every prompt, and every
// start is said here, so the log is bounded as the daemon's is: past its
// size it becomes the one generation before the live file. Two writers that
// rotate at once lose at most that older generation.
export function appendFeederLog(
  place: FeederPlace,
  at: number,
  level: LogLevel,
  message: string,
): void {
  const line = logLine(level, message, at);
  try {
    fs.mkdirSync(place.dir, { recursive: true, mode: 0o700 });
    if (sizeOf(place.log) > MAX_BYTES) rotate(place.log);
    fs.appendFileSync(place.log, line, { mode: 0o600 });
  } catch (error) {
    process.stderr.write(
      `cc-candybar feeder: cannot write ${place.log}: ${(error as Error).message}\n${line}`,
    );
  }
}

// A rename that finds no file lost the race to another writer, who rotated
// it: the line goes to the new live file either way.
const rotate = (file: string): void => {
  try {
    fs.renameSync(file, `${file}.1`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
};

const sizeOf = (file: string): number => {
  try {
    return fs.statSync(file).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
};
