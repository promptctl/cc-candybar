import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { windowHelper } from "../install/window-runtime.js";
import {
  encodeWindow,
  windowMessageOf,
  type GeometryCommand,
  type PanelAttachment,
  type PanelControl,
  type PanelHandoff,
  type PanelInput,
  type PanelGeometry,
} from "../bar-window/panel-protocol.js";
import {
  readKeyboardAt,
  type Client,
  type KeyboardAt,
} from "../bar-window/availability.js";
import { lineSplitter } from "../renderer-interface/wire.js";
import { spawnErrored } from "../proc/launch.js";
import {
  INHERIT_FROM_OWNER,
  type Channel,
  type ChannelOpts,
  type LaunchResult,
  type Launcher,
} from "../proc/launcher.js";

import { backedOffMs } from "../utils/period.js";
import type { Timekeeper } from "../time.js";
export interface PanelPorts {
  reset(session: string): void;
  geometry(event: PanelGeometry): void;
  input(event: PanelInput, current: () => boolean): void;
  // Where the keyboard is among the clients this helper was asked to watch.
  keyboard(at: KeyboardAt): void;
}
export interface WindowChannel extends Channel {
  configure(session: string, command: GeometryCommand | PanelHandoff): void;
  panels(sessions: readonly string[]): void;
  // The clients the keyboard may be in; none asks the helper to stop watching.
  watchKeyboard(clients: readonly Client[]): void;
}
// [LAW:types-are-the-program] A replacement panel can start at the same
// height and sequence as its predecessor. Both belong to the attachment.
interface Attachment {
  readonly id: string;
  sequence: number;
  height?: number;
}
interface LaunchPeer {
  clock: Pick<Timekeeper, "after">;
  launcher: Pick<Launcher, "launchChannel">;
  entry: string;
  cwd: string;
  signal: AbortSignal;
  heard: ChannelOpts["heard"];
  observed(message: string): void;
  panel: PanelPorts;
}
const failure = (error: unknown): LaunchResult =>
  spawnErrored({
    kind: "failed",
    message: "WebKit renderer: " + String(error),
  });

