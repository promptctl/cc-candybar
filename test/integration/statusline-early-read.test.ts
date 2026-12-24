import { noTmuxReads } from "../helpers/tmux-reads";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { logLines } from "../../scripts/lib/daemon/log";
import {
  renderRequestOf,
  type RenderAsk,
} from "../../scripts/lib/daemon/requests";
import { scriptedPrograms } from "../../scripts/lib/draw-fixtures/fake-launcher";
import type { ReaderRenderRequest } from "../../src/daemon/foundations/protocol";
import { daemonClock } from "../../src/host";
import { exits } from "../../src/proc/spawner-fake";
import { configFlag, renderBody } from "../helpers/daemon-e2e";
import { replyOf, startDaemon } from "../helpers/in-worker-daemon";
import { prepareIsolatedDaemonEnv } from "../helpers/spawn-isolated-daemon";
import { eventually, testDir } from "../helpers/test-end";

// The other daemon end-to-end tests stub the early read as a no-op, so nothing
// else shows that an answer Claude takes reaches it. This file counts the reads
// and drives the answers through the daemon's own answer path.

// Claude's statusline prints in pane `%7` of the tmux server at `socket`, as the
// session's environment reports it.
const socket = "/tmp/statusline-early-read";
const sid = "statusline-early-read";
const pane = { socket, pane: "%7", server: 9, truecolor: null };
const isFollower = (args: readonly string[]) => args.includes("bar-window");

// The session's bar, on the window lane (`renderer: "web"`), which is what makes
// it follow its pane. Its two lower rows show for the model the hook payload
// names as Opus, so a request that names another model draws one row. The
// height moves with the request, not the config: a second config file for the
// session drew its one-row answer with no read at all.
const OPUS = "Opus 4.7";
const BAR = `{ globals: { renderer: "web" }, segments: { top: { template: 'top' }, middle: { template: 'middle', when: '{{ eq .model.display_name "${OPUS}" }}' }, bottom: { template: 'bottom', when: '{{ eq .model.display_name "${OPUS}" }}' } }, root: { v: ['top', 'middle', 'bottom'] } }`;

// The rows of an ANSI answer: one per line, and the answer ends in a newline.
const rowsOf = (answer: string): string[] =>
  answer.replace(/\n$/u, "").split("\n");

const earlyReads = (env: NodeJS.ProcessEnv): string[] =>
  logLines(env).filter((line) => line.includes("early read"));

const logged = (env: NodeJS.ProcessEnv, text: string) =>
  eventually(
    () => logLines(env).some((line) => line.includes(text)),
    `the log says: ${text}`,
  );

test("a statusline Claude takes in a followed pane asks its tmux server for an early read once per change of height", async () => {
  const isolated = prepareIsolatedDaemonEnv("ccb-statusline-early-read");
  const projectDir = testDir("ccb-statusline-early-read-");
  const bar = path.join(projectDir, "bar.json5");
  writeFileSync(bar, BAR);
  // Claude's statusline request, as it names the model the session runs, and
  // as it names another, whose payload hides the bar's lower rows.
  // The client names the Claude process that ran it, which the take binds the
  // pane's rows to.
  const opus = renderBody(
    sid,
    projectDir,
    { tmux: pane, parentPid: 4242 },
    configFlag(bar),
  );
  const haiku: RenderAsk = {
    ...opus,
    hookData: {
      ...opus.hookData,
      model: { id: "claude-haiku-5-5", display_name: "Haiku 5.5" },
    },
  };

  // [LAW:single-enforcer] The host's one observer of a tmux server makes every
  // read of it, so each early read the daemon asks for arrives at this stub.
  const readEarly = jest.fn(() => 1);
  const observed = new Set<string>();
  const clock = daemonClock();
  const { started, spawner, launcher } = scriptedPrograms(clock);
  // tmux answers as the harness does for a server nobody listens on, but this
  // file answers every tmux call alike. The harness instead refuses a call that
  // names no socket loudly (test/helpers/in-worker-daemon.ts). A launcher a case
  // brings itself gets no such answer, so this one supplies it. This file reads
  // no server.
  spawner.program(
    (bin) => bin === "tmux",
    exits(1, "", `no server running on ${socket}`),
  );
  const followers = () => started().filter((spawn) => isFollower(spawn.args));
  const daemon = startDaemon(isolated.env, {
    clock,
    nativeWindowSupported: true,
    tmuxObserver: () => ({
      ...noTmuxReads,
      observe(observedSocket) {
        observed.add(observedSocket);
        return { readEarly, close() {} };
      },
    }),
    launcher,
  });
  try {
    // Claude's statusline request as an ANSI answer, handed on as a connection
    // hands it and settled as taken, which is what a client that reads the
    // answer does. [LAW:no-ambient-temporal-coupling] The settle runs inside
    // `replyOf`, so a read the answer asks for is counted by the time it resolves.
    const statuslineTaken = async (request: RenderAsk): Promise<string> => {
      const req: ReaderRenderRequest = {
        ...renderRequestOf(request),
        encoding: "ansi",
      };
      const resp = await replyOf(daemon.daemon, req);
      if (!("output" in resp))
        throw new Error(`expected an ANSI answer: ${JSON.stringify(resp)}`);
      return resp.output;
    };

    // [LAW:behavior-not-structure] A real first poll has no prior frame
    // that could prime its follower or report its height.
    expect(readEarly).not.toHaveBeenCalled();
    const first = await statuslineTaken(opus);
    await eventually(
      () => observed.has(socket),
      "the follower's server observed",
    );
    expect(followers()).toHaveLength(0);

    expect(rowsOf(first)).toHaveLength(3);
    expect(readEarly).toHaveBeenCalledTimes(1);
    await logged(isolated.env, `early read asked read=1 pane=%7 pid=4242 sid=${JSON.stringify(sid)} rows=3 was=-`);
    expect(earlyReads(isolated.env)).toHaveLength(1);

    // An answer of the height last read asks for no read: the rows a read finds
    // can differ from the answer for as long as the pane hides them, so a read
    // per answer would find them no sooner than the subscription does.
    const second = await statuslineTaken(opus);
    expect(rowsOf(second)).toHaveLength(3);
    expect(readEarly).toHaveBeenCalledTimes(1);

    // A single row is a change of height: one more read, whose reason names the
    // height it changed from.
    const third = await statuslineTaken(haiku);
    expect(rowsOf(third)).toHaveLength(1);
    expect(readEarly).toHaveBeenCalledTimes(2);
    await logged(isolated.env, `early read asked read=1 pane=%7 pid=4242 sid=${JSON.stringify(sid)} rows=1 was=pid=4242 sid=${JSON.stringify(sid)} rows=3`);
    expect(earlyReads(isolated.env)).toHaveLength(2);
  } finally {
    await daemon.stop();
  }
});
