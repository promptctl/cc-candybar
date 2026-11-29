// [LAW:verifiable-goals] Which renders the daemon writes an event for, on its
// own request handling, each reply's fate the case's to say: a session's
// renders after its first write no line at all while nothing about them goes
// wrong, and a render that failed or whose client did not take its answer
// writes its event, whatever came before it. The counters say the same of
// every render: each is plain or written, once its reply's fate is known.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  classifyInbound,
  PROTOCOL_VERSION,
} from "../../../src/daemon/foundations/protocol";
import { failureOf } from "../../../src/daemon/foundations/host-failure";
import { reportingClock } from "../../../src/daemon/task-throws";
import { inProcessRenderer } from "../../../src/in-process-renderer";
import { fieldOf, fieldsOf } from "../../../src/utils/logfmt";
import { renderEventsOf } from "../../../scripts/lib/daemon/log";
import { configFlag, landedLog, renderBody } from "../../helpers/daemon-e2e";
import { heldClock } from "../../helpers/held-clock";
import { startDaemon, statsOf } from "../../helpers/in-worker-daemon";
import { prepareIsolatedDaemonEnv } from "../../helpers/spawn-isolated-daemon";

jest.setTimeout(30_000);

// A bar of one fixed mark: nothing it draws waits on a source, so every
// render after the first is plain unless the case makes it otherwise.
const CONFIG = `{ segments: { mark: { template: 'mark' } }, root: { h: ['mark'] } }`;

describe("a render's event", () => {
  let removeTmpDirs: () => void;
  let projectDir: string;
  let daemon: ReturnType<typeof startDaemon>;
  // Whether the next request turn throws, having drawn its frame.
  let throwNext = false;

  beforeEach(() => {
    const isolated = prepareIsolatedDaemonEnv("cc-candybar-render-event");
    removeTmpDirs = isolated.removeTmpDirs;
    projectDir = mkdtempSync(path.join(os.tmpdir(), "cc-candybar-render-event-"));
    writeFileSync(path.join(projectDir, "mark.json5"), CONFIG);
    throwNext = false;
    daemon = startDaemon(isolated.env, {
      // No period moves: a held clock fires no refresh between renders.
      clock: heldClock(new Date(), reportingClock),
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
    removeTmpDirs();
  });

  // A render of `session`, its reply settled as `delivered`: the connection's
  // flush, which alone says whether the client took the answer.
  const ask = async (session: string, delivered = true): Promise<void> => {
    const handled = await daemon.daemon.handle(
      classifyInbound({
        v: PROTOCOL_VERSION,
        kind: "render",
        ...renderBody(
          session,
          projectDir,
          {},
          configFlag(path.join(projectDir, "mark.json5")),
        ),
      }),
      () => false,
      daemon.daemon.stats.accept(),
      () => false,
    );
    if (handled.kind !== "reply") throw new Error("expected a reply");
    handled.settled(delivered);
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

  test("is written for a render whose client did not take its answer, though the client never said it left", async () => {
    await ask("dropped");
    await ask("dropped");
    await ask("dropped", false);
    await ask("dropped");
    const events = renderEventsOf(
      await landedLog(daemon, projectDir),
      "dropped",
    );
    expect(
      events.map((e) => [
        fieldOf(e, "outcome"),
        fieldOf(e, "clientLeft"),
        fieldOf(e, "delivered"),
      ]),
    ).toEqual([
      ["ok", "N", "Y"],
      ["ok", "N", "N"],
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
});