// [LAW:effects-at-boundaries] Stdio is the native control channel. The
// supervisor sees the same ordered renderer byte stream it sees for Node.
export function webkitChannel(options: LaunchPeer): WindowChannel {
  const { panel } = options;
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
  let watching: readonly Client[] = [];
  const attachments = new Map<string, Attachment>();
  const live = (session: string) =>
    finished || closing ? undefined : attachments.get(session);
  const retries = new Map<string, () => void>();
  const failures = new Map<string, number>();
  function cancelRetries() {
    for (const cancel of retries.values()) cancel();
    retries.clear();
  }
  let why: LaunchResult | undefined;
  let controlDone!: (legacyStop: boolean) => void;
  const controlEnded = new Promise<boolean>((done) => {
    controlDone = done;
  });

  function finish(result: LaunchResult) {
    if (finished) return;
    finished = true;
    cancelRetries();
    for (const session of attachments.keys()) panel.reset(session);
    attachments.clear();
    // [LAW:no-silent-failure] A fact this helper reported ends with it.
    if (watching.length > 0)
      panel.keyboard({
        kind: "none",
        why: "The window helper watching the keyboard stopped",
      });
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
    cancelRetries();
    // [LAW:no-ambient-temporal-coupling] Control EOF asks the owner to
    // retire. Keep the renderer socket open until finish so a disconnect
    // cannot race that request and report a transport failure.
    peer?.end();
    if (!peer) finish(failure("renderer stopped before attachment"));
  }
  function abort() {
    stop();
    terminate.abort();
    controlDone(false);
  }
  function fail(error: unknown) {
    if (finished || closing) return;
    why = failure(error);
    abort();
  }
  const control = (message: PanelAttachment | PanelControl) =>
    peer?.write(encodeWindow(message));
  // [LAW:no-ambient-temporal-coupling] The list asked before the engine was
  // ready is sent once it is.
  const watchKeyboard = () => {
    if (ready && !closing)
      control({ kind: "watchKeyboard", generation, clients: [...watching] });
  };
  function reconcile() {
    if (!ready || closing) return;
    const selected = new Set(desired);
    for (const [session, cancel] of retries) {
      if (!selected.has(session)) {
        cancel();
        retries.delete(session);
      }
    }
    for (const session of failures.keys())
      if (!selected.has(session)) failures.delete(session);
    for (const [session, { id: attachment }] of attachments) {
      if (selected.has(session)) continue;
      attachments.delete(session);
      panel.reset(session);
      control({ kind: "detachPanel", generation, session, attachment });
    }
    for (const session of selected) {
      if (attachments.has(session) || retries.has(session)) continue;
      const attachment = randomUUID();
      attachments.set(session, { id: attachment, sequence: 0 });
      control({ kind: "attachPanel", generation, session, attachment });
      panel.reset(session);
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
          "panelAvailability",
          "panelPrinted",
          "panelState",
          "panelActivate",
          "handoffEnded",
          "panelPointer",
          "attachedPress",
          "attachedHover",
          "attachedPresented",
          "panelLost",
          "panelDetached",
          "keyboardAt",
        ],
        "WebKit control event",
      );
      if (event.kind === "unavailable") {
        controlDone(closing && event.reason === "Renderer control closed");
        fail(event.reason);
        return;
      }
      if (event.generation !== generation) return;
      if (event.kind === "engineReady") {
        ready = true;
        reconcile();
        if (watching.length > 0) watchKeyboard();
      } else if (event.kind === "keyboardAt") {
        panel.keyboard(readKeyboardAt(event));
      } else if (event.kind === "panelDetached") {
        options.observed(`panel sid=${JSON.stringify(event.session)} detached`);
      } else {
        const attached = live(event.session);
        if (attached?.id !== event.attachment) return;
        const current = () => live(event.session) === attached;
        switch (event.kind) {
          case "panelLost": {
            const { session, attachment, reason } = event;
            attachments.delete(session);
            panel.reset(session);
            panel.geometry({
              ...event,
              kind: "panelState",
              state: "unavailable",
            });
            options.observed(
              `panel sid=${JSON.stringify(session)} lost: ${reason}`,
            );
            control({ kind: "detachPanel", generation, session, attachment });
            const count = (failures.get(session) ?? 0) + 1;
            failures.set(session, count);
            retries.set(
              session,
              options.clock.after(
                "WebKit panel retry " + session,
                backedOffMs({ okMs: 0, failedMs: 250 }, count, 5000),
                () => {
                  retries.delete(session);
                  reconcile();
                },
                { unref: true },
              ),
            );
            break;
          }
          case "contentHeight":
            if (event.rows < 0 || attached.height === event.rows) return;
            attached.height = event.rows;
            options.observed(
              `panel sid=${JSON.stringify(event.session)} content rows=${event.rows}`,
            );
            panel.geometry(event);
            break;
          case "panelAvailability":
          case "panelPrinted":
          case "panelState":
            if (event.kind === "panelState" && event.state === "ready")
              failures.delete(event.session);
            panel.geometry(event);
            break;
          case "attachedPresented":
          case "handoffEnded":
          case "attachedPress":
            panel.input(event, current);
            break;
          case "panelActivate":
            if (event.revision < 1 || event.sequence <= attached.sequence)
              return;
            attached.sequence = event.sequence;
            panel.input(event, current);
            break;
          case "panelPointer":
            control(event);
            break;
        }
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
      // An already launched peer can connect after we close its stdin.
      if (connection || finished || terminate.signal.aborted) {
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
          // A named helper can belong to another build. Only a host that
          // understands the optional timing asks this generation to send it.
          envOverlay: { CC_CANDYBAR_RENDERER_CPU: generation },
          category: "renderer",
          signal: terminate.signal,
          heard: {
            stdout: events.push,
            stdoutClosed: () => {
              events.end();
              controlDone(false);
            },
            stderr: options.heard.stderr,
          },
        });
        peer.ended
          .then(async (result) => {
            // [LAW:no-ambient-temporal-coupling] Older named helpers report
            // control EOF and exit 1 in either order. Only this exit waits
            // for that report, bounded by pipe close or the supervisor's abort.
            if (
              closing &&
              !result.ok &&
              result.reason === "non-zero" &&
              result.exitCode === 1 &&
              (await controlEnded) &&
              !terminate.signal.aborted
            ) {
              const { stdout, stderr, exitCode } = result;
              finish({ ok: true, stdout, stderr, exitCode });
            } else finish(result);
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
    watchKeyboard(clients) {
      watching = clients;
      watchKeyboard();
    },
    configure(session, command) {
      const attachment = live(session)?.id;
      if (!attachment) return;
      const source = { generation, session, attachment };
      if ("direction" in command)
        return control({ ...source, kind: "panelHandoff", handoff: command });
      // [LAW:types-are-the-program] Every geometry command has its one
      // control message; a new kind fails to compile until it has one.
      switch (command.kind) {
        case "clients":
          return control({
            ...source,
            kind: "panelClients",
            clients: command.clients,
          });
        case "readRows":
          return control({
            ...source,
            kind: "panelReadRows",
            seq: command.seq,
          });
        case "layout":
          return control({ ...source, kind: "panelLayout", layout: command });
      }
    },
    end: stop,
  };
}
