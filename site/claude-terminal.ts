import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { homedir } from "node:os";
import type { WebSocket } from "ws";
import { CLAUDE_CODE_AGENT } from "../src/agents/claude-code";
import { bornCommand } from "../src/agents/launch";
import { claudeConfigDir, detectClaudeConfigDir } from "../src/claude-settings";
import { claudeProcessIdentity } from "../src/daemon/claude-process";
import { FRESH_AGENT_UNSET } from "../src/daemon/fresh-agent";
import { executableOn, regularFileWith } from "../src/path-search";
import { overlaid } from "../src/proc/launcher";
import { TMUX_ENV } from "../src/tmux-hint";
import { diagnosticMessage } from "../src/utils/describe-value";
import { followLaunchedClaude } from "./claude-feed";
import { loadPty } from "./native-pty";
import { terminalRequest, type TerminalPacket } from "./terminal-wire";

export function claudeTerminal(cwd: string, inherited: NodeJS.ProcessEnv): (peer: WebSocket) => void {
  const launch = CLAUDE_CODE_AGENT.launch;
  const program = executableOn(launch.program, inherited.PATH, file => regularFileWith(file, constants.X_OK));
  if (!program) throw new Error("Claude Code was not found on PATH. Install Claude Code or add `claude` to PATH, then run the download again.");
  const home = homedir();
  const dataDir = detectClaudeConfigDir(inherited, cwd);
  const configDir = claudeConfigDir(dataDir, home);
  const recordDir = CLAUDE_CODE_AGENT.processRecordDir(dataDir, home);
  // [LAW:one-source-of-truth] Geometry and pane identity come from the
  // browser terminal. The invoking shell can have a different terminal.
  const unset = [...FRESH_AGENT_UNSET, "COLUMNS", "LINES", TMUX_ENV.socket, TMUX_ENV.pane];
  const pty = loadPty();

  return (peer) => {
    function send(packet: TerminalPacket) {
      if (peer.readyState === peer.OPEN) peer.send(JSON.stringify(packet));
    }
    function fail(error: unknown) {
      const message = diagnosticMessage(error);
      console.error(message);
      send({ type: "terminal-error", message });
      peer.close(1011);
    }

    // [LAW:no-ambient-temporal-coupling] The browser owns geometry. Its
    // first measurement opens the PTY before any terminal input can arrive.
    peer.once("message", (raw) => {
      try {
        const size = terminalRequest(raw.toString());
        if (size.type !== "resize") throw new Error("The Claude terminal needs its initial size.");
        const { command, session } = bornCommand(CLAUDE_CODE_AGENT, { projectDir: cwd, addedDirs: [] }, dataDir, randomUUID());
        if (session.kind !== "known") throw new Error("Claude Code did not assign the new conversation an ID.");
        const env = overlaid(inherited, [...unset.map(name => [name, null] as const), ...command.env]);
        const child = pty.spawn(program, [...command.args], {
          name: "xterm-256color", cwd: command.dir, env, cols: size.cols, rows: size.rows,
        });
        child.onData(text => send({ type: "output", text }));

        // [LAW:locality-or-seam] The socket owns the child it started. A
        // dropped tab hangs up that terminal, with a bound on ignored hangups.
        let forceStop: ReturnType<typeof setTimeout> | undefined;
        function stop() {
          child.kill("SIGHUP");
          forceStop = setTimeout(() => child.kill("SIGKILL"), 1_000).unref();
        }
        peer.once("close", stop);
        child.onExit(({ exitCode, signal }) => {
          peer.off("close", stop);
          clearTimeout(forceStop);
          send({ type: "exit", code: exitCode, ...(signal ? { signal } : {}) });
          peer.close();
        });
        peer.on("message", (message) => {
          if (peer.readyState !== peer.OPEN) return;
          try {
            const request = terminalRequest(message.toString());
            if (request.type === "input") child.write(request.text);
            else child.resize(request.cols, request.rows);
          } catch (error) {
            fail(error);
          }
        });
        send({ type: "ready" });

        const identity = () => recordDir === null ? null : claudeProcessIdentity(recordDir, child.pid);
        void followLaunchedClaude(configDir, session.of(child.pid), identity, peer).catch((error) => {
          if (peer.readyState !== peer.OPEN) return;
          console.error(diagnosticMessage(error));
          send({ type: "error", message: "Candybar could not read this conversation's activity." });
        });
      } catch (error) {
        fail(error);
      }
    });
  };
}
