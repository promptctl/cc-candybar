import {
  reportingClock,
  type ReportingClock,
} from "../../src/daemon/task-throws";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CHECKOUT_FRESH_MS } from "../../src/daemon/checkout-observations";
import { renderRequestOf } from "../../scripts/lib/daemon/requests";
import { openedOn } from "../helpers/opened-connection";
import { testAnswer } from "../helpers/test-end";
import { TOTAL_BUDGET_MS } from "../../src/daemon/foundations/protocol";
import { linksOf } from "../../src/click/read";
import { parseFrame, textOf } from "../../src/render/frame";
import {
  asyncCheckoutFiles,
  type CheckoutReads,
} from "../../src/utils/git-root";
import {
  configFlag,
  frameRequest,
  hookData,
  render,
  renderBody,
} from "../helpers/daemon-e2e";
import { loggedLines, renderLines } from "../helpers/logged-lines";
import { heldClock, type HeldClock } from "../helpers/held-clock";
import { startDaemon, type InWorkerDaemon } from "../helpers/in-worker-daemon";
import { answerRepo } from "../helpers/repo-approval";
import { prepareIsolatedDaemonEnv } from "../helpers/spawn-isolated-daemon";
import { type TestDaemonEnv } from "../helpers/spawn-isolated-daemon";

const git = (cwd: string, ...args: string[]): void => {
  execFileSync("git", args, { cwd, stdio: "pipe", timeout: 5_000 });
};

let root: string;
let isolated: TestDaemonEnv;
let daemon: InWorkerDaemon | undefined;
let config: string;
let clock: HeldClock & ReportingClock;

beforeEach(() => {
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "ccb-checkout-")),
  );
  isolated = prepareIsolatedDaemonEnv("ccb-checkout");
  clock = heldClock(new Date(), reportingClock);
  config = path.join(root, "bar.json5");
  writeConfig(["location"]);
});

function writeConfig(cells: readonly string[]): void {
  fs.writeFileSync(
    config,
    JSON.stringify({
      segments: {
        change: {
          template: '{{ link "https://example.org/choose" "choose" }}',
        },
        location: {
          template:
            "{{ if .location.noRepo }}no repo{{ else if .location.main }}{{ .location.main }}|{{ .location.worktree }}|{{ .location.subpath }}{{ else }}location unknown{{ end }}",
        },
      },
      root: { h: cells },
    }),
  );
}

afterEach(async () => {
  await daemon?.stop();
  daemon = undefined;
  fs.rmSync(root, { recursive: true, force: true });
});

