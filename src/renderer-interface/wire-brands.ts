// The parser each tagged type is read by where it crosses the renderer wire.
// [LAW:single-enforcer] A tagged type's brand is the proof its own parser
// ran, and a peer of another build is held to this build's rules: a session
// id names a safe file, a slash line types nothing but its text, a run's
// digest is its identity's. So the wire reads each through the parser that
// mints it, and the generated parse (./wire-parse.generated.ts) names, in
// `WireBrands`, every brand the wire reaches: one missing here fails the build.

import path from "path-browserify";
import { parseSessionId } from "../daemon/foundations/session-id.js";
import { byteCountOf } from "../daemon/foundations/memory-limit.js";
import { stripRowsOf } from "../render/statusline-geometry.js";
import { placementSeedOf } from "../config/layout-ops.js";
import {
  CHECKOUT_PATH_RULE,
  checkoutPathOf,
} from "../config/loader/source-path.js";
import { parseSlashLine } from "../claude-input/slash-line.js";
import { notStartable, startableAgentOf } from "../agents/registry.js";
import { runOf } from "../facts/source-identity.js";
import type { Instant, Tick } from "../utils/instant.js";
import { regionOf } from "../utils/region.js";
import type { CheckedRenderRequest } from "./request-context.js";
import type { EffectId, RequestId } from "./interface.js";
import { parseSessionPicks } from "./stored-state.js";
import type { WireBrands } from "./wire-parse.generated.js";
import { number, string, unread } from "./wire-read.js";

// A count the host or a renderer minted: a positive safe integer.
const counted = (value: unknown): number => {
  const n = number(value);
  return Number.isSafeInteger(n) && n > 0
    ? n
    : unread(`expected a positive whole number, found ${n}`);
};

// What a type's own parser makes of a value the wire read, its refusal said
// as the wire's. [LAW:no-silent-failure] Each parser here refuses a value
// with a RangeError, so only that is the peer's; anything else it throws is
// this build's own fault and is thrown as one.
const minted = <A, T>(value: A, mint: (value: A) => T): T => {
  try {
    return mint(value);
  } catch (thrown) {
    if (thrown instanceof RangeError) return unread(thrown.message);
    throw thrown;
  }
};

export const BRANDS: WireBrands = {
  SessionId: (value) => {
    const parsed = parseSessionId(value);
    return parsed.ok ? parsed.id : unread(`a session id ${parsed.problem}`);
  },
  SlashLine: (value) => {
    const parsed = parseSlashLine(value);
    return parsed.kind === "line" ? parsed.line : unread(parsed.reason);
  },
  StartableAgentId: (value) => {
    const id = string(value);
    return startableAgentOf(id)?.id ?? unread(notStartable(id));
  },
  // [LAW:types-are-the-program] A reading of the host's clock: what makes it
  // an instant or a tick is whose clock read it, which the type says, and
  // JSON carries only the number.
  Instant: (value) => number(value) as Instant,
  Tick: (value) => number(value) as Tick,
  RequestId: (value) => counted(value) as RequestId,
  EffectId: (value) => counted(value) as EffectId,
  Run: (value) => {
    const run = runOf(value.identity);
    return run.digest === value.digest
      ? run
      : unread(`a run's digest ${value.digest} is not its identity's`);
  },
  RegionalSettings: (value) => minted(value, regionOf),
  ByteCount: (value) => minted(number(value), byteCountOf),
  StripRows: (value) => minted(number(value), stripRowsOf),
  PlacementSeed: (value) => minted(string(value), placementSeedOf),
  CheckoutPath: (value) =>
    checkoutPathOf(string(value)) ??
    unread(`a checkout path ${JSON.stringify(value)} ${CHECKOUT_PATH_RULE}`),
  SessionPicks: (value) => {
    const parsed = parseSessionPicks(value);
    return parsed.kind === "ok"
      ? parsed.value
      : unread(`a session's picks ${parsed.reason}`);
  },
  // The checkpoint's rules a request carries out of it, as far as the
  // request itself shows them: its directories are absolute. What the host
  // made of the client's environment is not here to check again.
  CheckedRenderRequest: (value) => {
    const { workspace } = value.sighting;
    const dirs = {
      cwd: value.cwd,
      "sighting.workspace.currentDir": workspace.currentDir,
      "sighting.workspace.projectDir": workspace.projectDir,
    };
    for (const [field, dir] of Object.entries(dirs))
      if (!path.isAbsolute(dir))
        return unread(
          `${field} is not an absolute path: ${JSON.stringify(dir)}`,
        );
    return value as CheckedRenderRequest;
  },
};
