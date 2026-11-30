import path from "node:path";
import { SOURCE_PANE_CLOSED } from "./exit.js";
import { createHash, randomUUID } from "node:crypto";
import type { World } from "../host.js";
import { windowHelper } from "../install/window-runtime.js";
import { reportPointer } from "../bar-pane/report.js";
import { singleFlight } from "../bar-pane/single-flight.js";
import { ALL_GESTURES, HOVER } from "../click/gesture.js";
import { isBarLink } from "../click/wire.js";
import { socketPath, checkOwnedPrivateDir } from "../daemon/paths.js";
import { describeFailure } from "../daemon/client-transport.js";
import { tryClickViaDaemon, tryPointerViaDaemon } from "../daemon/client.js";
import { followFrames, type FrameFollower } from "../daemon/frame-follow.js";
import { parseSessionId } from "../daemon/foundations/session-id.js";
import { lineSplitter } from "../renderer-interface/wire.js";
import { OWNER_CONTEXT, whyFailed } from "../proc/launcher.js";
import { tmuxExecutable } from "../proc/tmux.js";
import { parseServerPid } from "../tmux-hint.js";
import type { WindowPlacement } from "../config/lanes.js";
import { WindowLayout } from "./layout.js";
import { LayoutReads } from "./layout-reads.js";
import { holdReservation } from "./reservation.js";
import { WindowIssues } from "./issues.js";
import { clientKey, type Availability, type Client } from "./availability.js";
import { renderFailedFrame } from "../render/frame.js";
import {
  Presentation,
  readNativeMessage,
  type NativeEvent,
  type Message,
} from "./presentation.js";
import {
  encodeFollowerStatus,
  readHostCommand,
  readPlacement,
} from "./wire.js";

export async function runBarWindow(
  argv: readonly string[],
  bundle: string,
  world: World,
): Promise<number> {
  const [session, socket, serverText, pane, initial] = argv;
  // [LAW:parse-dont-validate] The host names the server this follower is for
  // (the hint's), so what it lays out from is never another server's pane.
  const server = parseServerPid(serverText ?? "");
  if (
    argv.length !== 5 ||
    !parseSessionId(session).ok ||
    !session ||
    !socket ||
    server === null ||
    !pane ||
    !/^%\d+$/.test(pane)
  )
    throw new Error(
      "usage: cc-candybar bar-window <session> <tmux-socket> <server-pid> <pane> <docked|inset>",
    );
  if (process.platform !== "darwin")
    throw new Error("The window surface requires macOS");
  const hostSocket = socketPath(world.host);
  const dir = path.dirname(hostSocket);
  checkOwnedPrivateDir(dir);
  const executable = await tmuxExecutable(world.launcher, "bar-window.tmux");
  const held = await holdReservation(dir);
  try {
    return await follow(
      world,
      bundle,
      { session, hostSocket, dir, placement: readPlacement(initial) },
      new WindowLayout(
        world.launcher,
        { socket, server, pane },
        held.reservation,
        executable,
      ),
    );
  } finally {
    await held.release();
  }
}

