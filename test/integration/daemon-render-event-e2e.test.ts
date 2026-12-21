// [LAW:verifiable-goals] Which renders the daemon writes an event for, on its
// own request handling, each reply's fate the case's to say: a session's
// renders after its first write no line at all while nothing about them goes
// wrong, and a render that failed or whose client did not take its answer
// writes its event, whatever came before it. The counters say the same of
// every render: each is plain or written, once its reply's fate is known.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { renderRequestOf } from "../../scripts/lib/daemon/requests";
import {
  classifyInbound,
} from "../../src/daemon/foundations/protocol";
import { failureOf } from "../../src/daemon/foundations/host-failure";
import { RENDERS_JUDGED_WITHIN_MS } from "../../src/daemon/daemon";
import { reportingClock } from "../../src/daemon/task-throws";
import { inProcessRenderer } from "../../src/in-process-renderer";
import { fieldOf, fieldsOf } from "../../src/utils/logfmt";
import { renderEventsOf } from "../../scripts/lib/daemon/log";
import { configFlag, landedLog, renderBody } from "../helpers/daemon-e2e";
import { heldClock } from "../helpers/held-clock";
import { startDaemon, statsOf } from "../helpers/in-worker-daemon";
import { prepareIsolatedDaemonEnv } from "../helpers/spawn-isolated-daemon";
import { hungUpBefore, TAKEN } from "../../src/daemon/foundations/delivery";

jest.setTimeout(30_000);

// A bar of one fixed mark: nothing it draws waits on a source, so every
// render after the first is plain unless the case makes it otherwise.
const CONFIG = `{ segments: { mark: { template: 'mark' } }, root: { h: ['mark'] } }`;

