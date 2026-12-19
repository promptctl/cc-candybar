import { writeFileSync } from "node:fs";
import { composeBar } from "../../src/render/frame";
import { markStatusline } from "../../src/render/printed-statusline";
import path from "node:path";
import type { Writable } from "node:stream";
import { execFileSync, spawn } from "node:child_process";
import { atTestEnd, eventually } from "./test-end";
import { TEST_ENV, inPane, type ReportedHints } from "./session-environment";

export async function windowTerminal(
  root: string,
  name: string,
  environment = TEST_ENV,
) {
  const socket = path.join(root, "tty");
  const tty = (...args: string[]) =>
    execFileSync("tmux", ["-S", socket, ...args], {
      encoding: "utf8",
    }).trim();
  const info = tty(
    "-f",
    "/dev/null",
    "new-session",
    "-d",
    "-s",
    name,
    "-x",
    "146",
    "-y",
    "36",
    "-P",
    "-F",
    "#{pid} #{pane_id}",
    "sleep 900",
  );
  atTestEnd("the private test terminal", () =>
    tty("kill-session", "-t", "=" + name),
  );
  const match = /^(\d+) (%\d+)$/.exec(info);
  if (!match) throw new Error("invalid private tmux session: " + info);
  let terminalError = "";
  let control: Writable | undefined;
  let width = 146,
    height = 36;
  // The daemon watches the server through a control-mode client of its own,
  // so the terminal is the one client that is not in control mode.
  const terminals = (format: string) =>
    tty("list-clients", "-f", "#{!=:#{client_control_mode},1}", "-F", format);
  // [LAW:verifiable-goals] This private pane stands in for Claude. Its
  // printed rows decide where the panel may sit, including after a resize.
  const printStatusline = (output: string) => {
    const [ttyName, count] = tty(
      "display-message",
      "-p",
      "-t",
      match[2]!,
      "#{pane_tty} #{pane_height}",
    ).split(" ");
    const start = Number(count) - output.trimEnd().split("\n").length;
    writeFileSync(ttyName!, "\x1b[2J\x1b[" + start + ";1H" + output + "  hint");
  };
  const paintFooter = (rows = 1) => {
    const labels = Array.from(
      { length: rows },
      (_, i) => "🍫  fixture " + (i + 1),
    );
    const bar = markStatusline(
      {
        depth: "none",
        rows: labels.map((text) => ({ kind: "bar", runs: [{ text }] })),
        nextChange: Infinity,
        motion: "still",
        pending: [],
      },
      "poll",
    );
    printStatusline(composeBar(bar));
  };
  const sized = () =>
    terminals("#{client_width} #{client_height}") === width + " " + height;
  const attach = async () => {
    const client = spawn(
      "python3",
      [
        "test/fixtures/attached-terminal.py",
        socket,
        name,
        String(width),
        String(height),
      ],
      { stdio: ["pipe", "ignore", "pipe"] },
    );
    control = client.stdin;
    control.on("error", (error) => {
      terminalError += error.message;
    });
    client.stderr.on("data", (chunk) => (terminalError += chunk));
    atTestEnd("the private attached terminal client", () => client.kill());
    await eventually(
      () => {
        if (client.exitCode !== null || client.signalCode !== null)
          throw new Error("private terminal exited: " + terminalError);
        return sized();
      },
      () => "private terminal attachment",
    );
    paintFooter();
  };
  await attach();
  const resize = async (columns: number, rows: number) => {
    if (!control) throw Error("Cannot resize a detached test terminal");
    width = columns;
    height = rows;
    control.write(columns + " " + rows + "\n");
    await eventually(
      sized,
      () =>
        "tmux client to report " +
        columns +
        " by " +
        rows +
        " " +
        terminalError,
    );
    paintFooter();
  };
  const detach = async () => {
    control = undefined;
    tty("detach-client", "-s", "=" + name);
    await eventually(
      () => terminals("#{client_name}") === "",
      "the private client to detach",
    );
  };
  const pane = match[2]!;
  // The environment a client in this pane reports: the host takes the pane,
  // server included, only from it, as inPane states for a stated pane.
  const hints: ReportedHints = {
    env: inPane(
      { socket, server: Number(match[1]), pane, truecolor: "1" },
      { ...environment, CC_CANDYBAR_NAME: name },
    ),
  };
  return {
    tty,
    paintFooter,
    printStatusline,
    pane,
    hints,
    attach,
    detach,
    resize,
    error: () => terminalError,
  };
}
