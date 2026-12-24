// [LAW:verifiable-goals] `cc-candybar ssh-config` against a real daemon: the
// stanza forwards the socket that daemon serves, to the name its key's links
// carry, whatever shell the stanza was asked for from. The command and a
// daemon of its own, both from source, in an isolated environment.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { sourceCommand } from "../../../scripts/lib/daemon/process";
import { linkKeyId } from "../../../src/click/link-signer";
import { linkKeyFile, linkKeyFromFile } from "../../../src/daemon/link-key";
import {
  prepareIsolatedDaemonEnv,
  spawnDaemonWithEnv,
} from "../../helpers/spawn-isolated-daemon";

const exec = promisify(execFile);
const [NODE, ...SSH_CONFIG] = sourceCommand("ssh-config", "devbox");

jest.setTimeout(30_000);

test("the stanza names the daemon's own socket and the id its key's links carry", async () => {
  const isolated = prepareIsolatedDaemonEnv("ccb-ssh-config");
  await spawnDaemonWithEnv(isolated.env);
  const { stdout } = await exec(NODE, SSH_CONFIG, {
    env: isolated.env,
    timeout: 10_000,
  });
  // The daemon made its key when asked for the id.
  const key = linkKeyFromFile(linkKeyFile(isolated.stateDir))();
  if (key.kind !== "ok") throw new Error(key.reason);
  expect(stdout).toContain("Host devbox\n");
  expect(stdout).toContain(
    `  LocalForward %d/.cc-candybar/remote/${linkKeyId(key.value)}.%n.sock ${isolated.sockPath}\n`,
  );
});

test("with no daemon to ask, it says so and prints no stanza", async () => {
  const isolated = prepareIsolatedDaemonEnv("ccb-ssh-config-none");
  await expect(
    exec(NODE, SSH_CONFIG, {
      env: isolated.env,
      timeout: 10_000,
    }),
  ).rejects.toMatchObject({
    code: 1,
    stdout: "",
    stderr: expect.stringContaining(
      `no daemon answered on ${isolated.sockPath}`,
    ),
  });
});
