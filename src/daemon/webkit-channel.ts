import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { windowHelper } from "../install/window-runtime.js";
import {
  encodeWindow,
  windowMessageOf,
  type PanelAttachment,
} from "../bar-window/panel-protocol.js";
import { lineSplitter } from "../renderer-interface/wire.js";
import {
  INHERIT_FROM_OWNER,
  type Channel,
  type ChannelOpts,
  type LaunchResult,
  type Launcher,
} from "../proc/launcher.js";

export interface WindowChannel extends Channel {
  panels(sessions: readonly string[]): void;
}
interface LaunchPeer {
  launcher: Pick<Launcher, "launchChannel">;
  entry: string;
  cwd: string;
  signal: AbortSignal;
  heard: ChannelOpts["heard"];
  observed(message: string): void;
}
const failure = (error: unknown): LaunchResult => ({
  ok: false,
  reason: "spawn-error",
  error: "WebKit renderer: " + String(error),
  stdout: "",
  stderr: "",
  exitCode: null,
  signal: null,
});

// [LAW:effects-at-boundaries] Stdio is the native control channel. The
// supervisor sees the same ordered renderer byte stream it sees for Node.
export function webkitChannel(options: LaunchPeer): WindowChannel {
  const generation = randomUUID();
  const terminate = new AbortController();
  let resolve!: (result: LaunchResult) => void;
  const ended = new Promise<LaunchResult>((done) => {
    resolve = done;
  });
  let peer: Channel | undefined;
  let connection: net.Socket | undefined;
  let server: net.Server | undefined;
  let directory: string | undefined;
  let finished = false;
  let closing = false;
  let ready = false;
  let outgoing = "";
  let desired: readonly string[] = [];
  const attachments = new Map<string, string>();
  const heights = new Map<string, number>();
  let why: LaunchResult | undefined;

  function finish(result: LaunchResult) {
    if (finished) return;
    finished = true;
    options.signal.removeEventListener("abort", abort);
    connection?.destroy();
    const remove = () => {
      if (directory) fs.rmSync(directory, { force: true, recursive: true });
    };
    if (server?.listening) server.close(remove);
    else remove();
    resolve(why ?? result);
  }
  function stop() {
    closing = true;
    // The EOF retires this generation's panels and owner. The supervisor's
    // launch signal also reaches a peer that will not respond to its stdin.
    peer?.end();
    connection?.end();
    if (!peer) finish(failure("renderer stopped before attachment"));
  }
  function abort() {
    stop();
    terminate.abort();
  }
  function fail(error: unknown) {
    if (finished || closing) return;
    why = failure(error);
    abort();
  }
  const control = (message: PanelAttachment) =>
    peer?.write(encodeWindow(message));
  function reconcile() {
    if (!ready || closing) return;
    const selected = new Set(desired);
    for (const [session, attachment] of attachments) {
      if (selected.has(session)) continue;
      attachments.delete(session);
      heights.delete(session);
      control({ kind: "detachPanel", generation, session, attachment });
    }
    for (const session of selected) {
      if (attachments.has(session)) continue;
      const attachment = randomUUID();
      attachments.set(session, attachment);
      control({ kind: "attachPanel", generation, session, attachment });
    }
  }
  const events = lineSplitter((line) => {
    try {
      const event = windowMessageOf(
        JSON.parse(line),
        [
          "engineReady",
          "unavailable",
          "contentHeight",
          "attachedPress",
          "attachedHover",
          "attachedPresented",
          "panelDetached",
        ],
        "WebKit control event",
      );
      if (event.kind === "unavailable") {
        fail(event.reason);
        return;
      }
      if (event.generation !== generation) return;
      if (event.kind === "engineReady") {
        ready = true;
        reconcile();
      } else if (
        event.kind === "contentHeight" &&
        attachments.get(event.session) === event.attachment &&
        heights.get(event.session) !== event.rows
      ) {
        heights.set(event.session, event.rows);
        options.observed(
          `panel sid=${JSON.stringify(event.session)} content rows=${event.rows}`,
        );
      } else if (event.kind === "panelDetached") {
        options.observed(`panel sid=${JSON.stringify(event.session)} detached`);
      }
    } catch (error) {
      fail(error);
    }
  });
  try {
    if (process.platform !== "darwin")
      throw new Error("requires a macOS GUI session");
    const helper = windowHelper(options.entry);
    const page = path.join(
      path.dirname(options.entry),
      "bar-window",
      "index.html",
    );
    // mkdtemp creates a private 0700 directory. Darwin's 104-byte Unix
    // socket path limit also applies when the user's TMPDIR is unusually long.
    directory = fs.mkdtempSync("/tmp/cc-candybar-wk-");
    const socket = path.join(directory, "peer");
    server = net.createServer((client) => {
      if (connection || closing || finished) {
        client.destroy();
        return;
      }
      connection = client;
      client.setEncoding("utf8").on("data", options.heard.stdout);
      client.on("error", fail);
      client.once("close", () => {
        if (!closing) fail("renderer socket disconnected");
      });
      if (outgoing) client.write(outgoing);
      outgoing = "";
    });
    server.once("error", fail);
    server.listen(socket, () => {
      if (finished || closing) {
        server?.close();
        return;
      }
      try {
        peer = options.launcher.launchChannel({
          bin: helper,
          args: ["renderer", page, socket, generation],
          cwd: options.cwd,
          environment: INHERIT_FROM_OWNER,
          category: "renderer",
          signal: terminate.signal,
          heard: { stdout: events.push, stderr: options.heard.stderr },
        });
        peer.ended
          .then((result) => {
            events.end();
            finish(result);
          })
          .catch((error) => finish(failure(error)));
      } catch (error) {
        fail(error);
      }
    });
    options.signal.addEventListener("abort", abort, { once: true });
    if (options.signal.aborted) abort();
  } catch (error) {
    fail(error);
  }
  return {
    get pid() {
      return peer?.pid ?? null;
    },
    ended,
    write(text) {
      if (closing || finished) return;
      if (connection) connection.write(text);
      else if (
        Buffer.byteLength(outgoing) + Buffer.byteLength(text) <=
        16 * 1024 * 1024
      )
        outgoing += text;
      else fail("boot exceeded the pre-connection buffer");
    },
    panels(sessions) {
      desired = sessions;
      reconcile();
    },
    end: stop,
  };
}
