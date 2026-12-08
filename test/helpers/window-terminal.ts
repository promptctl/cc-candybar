import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { atTestEnd, eventually } from "./test-end";
import { TEST_ENV, tmuxReport } from "./session-environment";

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
  const attach = async () => {
    const client = spawn(
      "python3",
      ["test/fixtures/attached-terminal.py", socket, name],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    client.stderr.on("data", (chunk) => (terminalError += chunk));
    atTestEnd("the private attached terminal client", () => client.kill());
    await eventually(
      () => {
        if (client.exitCode !== null || client.signalCode !== null)
          throw new Error("private terminal exited: " + terminalError);
        return (
          tty("list-clients", "-F", "#{client_width} #{client_height}") ===
          "146 36"
        );
      },
      () => "private terminal attachment",
    );
  };
  await attach();
  const detach = async () => {
    tty("detach-client", "-s", "=" + name);
    await eventually(
      () => tty("list-clients") === "",
      "the private client to detach",
    );
  };
  const pane = match[2]!;
  const hints = tmuxReport(
    { socket, server: Number(match[1]), pane, truecolor: "1" },
    { ...environment, CC_CANDYBAR_NAME: name },
  );
  return { tty, pane, hints, attach, detach, error: () => terminalError };
}
