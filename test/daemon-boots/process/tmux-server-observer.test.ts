import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { ObserverCommands } from "../../helpers/observer-commands";
import { tmuxCommandPeer } from "../../helpers/tmux-command-peer";
import { atTestEnd, testDir } from "../../helpers/test-end";
import { until } from "../../../scripts/lib/until";

async function setup() {
  const dir = testDir("ccb-ob-");
  const commands = new ObserverCommands(path.join(dir, "tmux.sock"));
  let installedHook = "";
  const peer = await tmuxCommandPeer(dir, (call, signal) => {
    // Commit the requested global slot before answering, as a server does
    // when its client dies between installing a hook and receiving the reply.
    const slot =
      /'set-option' '-qo' '-g' '(pane-exited\[[^\]]+\])' '([^']+)'/.exec(
        call.input,
      );
    if (slot && !installedHook) {
      installedHook = slot[1]!;
      commands.tables = commands.tables.replace(
        "pane-exited\n",
        `${installedHook} ${slot[2]}\npane-exited[42] user\n`,
      );
    }
    if (call.input.includes("'wait-for' '-U'")) {
      expect(installedHook).not.toBe("");
      expect(call.input).toContain(`'set-hook' '-u' '-g' '${installedHook}'`);
      expect(call.input).toContain(
        `#{==:#{${installedHook}},#{@ccb_observer_${commands.token}_body}}`,
      );
      expect(call.input).not.toContain("pane-exited[42]");
    }
    return commands.answer(call, signal);
  });
  const guardian = path.join(dir, "guardian");
  const pidFile = path.join(dir, "pid");
  writeFileSync(
    guardian,
    '#!/bin/sh\necho "$$" > "$GUARDIAN_PID_FILE"\nexec "$GUARDIAN_NODE" "$@"\n',
    { mode: 0o700 },
  );
  const seen: string[] = [];
  const lost: string[] = [];
  const start = () => {
    const host = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        path.resolve("test/fixtures/tmux-observer-host.ts"),
        commands.socket,
        path.resolve("dist/index.mjs"),
        dir,
        guardian,
      ],
      {
        env: {
          ...process.env,
          PATH: peer.path,
          GUARDIAN_PID_FILE: pidFile,
          GUARDIAN_NODE: process.execPath,
        },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    let diagnostics = "";
    host.stderr.on("data", (part) => (diagnostics += part));
    createInterface({ input: host.stdout }).on("line", (line) => {
      const [kind, body] = JSON.parse(line);
      (kind === "snapshot" ? seen : lost).push(body);
    });
    const closed = once(host, "close");
    atTestEnd("the observer host", async () => {
      host.stdin.end();
      await closed;
    });
    const wait = (condition: () => boolean, what: string) =>
      until(
        condition,
        () =>
          what +
          "; " +
          JSON.stringify({
            lost,
            diagnostics,
            calls: commands.calls.slice(-2),
          }),
        10000,
      );
    return {
      host,
      closed,
      wait,
      guardian: () => Number(readFileSync(pidFile, "utf8")),
    };
  };
  return { commands, start, seen, lost };
}

test("a change during a snapshot discards the old rows and publishes current metadata", async () => {
  const { commands, start, seen, lost } = await setup();
  const { wait, host } = start();
  await wait(
    () => seen.length === 1 && !!commands.waiter,
    "initial snapshot and idle waiter",
  );
  const reading = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  commands.afterSnapshot = () => {
    reading.resolve();
    return release.promise;
  };
  commands.change("B 71\nL stale\nE 71\n");
  await reading.promise;
  const current =
    "B 71\nP %3 $1 1 1 1 1 1 321 /dev/pts/1\nL resized\nK panned\nE 71\n";
  commands.change(current, true);
  release.resolve();
  await wait(
    () => seen.includes(current) && !!commands.waiter,
    "fresh snapshot after scope change",
  );
  expect(seen.some((raw) => raw.includes("stale"))).toBe(false);
  expect(commands.installed).toBeGreaterThan(1);
  expect(lost).toEqual([]);
  host.stdin.end();
  await wait(
    () => commands.released === 1,
    "guardian retires on orderly host closure",
  );
});

test.each([
  "host",
  "guardian",
  "guardian before first snapshot",
  "waiter",
] as const)("%s death releases the observer registration", async (victim) => {
  const { commands, start, seen, lost } = await setup();
  const held = Promise.withResolvers<void>();
  if (victim === "guardian before first snapshot")
    commands.afterInstall = () => held.promise;
  const { host, wait, guardian } = start();
  try {
    await wait(
      () =>
        victim === "guardian before first snapshot"
          ? commands.installed === 1
          : seen.length === 1 && !!commands.waiter,
      "registration before process death",
    );
    if (victim === "host") host.kill("SIGKILL");
    else
      process.kill(
        victim === "waiter" ? commands.waiter!.pid : guardian(),
        "SIGKILL",
      );
    await wait(
      () => commands.released === 1,
      "the surviving peer retired the interrupted registration",
    );
    if (victim !== "host")
      await wait(() => lost.length === 1, "loss reached the live host");
    if (victim === "guardian before first snapshot") expect(seen).toEqual([]);
  } finally {
    held.resolve();
  }
});

test("a replaced server ends observation before any mutation of its hooks", async () => {
  const { commands, start, seen, lost } = await setup();
  const { wait } = start();
  await wait(
    () => seen.length === 1 && !!commands.waiter,
    "first server observed",
  );
  commands.generation = 72;
  commands.change("B 72\nE 72\n");
  await wait(() => lost.length === 1, "generation change closes the observer");
  expect(lost[0]).toContain("generation changed");
  expect(commands.released).toBe(0);
  expect(seen).toHaveLength(1);
});
