// Bundled with the static guide. The browser's terminal starts a fresh Claude
// Code process. An explicit transcript selects the read-only activity viewer.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { basename, extname, resolve } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { claudeConfigDir, detectClaudeConfigDir } from "../src/claude-settings";
import { claudeTodayTarget } from "../src/agents/claude-code";
import { TRANSCRIPT_LISTING } from "../src/daemon/cache/session-usage-store";
import { stat } from "../src/utils/transcript-fs";
import { diagnosticMessage } from "../src/utils/describe-value";
import { followTranscript, sendActivity } from "./claude-feed";
import { claudeTerminal } from "./claude-terminal";
import { connectorRoutes, type ConnectorMode } from "./terminal-wire";

declare const guideFiles: Record<string, string>;
const help = `Usage: node candybar-connect.cjs [session ID or path to a Claude Code .jsonl file]
With no argument, launch a fresh Claude Code session in the browser from this directory.
Give a session ID or transcript path to open the read-only activity viewer.`;

async function selectedTranscript(input: string): Promise<string> {
  if (input.endsWith(".jsonl")) {
    const file = resolve(input);
    if (!(await stat(file)).isFile()) throw new Error("Select a regular .jsonl file.");
    return file;
  }
  const root = claudeConfigDir(detectClaudeConfigDir(process.env, process.cwd()), homedir());
  const files = await claudeTodayTarget([root]).transcripts(TRANSCRIPT_LISTING);
  const hits = files.filter((file) => file.rawSessionId.startsWith(input));
  if (hits.length !== 1)
    throw new Error(`Found ${hits.length} sessions matching that ID. Pass a unique ID or .jsonl path.`);
  return hits[0]!.path;
}

function openBrowser(url: string) {
  const command = process.platform === "darwin" ? "open" : "xdg-open";
  // [LAW:locality-or-seam] Stopping the launcher only stops the local
  // session it owns. The desktop browser has its own process group.
  const browser = spawn(command, [url], { detached: true, stdio: "ignore" });
  const fallback = () => console.error("Could not open the browser automatically. Open the address above.");
  browser.once("error", fallback);
  browser.once("exit", (code) => {
    if (code !== 0) fallback();
  });
  browser.unref();
}

const types: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

function serve(mode: ConnectorMode, connect: (peer: WebSocket) => void, description: string) {
  const sockets = new WebSocketServer({ noServer: true });
  let host: string;
  const server = createServer((req, res) => {
    const route = req.url!.split("?")[0]!;
    const file = route === "/" ? "index.html" : route.slice(1);
    if (req.headers.host !== host || req.method !== "GET" || !Object.hasOwn(guideFiles, file)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": types[extname(file)] ?? "text/plain;charset=utf-8",
      "Content-Encoding": "gzip",
      "X-Candybar-Connector": mode,
    });
    res.end(Buffer.from(guideFiles[file]!, "base64"));
  });
  // [LAW:effects-at-boundaries] Only this copy of the guide can attach to
  // the loopback socket that carries local terminal or transcript activity.
  server.on("upgrade", (req, socket, head) => {
    if (req.headers.host !== host || req.headers.origin !== "http://" + host || req.url !== connectorRoutes[mode]) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    sockets.handleUpgrade(req, socket, head, (peer) => {
      peer.on("error", (error) => console.error(error.message));
      connect(peer);
    });
  });
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing loopback address");
    host = "127.0.0.1:" + address.port;
    const url = "http://" + host + "/?recipe=claude#demo";
    console.log(description + " · Ctrl+C to stop");
    console.log("Open " + url);
    if (mode === "terminal") openBrowser(url);
  });
  function stop(code: number) {
    process.exitCode = code;
    server.close();
    for (const peer of sockets.clients) peer.terminate();
  }
  process.once("SIGINT", () => stop(130));
  process.once("SIGTERM", () => stop(143));
  process.once("SIGHUP", () => stop(129));
}

async function start(input: string | undefined) {
  if (input === undefined) {
    const cwd = process.cwd();
    serve("terminal", claudeTerminal(cwd, process.env), `Claude Code in ${cwd}`);
    return;
  }
  const path = await selectedTranscript(input);
  serve("1", (peer) => {
    void followTranscript(path, {
      active: () => peer.readyState === peer.OPEN,
      publish: (packet) => sendActivity(peer, packet),
    }).catch(async (error) => {
      if (peer.readyState !== peer.OPEN) return;
      console.error(diagnosticMessage(error));
      await sendActivity(peer, {
        type: "error", message: "Cannot read the selected transcript. Check the connector terminal and reconnect.",
      }).catch(() => peer.terminate());
      peer.close(1011);
    });
  }, `Following ${basename(path)} · read-only`);
}

const args = process.argv.slice(2);
if (args[0] === "--help") console.log(help);
else if (args.length > 1) {
  console.error(help);
  process.exitCode = 1;
} else
  void start(args[0]).catch((error) => {
    console.error(diagnosticMessage(error));
    process.exitCode = 1;
  });
