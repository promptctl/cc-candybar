// [LAW:verifiable-goals] What a click's reader is told when the daemon's loop
// is held past its request guard. A click the daemon has read runs and is
// answered with its own outcome however long its turn takes, and one whose
// frame it reads only after the guard answered is told TIMEOUT and its action
// does not run. A bar's click writes the file the link names, so a landed click
// is a file written. The reader the answer reaches is `cc-candybar
// url-handle`, whose message is read off the daemon's own answer. A recording
// command is held by the same rule, so one whose frame is read only after the
// guard answered is told TIMEOUT and is not carried out: given again, the
// daemon starts its recording then, where it would say one was already
// requested had the first run.

import { reportingClock } from "../../src/daemon/task-throws";
import fs from "node:fs";
import JSON5 from "json5";
import os from "node:os";
import path from "node:path";

import { interpretResponse } from "../../src/daemon/client-transport";
import {
  PROTOCOL_VERSION,
  URL_FRAME_KIND,
  URL_FRAME_VERSION,
  encodeFrame,
  type Request,
  type Response,
  type UrlFrame,
} from "../../src/daemon/foundations/protocol";
import { DEFAULT_RENDERER_NAME } from "../../src/daemon/foundations/renderer-name";
import { REQUEST_TIMEOUT_MS } from "../../src/daemon/foundations/request-deadline";
import { inProcessRenderer } from "../../src/in-process-renderer";
import { urlHandlePlan } from "../../src/install/index";
import { listResolvablePaletteNames } from "../../src/themes/policy";
import { clickBody } from "../../scripts/lib/daemon/requests";
import { click, linkTo, render } from "../helpers/daemon-e2e";
import { loggedWhen } from "../helpers/logged-lines";
import { clickEventOf, logLines } from "../../scripts/lib/daemon/log";
import { sendDaemonRequest } from "../../scripts/lib/daemon/wire";
import { heldClock } from "../helpers/held-clock";
import { startDaemon } from "../helpers/in-worker-daemon";
import { openedOn } from "../helpers/opened-connection";
import { hearingEvents, holdable } from "../helpers/renderers";
import { prepareIsolatedDaemonEnv } from "../helpers/spawn-isolated-daemon";
import { eventually, testDir } from "../helpers/test-end";
import { fieldsOf } from "../../src/utils/logfmt";

jest.setTimeout(30_000);

const [PALETTE] = listResolvablePaletteNames();
const SID = "click-timeout";

// A project whose bar draws one link, whose click pins the palette in its
// config file: the file is what a landed click leaves behind.
function projectWithPin() {
  const project = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "ccb-click-timeout-")),
  );
  const file = path.join(project, "config.json5");
  fs.writeFileSync(
    file,
    `{
      actions: { pin: { persist: "palette", to: "${PALETTE}" } },
      segments: { pin: { template: '{{ action "pin" "PIN" }}' } },
      root: { h: ["pin"] },
    }`,
  );
  const pinned = (): unknown =>
    (JSON5.parse(fs.readFileSync(file, "utf8")) as {
      globals?: { palette?: unknown };
    }).globals?.palette;
  return {
    project,
    args: ["cc-candybar", "--config", file],
    pinned,
    remove: () => fs.rmSync(project, { recursive: true, force: true }),
  };
}

test("a click whose frame the daemon reads after the guard answered is told TIMEOUT and its action does not run; url-handle says to click again", async () => {
  const { env } = prepareIsolatedDaemonEnv("ccb-click-late");
  const bar = projectWithPin();
  const clock = heldClock(new Date(), reportingClock);
  const daemon = startDaemon(env, { clock });
  try {
    const pin = linkTo(
      await render(daemon, SID, bar.project, {}, bar.args),
      "PIN",
    );
    const from = logLines(env).length;

    // The frame arrives just after the loop read its sockets, so the guard's
    // timer and its deferred turn run, on a held clock in the same advance,
    // before the next read.
    const opened = openedOn(daemon.connect());
    opened.send(clickBody(pin));
    clock.advance(REQUEST_TIMEOUT_MS + 1);
    await opened.waitFor(() => opened.received.length > 0, "the click's answer");
    const [answer] = opened.received;
    expect(answer).toMatchObject({ ok: false, code: "TIMEOUT" });
    const { request } = answer as Extract<Response, { code: "TIMEOUT" }>;

    const lines = await loggedWhen(
      env,
      (all) => clickEventOf(all, from, request) !== undefined,
      "the refused click's event",
    );
    const event = fieldsOf(clickEventOf(lines, from, request)!);
    expect(event.get("outcome")).toBe("abandoned");
    expect(event.get("timedOut")).toBe("Y");
    expect(bar.pinned()).toBeUndefined();

    // What its reader is told, from the answer itself.
    const outcome = interpretResponse("click", answer!, () => undefined);
    if (outcome.kind === "ok") throw new Error("a TIMEOUT read as ok");
    const plan = urlHandlePlan(outcome);
    expect(plan.code).toBe(1);
    expect(plan.stderr).toMatch(/refused it; click again/);

    // Sent again, as the message says, it lands once.
    await click(daemon, pin);
    expect(bar.pinned()).toBe(PALETTE);
  } finally {
    await daemon.stop();
    bar.remove();
  }
});

