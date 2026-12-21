// Where a feeder candybar ships keeps its state, by the subcommand that runs
// it: one lease naming the feeder that delivers, one file per agent process
// a start was asked for, and the feeder's log.

import path from "node:path";

import { feederDir } from "../daemon/paths.js";
import type { Host } from "../host.js";

export interface FeederPlace {
  readonly lease: string;
  readonly requests: string;
  readonly log: string;
}

export function feederPlace(host: Host, command: string): FeederPlace {
  const dir = feederDir(host, command);
  return {
    lease: path.join(dir, "lease"),
    requests: path.join(dir, "requests"),
    log: path.join(dir, "feeder.log"),
  };
}
