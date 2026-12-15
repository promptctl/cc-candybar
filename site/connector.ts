// Bundled with the static guide. The operator selects one file in the
// terminal. A browser cannot enumerate transcripts or change the selection.
import { createServer } from "node:http";
import { homedir } from "node:os";
import { basename, dirname, extname, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocketServer, type WebSocket } from "ws";
import { claudeConfigDir, detectClaudeConfigDir } from "../src/claude-settings";
import { claudeTodayTarget } from "../src/agents/claude-code";
import { TRANSCRIPT_LISTING } from "../src/daemon/cache/session-usage-store";
import { stat, statVersion, TranscriptWindows, type Stamp } from "../src/utils/transcript-fs";
import { CLAUDE_TRANSCRIPT_FORMAT } from "../src/utils/transcript-line";
import { inProcessParser } from "../src/utils/transcript-parser";
import { diagnosticMessage } from "../src/utils/describe-value";
import { project, type Packet } from "./activity";

declare const guideFiles: Record<string, string>;
const help = `Usage: node candybar-connect.cjs [session ID or path to a Claude Code .jsonl file]
With no argument, pick a recent session. No Claude settings are changed.`;

async function choose(input?: string): Promise<string> {
  if (input?.endsWith(".jsonl")) {
    const file = resolve(input);
    if (!(await stat(file)).isFile()) throw new Error("Select a regular .jsonl file.");
    return file;
  }
  const root = claudeConfigDir(detectClaudeConfigDir(process.env, process.cwd()), homedir());
  const files = await claudeTodayTarget([root]).transcripts(TRANSCRIPT_LISTING);
  if (input) {
    const hits = files.filter((file) => file.rawSessionId.startsWith(input));
    if (hits.length !== 1)
      throw new Error(`Found ${hits.length} sessions matching that ID. Pass a unique ID or .jsonl path.`);
    return hits[0]!.path;
  }
  if (!files.length)
    throw new Error(
      `No transcripts found under ${root}/projects. Start Claude Code or specify a .jsonl file.`,
    );
  if (!process.stdin.isTTY) throw new Error(help);
  const recent = [];
  for (const file of files) {
    try {
      recent.push({ ...file, time: (await stat(file.path)).mtimeMs });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  const choices = recent.sort((a, b) => b.time - a.time).slice(0, 10);
  for (const [i, f] of choices.entries()) {
    console.log(
      `${i + 1}. ${new Date(f.time).toLocaleString()}   ${basename(dirname(f.path))}   ${f.rawSessionId}`,
    );
  }
  const menu = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const selected = choices[Number(await menu.question("Follow session number › ")) - 1];
    if (!selected) throw new Error("Select one of the listed sessions.");
    return selected.path;
  } finally {
    menu.close();
  }
}

function send(peer: WebSocket, message: Packet) {
  return new Promise<void>((ok, fail) =>
    peer.send(JSON.stringify(message), (err) => (err ? fail(err) : ok())),
  );
}

// [LAW:no-ambient-temporal-coupling] One cursor per reader. The next window
// waits for the previous send, including during a cold read or compaction.
async function follow(path: string, peer: WebSocket) {
  const windows = new TranscriptWindows(inProcessParser());
  let cursor: { offset: number; ino: number } | undefined;
  let seen: Stamp | undefined;
  while (peer.readyState === peer.OPEN) {
    if (seen && statVersion(path) === seen) {
      await sleep(400);
      continue;
    }
    const read = await windows.read({ path, format: CLAUDE_TRANSCRIPT_FORMAT }, cursor, undefined);
    if (peer.readyState !== peer.OPEN) return;
    if (read.kind !== "ok") {
      if (read.kind === "failed") console.error(read.reason);
      await send(peer, {
        type: "error",
        message: "Cannot read the selected transcript. Check the connector terminal and reconnect.",
      });
      peer.close(1011);
      return;
    }
    const page = read.value;
    const events = project(page.entries);
    const reset = !cursor || page.reset;
    if (reset || events.length || page.dropped) {
      await send(peer, { type: "events", reset, events, skipped: page.dropped?.lines ?? 0 });
    }
    cursor = { offset: page.start + page.bytes, ino: page.ino };
    seen = page.atEnd ? page.stamp : undefined;
  }
}

const types: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

function serve(path: string) {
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
      "X-Candybar-Connector": "1",
    });
    res.end(Buffer.from(guideFiles[file]!, "base64"));
  });
  // [LAW:effects-at-boundaries] Unrelated sites can open sockets to loopback.
  // Only this copy of the guide can subscribe to the selected activity.
  server.on("upgrade", (req, socket, head) => {
    if (req.headers.host !== host || req.headers.origin !== "http://" + host || req.url !== "/activity") {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    sockets.handleUpgrade(req, socket, head, (peer) => {
      peer.on("error", (err) => console.error(err.message));
      void follow(path, peer).catch((error) => {
        console.error(diagnosticMessage(error));
        peer.terminate();
      });
    });
  });
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing loopback address");
    host = "127.0.0.1:" + address.port;
    console.log("Following", basename(path), "· read-only · Ctrl+C to stop");
    console.log("Open http://" + host + "/?recipe=claude#demo");
  });
}

const args = process.argv.slice(2);
if (args[0] === "--help") console.log(help);
else if (args.length > 1) {
  console.error(help);
  process.exitCode = 1;
} else
  void choose(args[0])
    .then(serve)
    .catch((error) => {
      console.error(diagnosticMessage(error));
      process.exitCode = 1;
    });
