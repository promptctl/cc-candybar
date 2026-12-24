import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import {
  SOURCE_SCRIPT,
  sourceCommand,
} from "../../../scripts/lib/daemon/process";
import { linksOf } from "../../../src/click/read";
import { textOf } from "../../../src/render/frame";
import { click, frameRequest, hookData } from "../../helpers/daemon-e2e";
import {
  prepareIsolatedDaemonEnv,
  spawnDaemonWithEnv,
} from "../../helpers/spawn-isolated-daemon";
import { eventually, testDir } from "../../helpers/test-end";

// Each case starts a real daemon, its renderers and about ten CLI runs, every
// one a cold start from source: CI takes past the suite's 30 s.
jest.setTimeout(60_000);

const exec = promisify(execFile);
const VARIABLE = "CCB_CAPTURE_TEST_INPUT";
const ENV_VALUE = "prefix-TEST-ONLY-OUTPUT";
const DERIVED = "TEST-ONLY-OUTPUT";
const CLIPPED_VALUE = `\${${VARIABLE}#prefix-}`;
const ENVIRONMENT_REFUSAL =
  /command returned data after receiving a session environment/;

async function hostOf() {
  const isolated = prepareIsolatedDaemonEnv("ccb-record-env");
  const dir = testDir("ccb-record-env-");
  await spawnDaemonWithEnv(isolated.env);
  const command = (...args: string[]) => {
    const [bin, ...argv] = sourceCommand(...args);
    return exec(bin, argv, {
      cwd: dir,
      env: isolated.env,
      timeout: 10_000,
    });
  };
  const draw = (name: string, file: string, env: Record<string, string>) =>
    frameRequest(isolated.sockPath, {
      cwd: dir,
      hookData: hookData(`capture-${name}`, dir),
      args: ["cc-candybar", "--config-only", file],
      client: { kind: "node", bundle: SOURCE_SCRIPT, source: null },
      env: { CC_CANDYBAR_NAME: name, ...env },
    });
  const open = async (name: string, label = name): Promise<string> => {
    const file = path.join(dir, `${label}.jsonl`);
    await command("record", "start", file, "--renderer", name);
    return file;
  };
  const stop = (name: string) => command("record", "stop", "--renderer", name);
  const refused = async (
    name: string,
    file: string,
    reason = ENVIRONMENT_REFUSAL,
  ) => {
    await expect(stop(name)).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringMatching(reason),
    });
    expect(
      fs.readdirSync(dir).some((item) => item.startsWith(path.basename(file))),
    ).toBe(false);
  };
  return {
    dir,
    socket: isolated.sockPath,
    command,
    draw,
    open,
    stop,
    refused,
    logged: (value: string) =>
      fs
        .readFileSync(path.join(isolated.stateDir, "daemon.log"), "utf8")
        .includes(value),
    config(name: string, document: object): string {
      const file = path.join(dir, `${name}.json5`);
      fs.writeFileSync(file, JSON.stringify(document));
      return file;
    },
  };
}

const source = (command: string) => ({
  variables: {
    observed: {
      kind: "shell",
      command,
      env: [VARIABLE],
      cache: { never: true },
    },
  },
  segments: { observation: { template: "source={{ .observed }}" } },
  root: { h: ["observation"] },
});

const failure = (command: string) => ({
  actions: { action: { run: ["/bin/sh", "-c", command] } },
  segments: { action: { template: '{{ action "action" "FAIL" }}' } },
  root: { h: ["action"] },
});

const failAfterReadingEnvironment = `printf '%s' "${CLIPPED_VALUE}" >&2; exit 7`;

test("the running host refuses shell stdout and stderr derived from an environment it supplied", async () => {
  const host = await hostOf();
  const safe = host.config("absent", source("printf 'exposed no environment'"));
  const saved = await host.open("absent");
  // The source's first run may still be on its way when the bar draws.
  await eventually(
    async () =>
      textOf(await host.draw("absent", safe, {})).includes(
        "exposed no environment",
      ),
    "the source's first run reaching the bar",
  );
  await host.stop("absent");
  expect((await host.command("replay", saved)).stdout).toContain("Verified");

  const successful = host.config(
    "stdout",
    source(`printf '%s' "${CLIPPED_VALUE}"`),
  );
  const stdoutCapture = await host.open("stdout");
  expect(
    textOf(await host.draw("stdout", successful, { [VARIABLE]: ENV_VALUE })),
  ).toContain(`source=${DERIVED}`);
  await host.refused("stdout", stdoutCapture);
  // The live host still holds the last successful run when a replacement starts.
  const restarted = await host.open("stdout", "restarted-stdout");
  expect(
    textOf(await host.draw("stdout", successful, { [VARIABLE]: ENV_VALUE })),
  ).toContain(`source=${DERIVED}`);
  await host.refused("stdout", restarted);

  const failed = host.config(
    "stderr",
    source(`printf 'source-stderr:%s' "${CLIPPED_VALUE}" >&2; exit 7`),
  );
  const stderrCapture = await host.open("stderr");
  expect(
    textOf(await host.draw("stderr", failed, { [VARIABLE]: ENV_VALUE })),
  ).toContain("source=");
  await eventually(
    () => host.logged(`source-stderr:${DERIVED}`),
    "the shell source's live failure",
  );
  await host.draw("stderr", failed, { [VARIABLE]: ENV_VALUE });
  await host.refused("stderr", stderrCapture);
});

test("failed action stderr is refused live, after persistence, and after a renderer replacement", async () => {
  const host = await hostOf();
  const name = "action";
  const config = host.config(name, failure(failAfterReadingEnvironment));
  const env = { [VARIABLE]: ENV_VALUE };
  const startClick = async (renderer: string, file: string) => {
    const drawn = await host.draw(renderer, file, env);
    const action = linksOf(drawn).find(({ text }) => text === "FAIL");
    if (action === undefined)
      throw new Error("the statusline drew no run target");
    await click(host.socket, action.url);
  };
  const live = await host.open(name);
  await startClick(name, config);
  await eventually(
    async () => textOf(await host.draw(name, config, env)).includes("⚠"),
    "the failed action reaching the live renderer",
  );
  await host.refused(name, live);
  const loaded = await host.open(name, "saved-click-error");
  await host.draw(name, config, env);
  await host.refused(
    name,
    loaded,
    /saved state contains values of unknown origin/,
  );

  const fifo = path.join(host.dir, "let-action-finish");
  await exec("/usr/bin/mkfifo", [fifo], { timeout: 2_000 });
  const started = path.join(host.dir, "action-running");
  const script = `/usr/bin/touch '${started}'; read value < '${fifo}'; ${failAfterReadingEnvironment}`;
  const delayed = host.config("outlived", failure(script));
  await startClick("outlived", delayed);
  await eventually(
    () => fs.existsSync(started),
    "the original worker's action reaching its barrier",
  );
  const replacement = await host.open("outlived");
  await host.draw("outlived", delayed, env);
  await eventually(() => {
    let fd: number;
    try {
      fd = fs.openSync(fifo, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENXIO") return false;
      throw error;
    }
    try {
      fs.writeFileSync(fd, "continue\n");
    } finally {
      fs.closeSync(fd);
    }
    return true;
  }, "the original action still waiting on its barrier");
  await eventually(
    async () => textOf(await host.draw("outlived", delayed, env)).includes("⚠"),
    "the orphaned action failure on the replacement's statusline",
  );
  await host.refused("outlived", replacement);
});
