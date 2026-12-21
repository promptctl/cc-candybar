// A report a feeder relays carries the feeder's own environment, so the agent
// a standing launch started is read under the environment its launch said
// (src/daemon/render-checkpoint.ts). A client its agent spawned reports the
// agent's own, and keeps it.

import {
  PROTOCOL_VERSION,
  SESSION_RENDER_KIND,
} from "../../src/daemon/foundations/protocol";
import {
  environmentKey,
  keyedEnvironment,
  type KeyedEnvironment,
  type RegisteredEnvironment,
} from "../../src/daemon/foundations/session-env";
import {
  checkLaunchRequest,
  checkRenderRequest,
  type EnvironmentLookup,
} from "../../src/daemon/render-checkpoint";

const AGENT_PID = 4242;

// The feeder's environment: the machine's places, and no session's facts.
const FEEDER_ENV = { HOME: "/home/u", PATH: "/usr/bin" };
// The person's, which the launched agent runs in.
const LAUNCH_ENV = {
  HOME: "/home/u",
  CC_CANDYBAR_CONFIG: "/home/u/muse-bar.json5",
  CC_CANDYBAR_LAUNCH_ID: "L1",
  TOKEN: "private-test-value",
};

const HOOK = {
  hook_event_name: "Status",
  session_id: "s1",
  transcript_path: "",
  cwd: "/p",
  model: { id: "muse-1", display_name: "Muse" },
  workspace: { current_dir: "/p", project_dir: "/p", added_dirs: [] },
};

const relayed = (pid: number) => ({
  ...HOOK,
  feeder: { name: "muse", pid },
});

// A host whose book holds the registrations given, by session and digest,
// beside the launches given, by their agent's process.
function host(
  launched: ReadonlyMap<number, KeyedEnvironment>,
  heard: readonly RegisteredEnvironment[] = [],
): EnvironmentLookup {
  return {
    reportedFor: (_session, key) => heard.find((r) => r.key === key) ?? null,
    launchedEnvironment: (pid) => launched.get(pid) ?? null,
    accountHome: () => "/home/u",
  };
}

const sent = (hookData: object, env: Record<string, string>) =>
  ({
    v: PROTOCOL_VERSION,
    kind: "render",
    hookData,
    args: [],
    cwd: "/p",
    env,
    envKey: environmentKey(env),
  }) as never;

const referenced = (hookData: object, env: Record<string, string>) =>
  ({
    v: PROTOCOL_VERSION,
    kind: SESSION_RENDER_KIND,
    hookData,
    args: [],
    cwd: "/p",
    envKey: environmentKey(env),
  }) as never;

const stats = { firstSightOfUnknownHookField: () => false };
const LAUNCHED = new Map([[AGENT_PID, keyedEnvironment(LAUNCH_ENV)]]);

describe("a report a feeder relays for a launched agent", () => {
  test("is read under its launch's environment: hints, config and execution", () => {
    const checked = checkRenderRequest(
      sent(relayed(AGENT_PID), FEEDER_ENV),
      stats,
      () => {},
      host(LAUNCHED),
    );
    if (!("ok" in checked) || !checked.ok) throw new Error("refused");
    expect(checked.environmentFrom).toBe("launch");
    expect(checked.req.hints.configEnv).toBe("/home/u/muse-bar.json5");
    expect(checked.req.hints.launchId).toBe("L1");
    expect(checked.registration.key).toBe(environmentKey(LAUNCH_ENV));
    expect(checked.registration.execution.TOKEN).toBe("private-test-value");
  });

  test("never asks for the feeder's own environment by reference", () => {
    const checked = checkRenderRequest(
      referenced(relayed(AGENT_PID), FEEDER_ENV),
      stats,
      () => {},
      host(LAUNCHED),
    );
    expect(checked).toMatchObject({ ok: true, environmentFrom: "launch" });
  });

  test("never reuses a registration projected from the feeder's environment", () => {
    // Registered before the launch's frame landed (a daemon restart).
    const before = checkRenderRequest(
      sent(relayed(AGENT_PID), FEEDER_ENV),
      stats,
      () => {},
      host(new Map()),
    );
    if (!("ok" in before) || !before.ok) throw new Error("refused");
    expect(before.environmentFrom).toBe("request");
    const after = checkRenderRequest(
      referenced(relayed(AGENT_PID), FEEDER_ENV),
      stats,
      () => {},
      host(LAUNCHED, [before.registration]),
    );
    if (!("ok" in after) || !after.ok) throw new Error("refused");
    expect(after.registration.reported).toEqual(LAUNCH_ENV);
  });

  test("of a process no launch started keeps the feeder's environment", () => {
    const checked = checkRenderRequest(
      sent(relayed(AGENT_PID + 1), FEEDER_ENV),
      stats,
      () => {},
      host(LAUNCHED),
    );
    if (!("ok" in checked) || !checked.ok) throw new Error("refused");
    expect(checked.environmentFrom).toBe("request");
    expect(checked.registration.reported).toEqual(FEEDER_ENV);
  });
});

test("a client its agent spawned keeps the environment it reported, launched or not", () => {
  const own = { ...LAUNCH_ENV, CLAUDECODE: "1" };
  const checked = checkRenderRequest(
    { ...(sent(HOOK, own) as object), parentPid: AGENT_PID } as never,
    stats,
    () => {},
    host(LAUNCHED),
  );
  if (!("ok" in checked) || !checked.ok) throw new Error("refused");
  expect(checked.environmentFrom).toBe("request");
  expect(checked.registration.reported).toEqual(own);
});

// [LAW:verifiable-goals] A launch's environment frame is held only when the
// environment names that launch, as a birth's must: one naming another
// launch, or none, would read a relayed report under facts its agent never
// ran in.
describe("the environment a launch says its agent runs in", () => {
  const frame = (env: Record<string, string>) =>
    ({
      v: PROTOCOL_VERSION,
      kind: "launch",
      agent: "muse",
      pid: AGENT_PID,
      launchId: "L1",
      launched: { kind: "environment", env, envKey: environmentKey(env) },
    }) as never;

  test("is held under its digest when it names the launch", () => {
    expect(checkLaunchRequest(frame(LAUNCH_ENV), host(new Map()))).toEqual({
      ok: true,
      launch: {
        agent: "muse",
        pid: AGENT_PID,
        launchId: "L1",
        born: null,
        environment: keyedEnvironment(LAUNCH_ENV),
      },
      birth: null,
    });
  });

  test.each([
    [
      "another launch",
      { ...LAUNCH_ENV, CC_CANDYBAR_LAUNCH_ID: "L2" },
      "launch L2",
    ],
    ["no launch", FEEDER_ENV, "no launch"],
  ])("is refused when it names %s", (_label, env, named) => {
    expect(checkLaunchRequest(frame(env), host(new Map()))).toEqual({
      ok: false,
      problems: [
        `launch L1 says its agent runs in an environment that names ${named}`,
      ],
    });
  });
});
