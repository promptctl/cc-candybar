import { ObserverServer } from "../../src/daemon/tmux-observer-hooks";
import type { AsyncLaunchOpts, LaunchResult } from "../../src/proc/launcher";
import { ObserverCommands } from "../helpers/observer-commands";
import { unscriptedLauncher } from "../helpers/scripted-launcher";

const token = "abcd".repeat(8);
const prefix = "ccb_observer_" + token;
const body = `run-shell -C "#{@${prefix}}"`;
const user = "set-option -g @user present";

function fixture(named: boolean) {
  const commands = new ObserverCommands("/test/obs");
  commands.named = named;
  const controller = new AbortController();
  const server = new ObserverServer(
    {
      ...unscriptedLauncher(),
      launch: async (o: AsyncLaunchOpts): Promise<LaunchResult> => {
        expect(o.bin).toBe("tmux");
        const reply = await commands.answer(
          {
            args: [...(o.args ?? [])],
            input: o.stdinInput?.toString() ?? "",
            pid: 100,
          },
          o.signal ?? controller.signal,
        );
        const stdout = reply.stdout ?? "";
        const stderr = reply.stderr ?? "";
        if (reply.code)
          return {
            ok: false,
            reason: "non-zero",
            exitCode: reply.code,
            signal: null,
            stdout,
            stderr,
          };
        return { ok: true, exitCode: 0, stdout, stderr };
      },
    },
    commands.socket,
    token,
    "71",
  );
  return { server, commands };
}

test.each([true, false])(
  "hook installation and retirement preserve user slots and inherited scopes (named slots %s)",
  async (named) => {
    const { commands, server } = fixture(named);
    await server.arm();
    const install = commands.inputs.find((s) =>
      s.includes("'set-option' '-qo'"),
    )!;
    const global = /'-g' 'pane-exited\[([^\]]+)\]'/.exec(install)?.[1];
    expect(global).toMatch(named ? /^ccb_observer_[a-f0-9]+_\d+$/ : /^\d+$/);
    const ownGlobal = `pane-exited[${global}]`;
    const pane = install
      .split("\n")
      .find((line) => line.includes("'-p' '-t' '%0' 'pane-exited["))!;
    expect(pane).toContain("#{==:#{pane_id},%0}");
    expect(pane).toContain(`#{!=:#{${ownGlobal}},#{@${prefix}_body}}`);
    expect(pane).not.toContain("'pane-exited[18]'");
    const action = commands.inputs.find((s) =>
      s.includes("'set-option' '-so'"),
    )!;
    expect(action).toContain("after-refresh-client");
    for (const flag of ["c", "C", "U", "D", "L", "R"])
      expect(action).toContain(`#{hook_flag_${flag}}`);
    expect(action).not.toContain("#{hook_flag_S}");
    // A direct or sourced edit can replace the prior slot. Renewal must
    // choose a different one; inherited peer and user bodies survive cleanup.
    commands.tables = [
      "S g",
      `${ownGlobal} ${user}`,
      "after-set-hook",
      "S gw",
      "S $0",
      "S @0",
      "S %0",
      `pane-exited[18] ${user}`,
      "",
    ].join("\n");
    await server.renew();
    const renewed = commands.inputs.at(-1)!;
    const newSlot = /'-g' '(pane-exited\[[^\]]+\])'/.exec(renewed)?.[1];
    expect(newSlot).toBeDefined();
    expect(newSlot).not.toBe(ownGlobal);
    commands.tables = [
      "S g",
      `${ownGlobal} ${user}`,
      `${newSlot} ${body}`,
      "S gw",
      "S $0",
      "S @0",
      "S %0",
      `pane-exited[18] ${user}`,
      'pane-exited[19] run-shell -C "#{@ccb_observer_peer}"',
      "",
    ].join("\n");
    await server.retire();
    const retirement = commands.inputs.at(-1)!;
    expect(retirement).toContain(`#{==:#{${newSlot}},#{@${prefix}_body}}`);
    expect(retirement).toContain(`'set-hook' '-u' '-g' '${newSlot}'`);
    expect(retirement).not.toContain(ownGlobal);
    expect(retirement).not.toMatch(/pane-exited\[(18|19)\]/);
    expect(commands.released).toBe(1);
  },
);

test("unread work returns from wait with no native signal", async () => {
  const { server, commands } = fixture(false);
  await server.arm();
  await server.wait(new AbortController().signal);
  expect(await server.pending()).toEqual({ dirty: true, renew: false });
  expect(await server.snapshot()).toBe(commands.rows);
  expect(await server.pending()).toEqual({ dirty: false, renew: false });
});

test("the installed hooks cover the pane, client and window changes that move a bar", async () => {
  const { commands, server } = fixture(true);
  const changes = [
    "client-attached",
    "client-detached",
    "client-resized",
    "client-session-changed",
    "window-linked",
    "window-unlinked",
    "after-break-pane",
    "after-join-pane",
    "pane-exited",
    "pane-died",
    "after-select-pane",
    "after-select-window",
    "after-resize-pane",
    "after-set-option",
    "after-set-hook",
    "after-refresh-client",
  ];
  commands.tables = [
    "S g",
    ...changes,
    "S gw",
    "S $0",
    "S @0",
    "S %0",
    "",
  ].join("\n");
  await server.arm();
  const installs = commands.inputs.at(-1)!;
  for (const event of changes) expect(installs).toContain(`'-g' '${event}[`);
});
