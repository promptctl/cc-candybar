// [LAW:nothing-unseen] brandon-effects-2gka.d2i, measured on a daemon: the
// render event — its `render sid=…` log line — names the effect the bar wore,
// the effect's own clock, and whether each row's effect was made or reused —
// and (brandon-effects-2gka.bm1) each placement wearing its own, on its clock.
// A render that went plainly writes no event, so a later render is read from
// its draw's record, the draw's half of the event (`drawRecords`).

import {
  reportingClock,
  type ReportingClock,
} from "../../src/daemon/task-throws";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { hookData, render, renderRequest } from "../helpers/daemon-e2e";
import {
  startDaemon,
  type InWorkerDaemon,
} from "../helpers/in-worker-daemon";
import { heldClock, type HeldClock } from "../helpers/held-clock";
import { prepareIsolatedDaemonEnv } from "../helpers/spawn-isolated-daemon";
import { renderLines } from "../helpers/logged-lines";
import { drawRecords } from "../helpers/renderers";

jest.setTimeout(30_000);

describe("a daemon render's event names the effect it wore", () => {
  let env: NodeJS.ProcessEnv;
  let projectDir: string;
  let config: string;
  let daemon: InWorkerDaemon;
  let clock: HeldClock & ReportingClock;
  const draws = drawRecords();

  beforeAll(async () => {
    const prepared = prepareIsolatedDaemonEnv("cc-candybar-effect-e2e");
    ({ env } = prepared);
    projectDir = mkdtempSync(path.join(os.tmpdir(), "cc-candybar-effect-e2e-"));
    config = path.join(projectDir, "shimmer.json5");
    writeFileSync(
      config,
      `{ globals: { effect: "shimmer" }, segments: { a: { template: 'steady' }, b: { template: 'own' } }, root: { h: ['a', { seg: 'b', settings: { effect: 'pulse' } }] } }`,
    );
    clock = heldClock(new Date(), reportingClock);
    daemon = startDaemon(prepared.env, { clock, renderer: draws.renderer });
  });

  afterAll(async () => {
    await daemon?.stop();
    rmSync(projectDir, { recursive: true, force: true });
  });

  test("the first render brings the effect into force; the next reuses each row's effect on its clock", async () => {
    const sessionId = "effect-e2e-session";
    const argv = ["cc-candybar", "--config", config];
    await render(daemon, sessionId, projectDir, {}, argv);
    clock.advance(50);
    await render(daemon, sessionId, projectDir, {}, argv);

    // The first render's event, which is always written, names the effect.
    const [written] = await renderLines(env, sessionId);
    expect(written).toContain(" effect=shimmer ");
    const events = draws.of(sessionId).map((record) => ({
      effect: record.get("effect"),
      t: Number(record.get("effectT")),
      speed: record.get("speed"),
      made: Number(record.get("effectRows")?.match(/^(\d+)made\//)?.[1]),
      reused: Number(record.get("effectRows")?.match(/\/(\d+)reused$/)?.[1]),
      own: record.get("effectOwn"),
    }));
    const ownT = (own: string | undefined): number =>
      Number(own?.match(/^b:pulse@(\d+\.\d{3})$/)?.[1]);

    // A request the helper asked again is drawn once per attempt, in order:
    // the FIRST draw brought the effect into force, and the LAST is a later
    // render of the same row.
    expect(events.length).toBeGreaterThanOrEqual(2);
    const first = events[0]!;
    const last = events[events.length - 1]!;
    expect(first).toMatchObject({
      effect: "shimmer",
      t: 0,
      speed: "1x",
      reused: 0,
    });
    expect(first.made).toBeGreaterThan(0);
    expect(last.effect).toBe("shimmer");
    expect(last.t).toBe(0.05);
    expect(last).toMatchObject({ made: 0, reused: first.made });
    // The placement's pulse came into force with the first render too, and
    // keeps its own clock.
    expect(ownT(first.own)).toBe(0);
    expect(ownT(last.own)).toBe(0.05);
  });

  test("draw events report the individual loop clocks as the selection changes", async () => {
    const sessionId = "effect-e2e-join";
    const file = path.join(projectDir, "join.json5");
    writeFileSync(file, `{
      variables: { loops: { kind: "input", path: "model.display_name", type: "string" } },
      globals: { effect: "{{ .loops }}" },
      segments: { a: { template: "steady" } },
      root: { h: ["a"] },
    }`);
    const draw = async (selection: string) => {
      await renderRequest(daemon, {
        hookData: {
          ...hookData(sessionId, projectDir),
          model: { id: "claude-opus-4-7", display_name: selection },
        },
        args: ["cc-candybar", "--config", file],
        cwd: projectDir,
      });
      const record = draws.of(sessionId).at(-1)!;
      return [record.get("effect"), record.get("effectT")];
    };
    expect(await draw("wheel")).toEqual(["wheel", "0.000"]);
    clock.advance(2000);
    expect(await draw("wheel+shimmer")).toEqual(["wheel+shimmer", "2.000+0.000"]);
    clock.advance(3000);
    expect(await draw("shimmer")).toEqual(["shimmer", "3.000"]);
    expect(await draw("none")).toEqual(["none", "-"]);
  });

  // brandon-menus-sjhy.nt2: the event names the speed the session's animation
  // clock ran at, and the effect's clock runs at it.
  test("a session at 20x names its speed, and its effect's clock runs twenty times the wall's", async () => {
    const sessionId = "effect-e2e-speed";
    const fast = path.join(projectDir, "fast.json5");
    writeFileSync(
      fast,
      `{ globals: { effect: "shimmer", nativeSpeed: "20x" }, segments: { a: { template: 'steady' } }, root: { h: ['a'] } }`,
    );
    const argv = ["cc-candybar", "--config", fast];
    await render(daemon, sessionId, projectDir, {}, argv);
    const gapMs = 100;
    clock.advance(gapMs);
    await render(daemon, sessionId, projectDir, {}, argv);

    const events = draws.of(sessionId).map((record) => ({
      speed: record.get("speed"),
      t: Number(record.get("effectT")),
    }));
    expect(events.length).toBeGreaterThanOrEqual(2);
    expect(events.every((e) => e.speed === "20x")).toBe(true);
    // One gap passed between the first render and the last, so the effect's
    // clock moved twenty.
    expect(events[events.length - 1]!.t).toBe((20 * gapMs) / 1000);
  });

  // brandon-effects-2gka.3vt: a placement the payload hides dissolves out, and
  // the event names it on its dissolve's clock.
  test("a placement that leaves is named on the event, its dissolve on its own clock", async () => {
    const sessionId = "effect-e2e-leaves";
    const leaving = path.join(projectDir, "leaving.json5");
    writeFileSync(
      leaving,
      `{ globals: { nativeTransitions: true }, variables: { modelName: { kind: "input", path: "model.display_name", type: "string" } }, segments: { a: { template: 'steady' }, b: { template: 'leaves', when: '{{ ne .modelName "gone" }}' } }, root: { h: ['a', 'b'] } }`,
    );
    const renderAs = (displayName: string): Promise<string> =>
      renderRequest(daemon, {
        hookData: {
          ...hookData(sessionId, projectDir),
          model: { id: "claude-opus-4-7", display_name: displayName },
        },
        args: ["cc-candybar", "--config", leaving],
        cwd: projectDir,
      });
    // The clock moves between draws, so only a dissolve clocked from the leave
    // itself reads zero.
    await renderAs("here");
    clock.advance(50);
    await renderAs("here");
    clock.advance(50);
    await renderAs("gone");

    const leaves = draws.of(sessionId).map((record) => record.get("leaves"));
    // The draw that saw `b` leave is the first naming it, and every draw
    // before it names none.
    const left = leaves.findIndex((l) => l !== "-");
    expect(left).toBeGreaterThan(0);
    expect(leaves.slice(0, left).every((l) => l === "-")).toBe(true);
    expect(leaves[left]).toBe("b@0.000");
  });
});