describe("a render's event", () => {
  let projectDir: string;
  let daemon: ReturnType<typeof startDaemon>;
  // Whether the next request turn throws, having drawn its frame.
  let throwNext = false;
  let clock: ReturnType<typeof caseClock>;
  // Told when the close begins its wait for the renders owed their judgment.
  let judgedWaitBegan: () => void;
  const caseClock = () => {
    const held = heldClock(new Date(), reportingClock);
    return {
      ...held,
      after: (...timer: Parameters<typeof held.after>) => {
        if (timer[0] === "close renders judged") judgedWaitBegan();
        return held.after(...timer);
      },
    };
  };

  beforeEach(() => {
    const isolated = prepareIsolatedDaemonEnv("cc-candybar-render-event");
    projectDir = mkdtempSync(path.join(os.tmpdir(), "cc-candybar-render-event-"));
    writeFileSync(path.join(projectDir, "mark.json5"), CONFIG);
    throwNext = false;
    judgedWaitBegan = () => {};
    clock = caseClock();
    daemon = startDaemon(isolated.env, {
      // No period moves: a held clock fires no refresh between renders.
      clock,
      renderer: inProcessRenderer((real) => ({
        answer: async (input) => {
          const out = await real.answer(input);
          if (input.event.kind !== "request" || !throwNext) return out;
          throwNext = false;
          return {
            ...out,
            kind: "threw",
            failure: failureOf(new Error("the turn broke")),
          };
        },
      })),
    });
  });

  afterEach(async () => {
    await daemon.stop();
    rmSync(projectDir, { recursive: true, force: true });
  });

  // A render of `session`, its reply not yet settled: the connection's flush,
  // which alone says whether the client took the answer, is still to come.
  const handled = async (session: string) => {
    const reply = await daemon.daemon.handle(
      classifyInbound(
        renderRequestOf(
          renderBody(
            session,
            projectDir,
            throwNext ? { termCols: 99 } : {},
            configFlag(path.join(projectDir, "mark.json5")),
          ),
        ),
      ),
      () => false,
      daemon.daemon.stats.accept(),
      () => false,
    );
    if (reply.kind !== "reply") throw new Error("expected a reply");
    return reply;
  };

  // A render of `session`, its reply settled as `delivered`: one its client
  // did not take was lost to a flush that failed.
  const ask = async (session: string, delivered = true): Promise<void> =>
    (await handled(session)).settled(delivered ? TAKEN : hungUpBefore("EPIPE"));

  // The daemon's close, once it waits for the renders owed their judgment:
  // held in an object, since a promise an async function returns is awaited.
  const closeUntilJudgedWait = async (): Promise<{ closed: Promise<unknown> }> => {
    const began = new Promise<void>((resolve) => (judgedWaitBegan = resolve));
    const closed = daemon.daemon.close();
    await began;
    return { closed };
  };

  // The log as the daemon left it, once it has stopped.
  const stoppedLog = async (): Promise<string[]> => {
    await daemon.stop();
    return readFileSync(daemon.log, "utf8").trimEnd().split("\n");
  };

  test("is written for a session's first render, and no line at all for the plain renders after it", async () => {
    await ask("quiet");
    const before = await landedLog(daemon, projectDir);
    const counted = await statsOf(daemon.daemon);
    for (let n = 0; n < 3; n++) await ask("quiet");
    const after = await statsOf(daemon.daemon);
    expect(after.requests.plain - counted.requests.plain).toBe(3);
    expect(after.requests.written - counted.requests.written).toBe(0);
    // [LAW:nothing-unseen] The whole log, not just the session's events: past
    // the first barrier, every line is the second barrier's, a fresh session
    // whose first render writes its event.
    const landed = await landedLog(daemon, projectDir);
    const barrier = fieldOf(landed.at(-1)!, "sid");
    expect(
      landed.slice(before.length).filter((l) => fieldsOf(l).get("sid") !== barrier),
    ).toEqual([]);
    expect(renderEventsOf(landed, "quiet")).toHaveLength(1);
  });

  // [LAW:one-source-of-truth] The record is forgotten by the daemon's own
  // log: once the file that held a quiet session's event is gone, the
  // session states itself again in the file written now.
  test("is written whole again for a quiet session once the file that held its event is gone", async () => {
    await ask("restated");
    await ask("restated");
    expect(renderEventsOf(await landedLog(daemon, projectDir), "restated")).toHaveLength(1);
    rmSync(daemon.log);
    // The barrier's line is the first in the file opened in its place.
    await landedLog(daemon, projectDir);
    await ask("restated");
    const events = renderEventsOf(await landedLog(daemon, projectDir), "restated");
    expect(events.map((e) => fieldOf(e, "whole"))).toEqual(["Y"]);
  });

  test("is written for a render that threw after plain ones, and the next render after it is plain again", async () => {
    await ask("broke");
    await ask("broke");
    throwNext = true;
    await ask("broke");
    await ask("broke");
    const events = renderEventsOf(await landedLog(daemon, projectDir), "broke");
    expect(events.map((e) => fieldOf(e, "outcome"))).toEqual(["ok", "threw"]);
    // The frame its turn drew is refused, and still states what it met: the
    // faults it met are those the first event stated.
    expect(fieldOf(events[1]!, "faults")).toBe("kept");
  });

  test("is written for a render whose client hung up before its answer, though its connection had not yet read the hang-up", async () => {
    await ask("dropped");
    await ask("dropped");
    await ask("dropped", false);
    await ask("dropped");
    const events = renderEventsOf(
      await landedLog(daemon, projectDir),
      "dropped",
    );
    // A closed pipe is the client hanging up, and why the answer was not
    // taken is said beside it, which nothing else on the line explains.
    expect(
      events.map((e) => [
        fieldOf(e, "outcome"),
        fieldOf(e, "clientLeft"),
        fieldOf(e, "delivered"),
        fieldsOf(e).get("undelivered"),
      ]),
    ).toEqual([
      ["ok", "N", "Y", undefined],
      ["ok", "Y", "N", "EPIPE"],
    ]);
  });

  test("is counted plain or written for every render, once its reply's fate is known", async () => {
    const counted = await statsOf(daemon.daemon);
    await ask("counted");
    await ask("counted");
    await ask("counted", false);
    throwNext = true;
    await ask("counted");
    const after = await statsOf(daemon.daemon);
    const moved = (key: "total" | "plain" | "written") =>
      after.requests[key] - counted.requests[key];
    expect({
      total: moved("total"),
      plain: moved("plain"),
      written: moved("written"),
    }).toEqual({ total: 4, plain: 1, written: 3 });
  });

  // The exit follows the close (server.ts), so an event the close does not
  // wait for is never written.
  test("is written before the close ends, for a render whose reply settles while the close waits", async () => {
    const reply = await handled("closing");
    const { closed } = await closeUntilJudgedWait();
    reply.settled(TAKEN);
    await closed;
    expect(renderEventsOf(await stoppedLog(), "closing")).toHaveLength(1);
  });

  test("is given up on by the close at its bound for a render whose reply never settles, said by count", async () => {
    await handled("stuck");
    const { closed } = await closeUntilJudgedWait();
    clock.advance(RENDERS_JUDGED_WITHIN_MS);
    await closed;
    const lines = await stoppedLog();
    expect(lines.filter((l) => l.includes("not judged"))).toEqual([
      expect.stringContaining("close: 1 render(s) not judged within"),
    ]);
    expect(renderEventsOf(lines, "stuck")).toEqual([]);
  });
});
