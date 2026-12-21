// [LAW:parse-dont-validate] An agent candybar can start is parsed at each
// border its name crosses: the config, the renderer wire and the command
// line all take the startable agents and refuse any other name, a registered
// agent that cannot be started included.

import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { listResolvablePaletteNames } from "../../src/themes/policy";
import { BRANDS } from "../../src/renderer-interface/wire-brands";
import {
  STARTABLE_AGENT_IDS,
  startableAgentOf,
} from "../../src/agents/registry";

const load = (launch: string) =>
  parseAndValidate(
    "<user>",
    `{ actions: { start: { launch: ${JSON.stringify(launch)} } } }`,
    new Set(listResolvablePaletteNames()),
    DEFAULT_DSL_CONFIG,
  );

// A feeder that names itself, with no definition of its own, states no
// launch.
test("the startable agents are Claude Code, Antigravity and Muse, and no feeder that only names itself", () => {
  expect([...STARTABLE_AGENT_IDS].sort()).toEqual([
    "antigravity",
    "claude-code",
    "muse",
  ]);
  expect(startableAgentOf("codex")).toBeUndefined();
});

test("the loader takes a startable agent and refuses any other", () => {
  expect(load("claude-code").actions["start"]).toEqual({
    launch: "claude-code",
  });
  expect(() => load("codex")).toThrow(
    /must name an agent candybar can start: .*got "codex"/,
  );
});

test("the wire reads a startable agent and refuses any other", () => {
  expect(BRANDS.StartableAgentId("claude-code")).toBe("claude-code");
  expect(() => BRANDS.StartableAgentId("codex")).toThrow(
    /"codex" is no agent candybar can start; one of /,
  );
});