async function follow(
  world: World,
  bundle: string,
  start: {
    readonly session: string;
    readonly hostSocket: string;
    readonly dir: string;
    readonly placement: WindowPlacement;
  },
  layout: WindowLayout,
): Promise<number> {
  const { session, hostSocket, dir } = start;
  const key = createHash("sha256")
    .update(JSON.stringify([hostSocket, session]))
    .digest("hex")
    .slice(0, 32);
  let placement = start.placement;
  let height = 1;
  let target: Client | undefined;
  let owned = false;
  let closed = false;
  let feed: FrameFollower | undefined;
  let feedMode: "draw" | "measure" | undefined;
  let hover: string | null = null;
  const wire = { attached: false };
  const observations = new Map<string, Availability>();
  let watching = new Set<string>();
  let observedClients = "";
  let sourceRetired = false;
  let following = false;
  let appliedLayout = "";
  let layoutCanDraw = false;
  const reads = new LayoutReads(world.clock, {
    read: readLayout,
    failed: layoutFailed,
    open: () => owned && !closed,
  });
  let stopped!: () => void;
  const stopping = new Promise<void>((resolve) => {
    stopped = resolve;
  });
  const owner = randomUUID();
  const facts = () => ({
    id: owner,
    gestures: [...ALL_GESTURES, HOVER],
    hover,
  });
  const issues = new WindowIssues((reason) => {
    process.stdout.write(encodeFollowerStatus({ kind: "issue", reason }));
  });
  const writeStatus = (reason: string) => issues.setSurface(reason);
  function stop() {
    if (!closed) {
      closed = true;
      stopped();
    }
  }
  function unsubscribe() {
    feed?.close();
    feed = undefined;
    feedMode = undefined;
    wire.attached = false;
    hover = null;
  }
  const out = lineSplitter((line) => {
    try {
      native(readNativeMessage(line));
    } catch (error) {
      writeStatus(String(error));
      stop();
    }
  });
  const panel = world.launcher.launchChannel({
    ...OWNER_CONTEXT,
    bin: windowHelper(bundle),
    args: [
      "panel",
      path.resolve(path.dirname(bundle), "../dist/bar-window/index.html"),
      path.join(dir, `window-${key}.lock`),
    ],
    category: "bar-window.panel",
    heard: { stdout: out.push, stderr: (text) => process.stderr.write(text) },
  });
  const send = (message: Message) =>
    panel.write(JSON.stringify(message) + "\n");
  const displaying = new Presentation(send);
  const panelEnd = panel.ended.then((result) => {
    out.end();
    if (!closed) {
      writeStatus(result.ok ? "Native window ended" : whyFailed(result));
      stop();
    }
  });
  function updateHeight(rows: number) {
    const next = Math.max(1, rows);
    if (height !== next) {
      height = next;
      if (placement === "inset") reads.wake();
    }
  }
  const subscribe = (mode: "draw" | "measure") => {
    if (feedMode === mode || closed) return;
    unsubscribe();
    feedMode = mode;
    feed = followFrames(world, hostSocket, session, "window", {
      ...(mode === "measure" ? { measureWindow: true } : { owner: facts }),
      frame(response) {
        if (feedMode !== mode) return;
        if (mode === "measure") {
          if (response.ok && "frame" in response)
            updateHeight(response.frame.rows.length);
          return;
        }
        if (!wire.attached) {
          wire.attached = true;
          report();
        }
        const frame = !response.ok
          ? renderFailedFrame(response.error)
          : "frame" in response
            ? response.frame
            : undefined;
        if (!frame)
          throw new Error("Window subscription received a non-frame response");
        writeStatus(response.ok ? "" : response.error);
        displaying.offer(frame);
        updateHeight(frame.rows.length);
      },
      off: () => stop(),
      fault: (reason) => {
        wire.attached = false;
        writeStatus(reason);
      },
      exit: (reason) => {
        writeStatus(reason);
        stop();
      },
    });
  };
  let presses = Promise.resolve();
  const report = singleFlight(
    () =>
      reportPointer(
        { sessionId: session, wire },
        (sid, owned) => tryPointerViaDaemon(world, sid, owned),
        facts,
        writeStatus,
      ),
    (error) => {
      writeStatus(String(error));
      stop();
    },
  );
  function native(message: NativeEvent) {
    if (closed) return;
    switch (message.kind) {
      case "owned":
        owned = true;
        reads.wake();
        break;
      case "availability": {
        const observation = message;
        const key = clientKey(observation);
        if (watching.has(key)) {
          observations.set(key, observation);
          reads.wake();
        }
        break;
      }
      case "ready":
        if (layoutCanDraw) {
          writeStatus("");
          subscribe("draw");
        }
        break;
      case "hidden":
        if (feedMode !== "measure") unsubscribe();
        writeStatus("");
        break;
      case "unavailable":
        if (feedMode !== "measure") unsubscribe();
        writeStatus(String(message.reason));
        break;
      case "presented":
        displaying.presented(message.revision);
        break;
      case "hover": {
        const next = displaying.run(message)?.region?.name ?? null;
        if (next === hover) break;
        hover = next;
        report();
        break;
      }
      case "press": {
        const link = displaying.link(message);
        if (!link || !wire.attached) break;
        presses = presses
          .then(async () => {
            if (isBarLink(link)) {
              const result = await tryClickViaDaemon(world, link);
              if (result.kind !== "ok") writeStatus(describeFailure(result));
            } else {
              const url = new URL(link);
              const result = await world.launcher.launch({
                ...OWNER_CONTEXT,
                bin: "/usr/bin/open",
                args: ["-u", url.href],
                category: "click.open",
                timeoutMs: 2000,
              });
              if (!result.ok) writeStatus(whyFailed(result));
            }
          })
          .catch((error) => writeStatus(String(error)));
        break;
      }
      default:
        throw new Error("Unknown native window event");
    }
  }
  async function readLayout(): Promise<void> {
    const requested = placement;
    const next = await layout.locate(requested, height, target, observations);
    if (next.closed) sourceRetired = true;
    else if (!following) {
      // The host paces this session's next follower by whether this one
      // ever found Claude's pane.
      following = true;
      process.stdout.write(encodeFollowerStatus({ kind: "following" }));
    }
    // A placement that moved during the read has woken another.
    if (requested !== placement || closed) return;
    watching = new Set(next.clients.map(clientKey));
    for (const key of observations.keys())
      if (!watching.has(key)) observations.delete(key);
    const clients = JSON.stringify(next.clients);
    if (clients !== observedClients) {
      observedClients = clients;
      send({ kind: "clients", clients: next.clients });
    }
    if (next.selected) target = next.selected;
    else if (target && !watching.has(clientKey(target))) target = undefined;
    layoutCanDraw = next.selected !== undefined;
    issues.setLayout(next.issue ?? "");
    if (next.measureHeight) subscribe("measure");
    else if (!layoutCanDraw || feedMode === "measure") unsubscribe();
    const encoded = JSON.stringify(next.layout);
    if (encoded !== appliedLayout) {
      send(next.layout);
      appliedLayout = encoded;
    }
    if (next.closed) stop();
  }
  function layoutFailed(error: unknown) {
    layoutCanDraw = false;
    issues.setLayout(String(error));
    unsubscribe();
    const hidden = { kind: "layout", placement: "hidden" };
    const encoded = JSON.stringify(hidden);
    if (encoded !== appliedLayout) send(hidden);
    appliedLayout = encoded;
  }
  const commands = lineSplitter((line) => {
    try {
      const command = readHostCommand(line);
      if (command.kind === "placement") placement = command.value;
      // [LAW:single-enforcer] The host's one observer of this tmux server
      // says when what this follower lays out from may have moved; this
      // follower installs nothing on the server to hear it.
      // [LAW:escape-local-minima] exception: the host has already read those
      // facts, and this follower reads them again, so each layout change on
      // the server costs a tmux read per follower. Handing them over instead
      // would order the host's reads against this follower's own splits; the
      // escape deletes the per-session follower and its reservation
      // (brandon-window-apps-tz22.8j7).
      reads.wake();
    } catch (error) {
      writeStatus(String(error));
      stop();
    }
  });
  process.stdin
    .setEncoding("utf8")
    .on("data", commands.push)
    .once("end", stop)
    .resume();
  try {
    await stopping;
  } finally {
    unsubscribe();
    try {
      await reads.settled();
    } finally {
      reads.close();
      panel.end();
      await panelEnd;
      process.stdin.off("data", commands.push).pause();
    }
  }
  return sourceRetired ? SOURCE_PANE_CLOSED : 0;
}
