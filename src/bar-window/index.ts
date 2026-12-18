import { compareStructural, observable, reaction, runInAction } from "mobx";
import { SOURCE_PANE_CLOSED } from "./exit.js";
import type { World } from "../host.js";
import { lineSplitter } from "../renderer-interface/wire.js";
import { parseBarWindowArgv } from "./args.js";
import { printedRows } from "../render/printed-statusline.js";
import { WindowLayout } from "./layout.js";
import { LayoutReads } from "./layout-reads.js";
import { WindowIssues } from "./issues.js";
import {
  clientKey,
  readAvailability,
  type Availability,
  type Client,
} from "./availability.js";
import type { PanelLayout } from "./panel-protocol.js";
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
  return follow(world, new WindowLayout(world.launcher, target));
}

async function follow(world: World, layout: WindowLayout): Promise<number> {
  const send = (status: FollowerStatus) =>
    process.stdout.write(encodeFollowerStatus(status));
  const issues = new WindowIssues((reason) => send({ kind: "issue", reason }));
  const observations = observable.map<string, Availability>(
    {},
    { deep: false },
  );
  // [LAW:single-enforcer] Only printed rows can move the panel. Once
  // content exists, a new request for space needs no fresh tmux probe.
  const contentReady = observable.box(false);
  const tmuxRevision = observable.box(0);
  let printed: ReturnType<typeof printedRows> = null;
  const attachment = observable.box(0);
  const geometry = observable.box<
    { clients: readonly Client[]; layout: PanelLayout } | undefined
  >(undefined, { deep: false });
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
  const reads = new LayoutReads(world.clock, {
    open: () => !closed,
    read: async () => {
      const current = attachment.get();
      const revision = tmuxRevision.get();
      const next = await layout.locate(
        contentReady.get() ? printed : null,
        target,
        new Map(observations),
      );
      if (
        closed ||
        current !== attachment.get() ||
        revision !== tmuxRevision.get()
      )
        return;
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
      contentReady.get(),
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
            printed = printedRows(command.footer ?? "");
            tmuxRevision.set(tmuxRevision.get() + 1);
            break;
          case "reset":
            attachment.set(attachment.get() + 1);
            geometry.set(undefined);
            target = undefined;
            observations.clear();
            contentReady.set(false);
            issues.setSurface("");
            break;
          case "contentHeight":
            if (command.rows < 0)
              throw new Error("Negative panel content height");
            contentReady.set(command.rows > 0);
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
    reads.close();
    process.stdin.off("data", commands.push).off("end", stop).pause();
  }
  return sourceRetired ? SOURCE_PANE_CLOSED : 0;
}
