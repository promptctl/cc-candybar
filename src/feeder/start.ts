// Starting the feeder candybar ships for an agent, for one process of that
// agent: `cc-candybar feed <agent> --for <pid>`, which the agent's own
// session-start hook runs, and every `cc-candybar launch` of the agent. The
// newest start always wins: the feeder it starts takes the lease, and one it
// replaces ends at its next pass (src/feeder/hold.ts), so a start is never
// lost to a feeder on its way out and an upgrade is taken up by the next
// session that starts.

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { LAUNCH_ID_VARIABLE } from "../agents/launch-hint.js";
import { agentOf } from "../agents/registry.js";
import type { AgentDefinition } from "../agents/types.js";
import { CONFIG_ENV, detectConfigEnv } from "../config-hint.js";
import { FRESH_AGENT_UNSET } from "../daemon/fresh-agent.js";
import { readHostBundle, whyUnusable } from "../daemon/host-bundle.js";
import type { World } from "../host.js";
import { INHERIT_FROM_OWNER } from "../proc/launcher.js";
import { feederPlace } from "./place.js";

// [LAW:one-source-of-truth] A feeder relays every session of its agent, so
// it carries no variable that names one: none a fresh agent started from a
// session must not inherit, and not the launch id, which would send every
// session the feeder relays through a check against the one launch that
// happened to start it.
const FEEDER_UNSET: readonly string[] = [
  ...FRESH_AGENT_UNSET,
  LAUNCH_ID_VARIABLE,
];

// [LAW:types-are-the-program] What a start came to: the feeder started; the
// agent has none candybar ships (its client is its own child, or a feeder
// that names itself); or it could not start, and why.
export type FeederStart =
  | { readonly kind: "started" }
  | { readonly kind: "none" }
  | { readonly kind: "refused"; readonly reason: string };

export interface FeederStartWorld extends Pick<World, "host"> {
  readonly launcher: Pick<World["launcher"], "launchDetachedSync">;
  // The directory the start was asked from, which a relative config names a
  // file against.
  readonly cwd: string;
}

// Starts the agent's feeder detached, from the installed bundle, for the
// agent process `forPid`: the feeder runs while that process does, before its
// session has a log to find, or while any session of the agent is live.
export function startFeeder(
  world: FeederStartWorld,
  agent: AgentDefinition,
  forPid: number,
): FeederStart {
  const command = agent.client.kind === "feeder" ? agent.client.command : null;
  if (command === null) return { kind: "none" };
  // [LAW:one-source-of-truth] The installed bundle, as a cold daemon is
  // started from: the bundle a start happened to run from can be a store
  // path an upgrade removes.
  const bundle = readHostBundle(world.host);
  if (bundle.kind !== "ok")
    return { kind: "refused", reason: whyUnusable(bundle) };
  const place = feederPlace(world.host, command);
  try {
    // Written before the feeder starts, so the feeder that takes the lease
    // finds the process it was started for.
    fs.mkdirSync(place.requests, { recursive: true });
    fs.writeFileSync(path.join(place.requests, String(forPid)), "");
  } catch (error) {
    return {
      kind: "refused",
      reason: `cannot record the start for process ${forPid}: ${(error as Error).message}`,
    };
  }
  const started = world.launcher.launchDetachedSync({
    // The feeder outlives the directory it was started from, which a worktree
    // removal can take away.
    cwd: world.host.home,
    environment: INHERIT_FROM_OWNER,
    envOverlay: {
      ...Object.fromEntries(FEEDER_UNSET.map((name) => [name, null])),
      // Made absolute here, since the feeder runs from the home directory.
      [CONFIG_ENV]: detectConfigEnv(world.host, world.cwd) ?? null,
    },
    bin: process.execPath,
    args: [bundle.value, command],
    category: "feeder-start",
  });
  return started.ok
    ? { kind: "started" }
    : {
        kind: "refused",
        reason: `cannot start ${bundle.value} ${command}: ${started.stderr.trim()}`,
      };
}

export const FEED_USAGE = "usage: cc-candybar feed <agent> --for <pid>";

// [LAW:parse-dont-validate] `cc-candybar feed <agent> --for <pid>`, the
// agent's own hook's way to start its feeder: 0 once it has started, 1 when
// it cannot, 2 for words it cannot read.
export function runFeed(
  args: readonly string[],
  world: FeederStartWorld,
  say: (line: string) => void,
): number {
  let parsed: ReturnType<typeof parseFeedArgs>;
  try {
    parsed = parseFeedArgs(args);
  } catch (error) {
    say(`${(error as Error).message}\n${FEED_USAGE}`);
    return 2;
  }
  const agent = agentOf(parsed.agent);
  const started = startFeeder(world, agent, parsed.forPid);
  if (started.kind === "started") return 0;
  say(
    `cc-candybar feed: ${started.kind === "none" ? `${agent.displayName} has no feeder candybar starts` : started.reason}`,
  );
  return 1;
}

function parseFeedArgs(args: readonly string[]): {
  readonly agent: string;
  readonly forPid: number;
} {
  const { values, positionals } = parseArgs({
    args: [...args],
    options: { for: { type: "string" } },
    allowPositionals: true,
    strict: true,
  });
  const [agent, ...extra] = positionals;
  if (agent === undefined || extra.length > 0)
    throw new Error("name one agent");
  const forPid = Number(values.for);
  if (!Number.isSafeInteger(forPid) || forPid <= 0)
    throw new Error(`--for takes the agent's process id, not ${values.for}`);
  return { agent, forPid };
}
