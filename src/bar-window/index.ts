import path from "node:path";
import { compareStructural, observable, reaction, runInAction } from "mobx";
import { SOURCE_PANE_CLOSED } from "./exit.js";
import type { World } from "../host.js";
import { socketPath, checkOwnedPrivateDir } from "../daemon/paths.js";
import { lineSplitter } from "../renderer-interface/wire.js";
import { tmuxExecutable } from "../proc/tmux.js";
import { parseBarWindowArgv } from "./args.js";
import { WindowLayout } from "./layout.js";
import { LayoutReads } from "./layout-reads.js";
import { holdReservation } from "./reservation.js";
import { WindowIssues } from "./issues.js";
import {
  clientKey,
  readAvailability,
  type Availability,
  type Client,
} from "./availability.js";
import type { PanelLayout } from "./panel-protocol.js";
import type { SplitRows } from "../utils/statusline-extent.js";
import {
  encodeFollowerStatus,
  readHostCommand,
  type FollowerStatus,
} from "./wire.js";

export async function runBarWindow(
  argv: readonly string[],
  world: World,
): Promise<number> {
  // The host names the server this follower is for (the hint's), so what it
  // lays out from is never another server's pane.
  const { target } = parseBarWindowArgv(argv);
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
      new WindowLayout(world.launcher, target, held.reservation, executable),
    );
  } finally {
    await held.release();
  }
}

async function follow(world: World, layout: WindowLayout): Promise<number> {
  const send = (status: FollowerStatus) =>
    process.stdout.write(encodeFollowerStatus(status));
  const issues = new WindowIssues((reason) => send({ kind: "issue", reason }));
  const observations = observable.map<string, Availability>(
    {},
    { deep: false },
  );
  const contentRows = observable.box(0);
  const tmuxRevision = observable.box(0);
  const attachment = observable.box(0);
  const geometry = observable.box<
    { clients: readonly Client[]; layout: PanelLayout } | undefined
  >(undefined, { deep: false });
  // What the last read found of the strip: the rows it and Claude's pane
  // divide, null for none. A failed read or a reset leaves the strip where it
  // stands in tmux, so only a read moves it.
  const split = observable.box<SplitRows | null>(null);
  let target: Client | undefined;
  let sourceRetired = false;
  let found = false;
  let closed = false;
  const stopped = Promise.withResolvers<void>();
  const stop = () => {
    closed = true;
    stopped.resolve();
  };

  // Native placement follows the latest successful tmux measurement. Each
  // channel writes only when its own value changes. Reset clears the sample
  // until this attachment has supplied its own observations.
  const sendClients = reaction(
    () => geometry.get()?.clients,
    (clients) => {
      if (clients) send({ kind: "clients", clients });
    },
    { equals: compareStructural },
  );
  const sendLayout = reaction(
    () => geometry.get()?.layout,
    (box) => {
      if (box) send(box);
    },
    { equals: compareStructural },
  );
  const sendSplit = reaction(
    () => split.get(),
    (rows) => send({ kind: "split", rows }),
  );
  const reads = new LayoutReads(world.clock, {
    open: () => !closed,
    read: async () => {
      const current = attachment.get();
      const next = await layout.locate(
        contentRows.get(),
        target,
        new Map(observations),
      );
      if (closed || current !== attachment.get()) return;
      target =
        next.selected ??
        next.clients.find(
          (client) => target && clientKey(client) === clientKey(target),
        );
      if (!next.closed && !found) {
        found = true;
        send({ kind: "following" });
      }
      issues.setLayout(next.issue ?? "");
      runInAction(() => {
        geometry.set({ clients: next.clients, layout: next.layout });
        split.set(next.splitRows);
        const watching = new Set(next.clients.map(clientKey));
        for (const key of observations.keys())
          if (!watching.has(key)) observations.delete(key);
      });
      if (next.closed) {
        sourceRetired = true;
        stop();
      }
    },
    failed: (error) => {
      issues.setLayout(String(error));
      runInAction(() =>
        geometry.set({
          clients: geometry.get()?.clients ?? [],
          layout: { kind: "layout", placement: "hidden" },
        }),
      );
    },
  });
  const readWhenChanged = reaction(
    () => [
      tmuxRevision.get(),
      attachment.get(),
      contentRows.get(),
      [...observations],
    ],
    () => reads.wake(),
    { equals: compareStructural, fireImmediately: true },
  );
  const commands = lineSplitter((line) => {
    try {
      const command = readHostCommand(line);
      runInAction(() => {
        switch (command.kind) {
          case "tmux":
            tmuxRevision.set(tmuxRevision.get() + 1);
            break;
          case "reset":
            attachment.set(attachment.get() + 1);
            geometry.set(undefined);
            target = undefined;
            observations.clear();
            contentRows.set(0);
            issues.setSurface("");
            break;
          case "contentHeight":
            if (command.rows < 0)
              throw new Error("Negative panel content height");
            contentRows.set(command.rows);
            break;
          case "panelAvailability": {
            const value = readAvailability(command.availability);
            observations.set(clientKey(value), value);
            break;
          }
          case "panelState":
            issues.setSurface(
              command.state === "unavailable" ? command.reason : "",
            );
            return;
        }
      });
    } catch (error) {
      issues.setSurface(String(error));
      stop();
    }
  });
  process.stdin
    .setEncoding("utf8")
    .on("data", commands.push)
    .once("end", stop)
    .resume();
  try {
    await stopped.promise;
    await reads.settled();
  } finally {
    readWhenChanged();
    sendClients();
    sendLayout();
    sendSplit();
    reads.close();
    process.stdin.off("data", commands.push).off("end", stop).pause();
  }
  return sourceRetired ? SOURCE_PANE_CLOSED : 0;
}
