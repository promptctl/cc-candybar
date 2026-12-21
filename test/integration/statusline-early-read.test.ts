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
import { exits, readsStdin } from "../../src/proc/spawner-fake";
import { configFlag, render, renderBody } from "../helpers/daemon-e2e";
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
  const opus = renderBody(sid, projectDir, { tmux: pane }, configFlag(bar));
  const haiku: RenderAsk = {
    ...opus,
    hookData: {
      ...opus.hookData,
      model: { id: "claude-haiku-5-5", display_name: "Haiku 5.5" },
    },
  };

  // [LAW:single-enforcer] The host's one observer of a tmux server makes every
  // read of it, so each early read the daemon asks for arrives at this stub.
  const readEarly = jest.fn();
  const observed = new Set<string>();
  const clock = daemonClock();
  const { started, spawner, launcher } = scriptedPrograms(clock);
  spawner.program((_bin, args) => isFollower(args), readsStdin("until-end"));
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

    // The session's first render, a frame rather than a statusline answer, makes
    // the session follow the pane its statusline prints in.
    await render(daemon, sid, projectDir, { tmux: pane }, configFlag(bar));
    await eventually(
      () => observed.has(socket),
      "the follower's server observed",
    );
    await eventually(
      () => followers().length > 0,
      "a window follower started for the pane",
    );
    expect(followers()).toHaveLength(1);
    expect(followers()[0]!.args).toEqual(
      expect.arrayContaining([socket, "%7"]),
    );
    expect(readEarly).not.toHaveBeenCalled();

    // The first answer Claude takes in the pane changes the height from none
    // read yet, so it makes one early read, whose reason names its rows.
    const first = await statuslineTaken(opus);
    expect(rowsOf(first)).toHaveLength(3);
    expect(readEarly).toHaveBeenCalledTimes(1);
    await logged(isolated.env, `early read asked sid=${JSON.stringify(sid)} pane=%7 rows=3 was=-`);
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
    await logged(isolated.env, `early read asked sid=${JSON.stringify(sid)} pane=%7 rows=1 was=3`);
    expect(earlyReads(isolated.env)).toHaveLength(2);
  } finally {
    await daemon.stop();
  }
});
