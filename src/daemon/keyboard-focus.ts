// [LAW:one-source-of-truth] Where macOS shows the keyboard: one fact about the
// machine, read once for every WebKit session by the one window helper the
// host asks. A session adds clients to the list the helper watches, never an
// observer of its own.

import { compareStructural, observable, reaction, runInAction } from "mobx";

import {
  clientKey,
  type Client,
  type KeyboardAt,
} from "../bar-window/availability.js";
import type { DaemonLogger } from "../utils/logger.js";
import { clientsOfServer, type ClientPanes } from "./pane-visibility.js";
import type { HeldSite } from "./print-sites.js";

// The clients the keyboard may be in for any of `sites`: a terminal site's own
// client, and every client of a tmux server a pane site is on.
export function watchedClients(
  sites: readonly HeldSite[],
  clientPanes: (socket: string) => ClientPanes | null,
): Client[] {
  const clients = new Map<string, Client>();
  const add = (client: Client) => clients.set(clientKey(client), client);
  for (const site of sites) {
    if (site.kind === "terminal") add({ pid: site.pid, tty: site.tty });
    else
      for (const { pid, tty } of clientsOfServer(
        clientPanes(site.pane.socket),
        site.pane,
      ))
        add({ pid, tty });
  }
  return [...clients.values()].sort((a, b) =>
    clientKey(a).localeCompare(clientKey(b)),
  );
}

const said = (at: KeyboardAt): string =>
  at.kind === "at"
    ? `at ${at.clients.map(clientKey).join(",")}`
    : `none why=${JSON.stringify(at.why)}`;

// The helper that watches: its renderer, and the port it is told the
// clients to watch on.
export interface KeyboardWatcher {
  readonly name: string;
  readonly watch: (clients: readonly Client[]) => void;
}

export class KeyboardFocus {
  private readonly at = observable.box<KeyboardAt>(
    { kind: "none", why: "No window helper is watching the keyboard" },
    { deep: false },
  );
  private watcher: KeyboardWatcher | null = null;
  private stopWatching = () => {};
  private readonly stopLogging: () => void;

  constructor(
    log: DaemonLogger,
    private readonly clients: () => Client[],
  ) {
    // [LAW:nothing-unseen] Each change of where the keyboard is.
    this.stopLogging = reaction(
      () => this.at.get(),
      (at) => log("info", `keyboard ${said(at)}`),
      { equals: compareStructural, fireImmediately: true },
    );
  }

  current(): KeyboardAt {
    return this.at.get();
  }

  // [LAW:single-enforcer] The one helper that watches hears the clients as
  // they stand now and each change after. A later watcher replaces it, and
  // the one replaced is told to watch nothing.
  watchedBy(watcher: KeyboardWatcher | null): void {
    this.stopWatching();
    this.watcher?.watch([]);
    this.watcher = watcher;
    runInAction(() =>
      this.at.set({
        kind: "none",
        why:
          watcher === null
            ? "No WebKit session renders, so no window helper watches the keyboard"
            : `The keyboard watch moved to renderer ${watcher.name}`,
      }),
    );
    if (watcher !== null)
      this.stopWatching = reaction(() => this.clients(), watcher.watch, {
        equals: compareStructural,
        fireImmediately: true,
      });
  }

  // What a helper reports, or why nothing is reported any more. Only the
  // watcher's reports are facts: one replaced may still have a report in
  // flight.
  heard(name: string, at: KeyboardAt): void {
    if (this.watcher?.name === name) runInAction(() => this.at.set(at));
  }

  close(): void {
    this.stopWatching();
    this.stopLogging();
  }
}