test("a recording command whose frame the daemon reads after the guard answered is told TIMEOUT and is not carried out; given again, it is", async () => {
  const { env } = prepareIsolatedDaemonEnv("ccb-record-late");
  const file = path.join(
    fs.realpathSync(testDir("ccb-record-late-")),
    "capture.jsonl",
  );
  const start = {
    v: PROTOCOL_VERSION,
    kind: "recording",
    command: { action: "start", renderer: DEFAULT_RENDERER_NAME, file },
  } satisfies Request;
  const clock = heldClock(new Date(), reportingClock);
  const daemon = startDaemon(env, { clock });
  try {
    const from = logLines(env).length;

    // As the late click's: the guard's timer and its deferred turn run in the
    // one advance, before the frame is read.
    const opened = openedOn(daemon.connect());
    opened.send(start);
    clock.advance(REQUEST_TIMEOUT_MS + 1);
    await opened.waitFor(
      () => opened.received.length > 0,
      "the command's answer",
    );
    const [answer] = opened.received;
    expect(answer).toMatchObject({ ok: false, code: "TIMEOUT" });
    const { request } = answer as Extract<Response, { code: "TIMEOUT" }>;

    // The daemon then reads the frame, and says under the id its TIMEOUT
    // carried that the command was not carried out, and why.
    const refusal = (all: readonly string[]): string | undefined =>
      all
        .slice(from)
        .find(
          (line) =>
            line.includes("] recording ") &&
            fieldsOf(line).get("req") === String(request),
        );
    const lines = await loggedWhen(
      env,
      (all) => refusal(all) !== undefined,
      "the late command's recording event",
    );
    const event = fieldsOf(refusal(lines)!);
    expect(event.get("outcome")).toBe("not-carried-out");
    expect(event.get("reason")).toBe("its client was already told TIMEOUT");

    // A recording that started is one the daemon holds, and the same command
    // given again is told so. Told it starts one now, none was held.
    expect(await sendDaemonRequest(daemon, start)).toEqual({
      ok: true,
      output: `Recording a fresh generation of renderer ${DEFAULT_RENDERER_NAME}\n`,
    });
  } finally {
    await daemon.stop();
  }
});

// A daemon whose renderer holds the click's turn until `release`, over a bar
// whose link pins the palette.
async function holdingClicks(
  prefix: string,
  body: (pin: string) => Request | UrlFrame,
) {
  const { env } = prepareIsolatedDaemonEnv(prefix);
  const bar = projectWithPin();
  const clock = heldClock(new Date(), reportingClock);
  const entered = Promise.withResolvers<void>();
  let release = (): void => {};
  const renderer = inProcessRenderer((real) => {
    const held = holdable(real);
    return hearingEvents(held.renderer, ({ event }) => {
      if (event.kind === "click") {
        release = held.hold();
        entered.resolve();
      }
    });
  });
  const daemon = startDaemon(env, { clock, renderer });
  const pin = linkTo(
    await render(daemon, SID, bar.project, {}, bar.args),
    "PIN",
  );
  const opened = openedOn(daemon.connect());
  opened.client.write(encodeFrame(body(pin)));
  return {
    bar,
    clock,
    daemon,
    opened,
    entered: entered.promise,
    release: () => release(),
    async stop() {
      release();
      await daemon.stop();
      bar.remove();
    },
  };
}

test("a click the daemon has read is answered with its own outcome though its turn outlasts the guard", async () => {
  const held = await holdingClicks("ccb-click-held", clickBody);
  try {
    await held.entered;

    await held.clock.settle(REQUEST_TIMEOUT_MS * 3);
    expect(held.opened.received).toEqual([]);
    expect(held.daemon.daemon.stats.requestsTimedOut).toBe(0);

    held.release();
    await held.opened.waitFor(() => held.opened.received.length > 0, "the click's own answer");
    expect(held.opened.received).toEqual([{ ok: true, output: "" }]);
    expect(held.bar.pinned()).toBe(PALETTE);
  } finally {
    await held.stop();
  }
});

test("a url frame's click runs though its turn outlasts the guard", async () => {
  const held = await holdingClicks("ccb-url-held", (url) => ({
    kind: URL_FRAME_KIND,
    urlV: URL_FRAME_VERSION,
    url,
  }));
  try {
    await held.entered;

    await held.clock.settle(REQUEST_TIMEOUT_MS * 3);
    expect(held.daemon.daemon.stats.requestsTimedOut).toBe(0);

    held.release();
    await eventually(() => held.bar.pinned() === PALETTE, "the click's file");
  } finally {
    await held.stop();
  }
});