function directory(name: string): string {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function linkedCheckout() {
  const main = directory("main");
  const linked = path.join(root, "linked");
  git(main, "init", "-q", "-b", "main");
  git(
    main,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.test",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "initial",
  );
  git(main, "worktree", "add", "-q", linked);
  return { main, linked };
}

function start(files: CheckoutReads = asyncCheckoutFiles): InWorkerDaemon {
  daemon = startDaemon(isolated.env, { clock, checkoutFiles: files });
  return daemon;
}

// Give the workspace and the client's cwd different values so the case also
// detects sourcing display location from the config origin by mistake.
async function label(
  running: InWorkerDaemon,
  session: string,
  current: string,
  cwd = root,
): Promise<string> {
  const hook = hookData(session, cwd);
  return textOf(
    await frameRequest(running, {
      ...renderBody(session, cwd, { termCols: 300 }, [
        "cc-candybar",
        "--config-only",
        config,
      ]),
      hookData: {
        ...hook,
        workspace: { ...hook.workspace, current_dir: current },
      },
    }),
  );
}

// [LAW:behavior-not-structure] Each client submits one input. The clock
// controls the budget, and the observation stays held until both replies.
test.each(["display", "Git"])(
  "a slow %s probe leaves other polls live and cannot roll back a newer workspace",
  async (kind) => {
    writeConfig(["location", "change"]);
    const { main, linked } = linkedCheckout();
    const slow = directory("linked/slow");
    const other = directory("linked/other");
    const newer = directory("linked/newer");
    const gitDir = directory("linked/checkout");
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const hold = async () => {
      entered.resolve();
      await release.promise;
    };
    const running = start({
      ...asyncCheckoutFiles,
      async realpath(file) {
        if (kind === "display" && file === slow) await hold();
        return asyncCheckoutFiles.realpath(file);
      },
      async stat(file) {
        if (kind === "Git" && file === path.join(gitDir, ".git")) await hold();
        return asyncCheckoutFiles.stat(file);
      },
    });
    const send = (sid: string, current: string, cwd = linked) => {
      const socket = openedOn(running.connect());
      const input = renderBody(sid, cwd, { termCols: 300 }, [
        "cc-candybar",
        "--config-only",
        config,
      ]);
      const hook = input.hookData;
      socket.send({
        ...renderRequestOf({
          ...input,
          hookData: {
            ...hook,
            workspace: { ...hook.workspace, current_dir: current },
          },
        }),
        deadline: clock.now() + TOTAL_BUDGET_MS,
        encoding: "frame",
      });
      return async () => {
        await socket.waitFor(
          () => socket.received.length > 0,
          "one current frame",
        );
        const answer = socket.received[0]!;
        if (!answer.ok || !("frame" in answer))
          throw new Error(JSON.stringify(answer));
        return parseFrame(answer.frame);
      };
    };
    await label(running, "alpha", linked, linked);
    await label(running, "beta", linked, linked);
    const late = send("alpha", slow, kind === "Git" ? gitDir : linked);
    try {
      await testAnswer(entered.promise, "the slow checkout read");
      const frame = await send("beta", other)();
      expect(textOf(frame)).toContain(`${main}|linked|/other`);
      expect(linksOf(frame)).toContainEqual({
        text: "choose",
        url: "https://example.org/choose",
      });
      expect(textOf(await send("alpha", newer)())).toContain("|linked|/newer");
    } finally {
      release.resolve();
    }
    expect(textOf(await late())).toContain("|linked|/newer");
  },
);

test("a slow poll cannot change which session the next /clear continues", async () => {
  const slow = directory("first");
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const running = startDaemon(isolated.env, {
    clock,
    claudeProcessStart: () => "same-start",
    checkoutFiles: {
      ...asyncCheckoutFiles,
      async realpath(file) {
        if (file === slow) {
          entered.resolve();
          await release.promise;
        }
        return asyncCheckoutFiles.realpath(file);
      },
    },
  });
  daemon = running;
  const draw = (session: string, cwd: string) =>
    render(running, session, cwd, { parentPid: 7 }, [
      "cc-candybar",
      "--config-only",
      config,
    ]);
  const first = draw("first", slow);
  try {
    await testAnswer(entered.promise, "first session waiting on its workspace");
    await draw("second", root);
  } finally {
    release.resolve();
  }
  await first;
  await draw("third", root);
  const events = await loggedLines(
    isolated.env,
    (lines) => lines.filter((line) => line.includes("session new sid=third ")),
    (lines) => lines.length > 0,
    "the session created by /clear",
  );
  expect(events[0]).toContain("continues=second");
});

// [LAW:behavior-not-structure] Count actual filesystem observations at the
// daemon's adapter while real requests select their own workspace paths.
test("session requests share Git metadata by physical workspace, including aliases", async () => {
  const { main, linked } = linkedCheckout();
  const inside = directory("linked/sub/leaf");
  const alias = path.join(root, "alias");
  fs.symlinkSync(inside, alias);
  const stats: string[] = [];
  const realpaths: string[] = [];
  const metadata: string[] = [];
  const running = start({
    ...asyncCheckoutFiles,
    stat(file) {
      stats.push(file);
      return asyncCheckoutFiles.stat(file);
    },
    realpath(file) {
      realpaths.push(file);
      return asyncCheckoutFiles.realpath(file);
    },
    text(file) {
      metadata.push(file);
      return asyncCheckoutFiles.text(file);
    },
  });

  expect(await label(running, "first", inside)).toContain(
    `${main}|linked|/sub/leaf`,
  );
  const dotGit = path.join(linked, ".git");
  expect(stats.filter((file) => file === dotGit)).toHaveLength(1);
  expect(metadata.map((file) => path.basename(file))).toEqual([
    ".git",
    "commondir",
    "gitdir",
  ]);
  const coldStats = [...stats];
  const coldRealpaths = [...realpaths];

  expect(await label(running, "next", inside)).toContain(
    `${main}|linked|/sub/leaf`,
  );
  expect(await label(running, "alias", alias)).toContain(
    `${main}|linked|/sub/leaf`,
  );
  expect(stats).toEqual(coldStats);
  expect(realpaths).toEqual([...coldRealpaths, alias]);
  expect(metadata).toHaveLength(3);

  const other = directory("other");
  git(other, "init", "-q");
  expect(await label(running, "next", other)).toContain(`${other}||`);
  fs.unlinkSync(alias);
  fs.symlinkSync(other, alias);
  await clock.settle(CHECKOUT_FRESH_MS);
  expect(await label(running, "alias", alias)).toContain(`${other}||`);
});

test("an existing session sees git init after a cached absence expires", async () => {
  const plain = directory("plain");
  const running = start();
  expect(await label(running, "plain", plain)).toContain("no repo");
  git(plain, "init", "-q");
  await clock.settle(CHECKOUT_FRESH_MS);
  expect(await label(running, "plain", plain)).toContain(`${plain}||`);
});

test("a checked Git read error does not draw the no-repo state", async () => {
  const plain = directory("plain");
  const unreadable = directory("unreadable");
  const dotGit = path.join(unreadable, ".git");
  fs.symlinkSync(".git", dotGit);
  isolated.env.XDG_DATA_HOME = directory("data");
  const plugin = directory("data/cc-candybar/plugins/checkoutprobe");
  fs.writeFileSync(
    path.join(plugin, "plugin.json5"),
    JSON.stringify({
      data: { checkout: "marker.json" },
      segments: {
        status: { template: "{{ .plugins.checkoutprobe.data.label }}" },
      },
    }),
  );
  fs.writeFileSync(
    path.join(plain, "marker.json"),
    '{"label":"plain plugin data"}',
  );
  fs.writeFileSync(
    path.join(unreadable, "marker.json"),
    '{"label":"wrong plugin data"}',
  );
  writeConfig(["location", "plugins.checkoutprobe.status"]);
  const running = start();

  const withoutRepo = await label(running, "absent", plain, plain);
  expect(withoutRepo).toContain("no repo");
  expect(withoutRepo).toContain("plain plugin data");
  const failed = await label(running, "unreadable", unreadable, unreadable);
  expect(failed).toContain("location unknown");
  expect(failed).not.toContain("wrong plugin data");

  const [absence] = await renderLines(isolated.env, "absent");
  const [failure] = await renderLines(isolated.env, "unreadable");
  // A checkout that was located names no error, `-`, so a standing failure
  // is said once and its clearing is said too.
  expect(absence).toMatch(/ checkoutError=-( |$)/);
  expect(failure).toContain('checkoutError="ELOOP:');
  expect(failure).toContain(dotGit);
  await loggedLines(
    isolated.env,
    (lines) => lines.filter((line) => line.includes("config loaded")),
    (lines) =>
      lines.some(
        (line) =>
          line.includes("Checkout could not be read: ELOOP") &&
          line.includes(dotGit),
      ),
    "failed checkout discovery recorded without a cwd root",
  );
});

test("unreadable worktree proof does not ask for a second decision", async () => {
  const { main, linked } = linkedCheckout();
  const back = path.join(main, ".git", "worktrees", "linked", "gitdir");
  const pointer = fs.readFileSync(back, "utf8");
  answerRepo(main, "approved", isolated.env);
  fs.writeFileSync(
    path.join(linked, ".cc-candybar.json5"),
    JSON.stringify({
      segments: { repo: { template: "APPROVED PROJECT" } },
      root: { h: ["repo"] },
    }),
  );
  fs.unlinkSync(back);
  fs.symlinkSync("gitdir", back);

  const running = start();
  const draw = async () =>
    textOf(
      await frameRequest(
        running,
        renderBody(
          "worktree-read",
          linked,
          { termCols: 300 },
          configFlag(config),
        ),
      ),
    );
  const unread = await draw();
  expect(unread).toContain("location unknown");
  expect(unread).not.toContain("APPROVED PROJECT");
  const configLines = await loggedLines(
    isolated.env,
    (lines) => lines.filter((line) => line.includes("config loaded")),
    (lines) =>
      lines.some(
        (line) =>
          line.includes("Repository identity could not be read") &&
          line.includes(back),
      ),
    "unreadable worktree proof recorded instead of a new approval",
  );
  expect(configLines.join("\n")).toContain(`repo=unread:${linked}`);
  expect(configLines.join("\n")).not.toContain("repo=awaiting:");

  fs.unlinkSync(back);
  fs.writeFileSync(back, pointer);
  running.daemon.rediscover();
  expect(await draw()).toContain("APPROVED PROJECT");
});

// [LAW:parse-dont-validate] A checkout shown as linked a moment ago gives
// no permission to load a config after the checkout stopped being linked.
test("fresh config proof cannot borrow a cached worktree's repository approval", async () => {
  const { main, linked } = linkedCheckout();
  answerRepo(main, "approved", isolated.env);
  fs.writeFileSync(
    path.join(linked, ".cc-candybar.json5"),
    JSON.stringify({
      segments: { repo: { template: "APPROVED PROJECT" } },
      root: { h: ["repo"] },
    }),
  );
  const running = start();
  const draw = async () =>
    textOf(
      await frameRequest(
        running,
        renderBody("project", linked, { termCols: 300 }, configFlag(config)),
      ),
    );
  expect(await draw()).toContain("APPROVED PROJECT");

  fs.unlinkSync(path.join(linked, ".git"));
  // A separate Git directory keeps `.git` a file. Reading its stat again
  // cannot distinguish the new proof from the one previously held.
  git(linked, "init", "-q", "--separate-git-dir", path.join(root, "new-git"));
  running.daemon.rediscover();
  const result = await draw();
  expect(result).toContain(`${linked}||`);
  expect(result).not.toContain("APPROVED PROJECT");
});
