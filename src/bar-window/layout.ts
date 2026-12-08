import {
  reservationCommand,
  reservationPredicate,
  type Reservation,
} from "./reservation.js";
import { CLIENT_LAYOUT, PANE_LAYOUT } from "./layout-facts.js";
import type { Launcher } from "../proc/launcher.js";
import { runTmuxAsync, type Commands } from "../proc/tmux.js";
import type { PanelLayout } from "./panel-protocol.js";
import { clientKey, type Client, type Availability } from "./availability.js";

import type { WindowPlacement } from "../config/lanes.js";
import type { TmuxHint } from "../tmux-hint.js";

// The pane Claude runs in, on the server the host started this follower for.
export type TmuxTarget = Pick<TmuxHint, "socket" | "server" | "pane">;
interface LayoutResult {
  clients: Client[];
  selected?: Client;
  layout: PanelLayout;
  issue?: string;
  closed?: boolean;
  measureHeight?: boolean;
}

class InsetHeightError extends Error {}
class ServerEnded extends Error {}

// The follower's reservation goes with it, so a closed source leaves nothing
// to remove here.
const CLOSED = "Claude's tmux pane closed";
const closed: LayoutResult = {
  clients: [],
  layout: { kind: "layout", placement: "hidden" },
  closed: true,
  issue: CLOSED,
};

// tmux sets a reserved pane's title in the same operation as the split.
// Require this follower's title before resizing or removing a pane.
const panesFormat = (mine: string) => `${PANE_LAYOUT}|${mine}`;
// A client's activity only orders clients. It moves on every keystroke, which
// tmux reports no event for, so nothing wakes a follower when it alone moves.
const CLIENTS = `${CLIENT_LAYOUT}|#{client_activity}`;

function count(word: string | undefined): number {
  if (word === undefined || !/^\d+$/.test(word))
    throw new Error("tmux returned an invalid grid dimension");
  return Number(word);
}
function fields(output: string): string[][] {
  return output
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split("|"));
}

export class WindowLayout {
  private readonly predicate: string;
  constructor(
    private readonly launcher: Pick<Launcher, "launch">,
    readonly target: TmuxTarget,
    private readonly reservation: Reservation,
    // The tmux this follower runs, which the reservation pane calls back.
    private readonly executable: string,
  ) {
    this.predicate = reservationPredicate(reservation.title);
  }

  // [LAW:single-enforcer] Every read and change is made on the server the
  // target names, so a server replaced at the socket is one that ended: the
  // runner's `gone` covers it, whether or not the host observes it.
  private async tmux(...commands: Commands): Promise<string> {
    const result = await runTmuxAsync(
      this.launcher,
      this.target,
      "bar-window.tmux",
      commands,
    );
    if (result.kind === "gone")
      throw new ServerEnded(result.why === "replaced" ? result.reason : CLOSED);
    if (result.kind !== "ok") throw new Error(result.reason);
    return result.stdout;
  }

  private async panes(): Promise<string[][]> {
    return fields(
      await this.tmux(["list-panes", "-a", "-F", panesFormat(this.predicate)]),
    );
  }
  private mine(row: string[]): boolean {
    return row[10] === "1";
  }

  private async changeReservation(
    id: string,
    command: "kill-pane" | `resize-pane -y ${number}`,
  ): Promise<void> {
    if (!/^%\d+$/.test(id)) throw new Error("Invalid tmux pane id");
    await this.tmux([
      "if-shell",
      "-F",
      "-t",
      id,
      this.predicate,
      `${command} -t ${id}`,
    ]);
  }

  private async remove(panes: string[][]): Promise<void> {
    for (const id of new Set(
      panes.filter((row) => this.mine(row)).map((row) => row[0]!),
    )) {
      await this.changeReservation(id, "kill-pane");
    }
  }

  private rejectedGeometry?: string;

  private async reserve(
    existing: string[] | undefined,
    height: number,
    source: string[],
  ): Promise<string[]> {
    if (existing && count(existing[6]) === height) return existing;
    const shape = JSON.stringify([
      source.slice(0, 7),
      existing?.slice(0, 7),
      height,
    ]);
    const refusal = "tmux could not reserve the requested inset height";
    // A clamped split can itself emit layout events. Only retry it after
    // its inputs change, even if closing it restores the old source bounds.
    if (this.rejectedGeometry === shape) throw new InsetHeightError(refusal);
    let id = existing?.[0];
    if (id) {
      try {
        await this.changeReservation(id, `resize-pane -y ${height}`);
      } catch (error) {
        await this.remove([existing!]);
        throw error;
      }
    } else {
      id = (
        await this.tmux([
          "split-window",
          "-d",
          "-v",
          "-l",
          String(height),
          "-T",
          this.reservation.title,
          "-t",
          this.target.pane,
          "-P",
          "-F",
          "#{pane_id}",
          ...reservationCommand(this.reservation, {
            executable: this.executable,
            socket: this.target.socket,
          }),
        ])
      ).trim();
      if (!/^%\d+$/.test(id))
        throw new Error("tmux did not return the reserved pane's id");
    }
    const actual = (await this.panes()).find(
      (pane) => pane[0] === id && this.mine(pane),
    );
    if (!actual || count(actual[6]) !== height) {
      this.rejectedGeometry = shape;
      if (actual) await this.remove([actual]);
      throw new InsetHeightError(refusal);
    }
    this.rejectedGeometry = undefined;
    return actual;
  }

  async locate(
    placement: WindowPlacement,
    height: number,
    preferred: Client | undefined,
    observations: ReadonlyMap<string, Availability>,
  ): Promise<LayoutResult> {
    try {
      return await this.place(placement, height, preferred, observations);
    } catch (error) {
      // A server that ended took Claude's pane with it; one replaced at the
      // socket says so, so the session's ⚠ names the real cause.
      if (error instanceof ServerEnded)
        return { ...closed, issue: error.message };
      throw error;
    }
  }

  private async place(
    placement: WindowPlacement,
    height: number,
    preferred: Client | undefined,
    observations: ReadonlyMap<string, Availability>,
  ): Promise<LayoutResult> {
    const [panes, clientRows] = await Promise.all([
      this.panes(),
      this.tmux(["list-clients", "-F", CLIENTS]).then(fields),
    ]);
    // Both reads are on the target's server, so a replacement between them
    // fails the later one and the two never describe different servers.
    const source = panes.filter((row) => row[0] === this.target.pane);
    const owned = panes.filter((row) => this.mine(row));
    if (placement === "docked") this.rejectedGeometry = undefined;
    const hidden: PanelLayout = { kind: "layout", placement: "hidden" };
    // A pane kept after Claude's process exited holds no Claude.
    if (source[0]?.[9] !== "1") return closed;
    const attached = clientRows
      .filter(
        (row) =>
          row[4] === "0" &&
          row[0]?.startsWith("/dev/") &&
          source.some((pane) => pane[1] === row[2] && pane[2] === row[3]),
      )
      .map((row) => {
        const client = { tty: row[0]!, pid: count(row[1]) };
        return {
          row,
          client,
          key: clientKey(client),
          observation: observations.get(clientKey(client)),
        };
      });
    const preferredKey = preferred && clientKey(preferred);
    attached.sort(
      (a, b) =>
        Number(b.key === preferredKey) - Number(a.key === preferredKey) ||
        count(b.row[9]) - count(a.row[9]),
    );
    const clients = attached.map((a) => a.client);
    const original = source[0];
    const reservation = owned.find((row) => row[2] === original[2]);
    const zoomed = original[7] === "1";
    const sourceVisible = !zoomed || original[8] === "1";
    let keep = placement === "inset" ? reservation : undefined;
    await this.remove(owned.filter((row) => !keep || row[0] !== keep[0]));
    // [LAW:single-enforcer] The same client that supplies the viewport
    // supplies its pan offsets and status rows. Neither is portable to peers.
    let issue: string | undefined;
    let measureHeight = false;
    for (const { row, client, observation } of attached) {
      if (
        !observation ||
        observation.state === "locating" ||
        observation.state === "hidden"
      )
        continue;
      if (observation.state === "unavailable") {
        issue ??= observation.reason;
        continue;
      }
      if (!sourceVisible) continue;
      if (placement === "docked")
        return {
          clients,
          selected: client,
          layout: { kind: "layout", placement, ...client },
        };
      if (observation.state === "remeasuring") continue;
      if (!("columns" in observation)) {
        issue ??= observation.reason;
        continue;
      }
      if (zoomed) continue;
      const status = row[8] === "on" ? 1 : row[8] === "off" ? 0 : count(row[8]);
      const xOffset = count(row[5] || "0");
      const yOffset = count(row[6] || "0") - (row[7] === "top" ? status : 0);
      const bounds = (pane: string[], top: number, rows: number) => ({
        column: count(pane[3]) - xOffset,
        row: top - yOffset,
        width: count(pane[5]),
        height: rows,
      });
      const fits = (box: ReturnType<typeof bounds>) =>
        box.column >= 0 &&
        box.row >= 0 &&
        box.column + box.width <= observation.columns &&
        box.row + box.height <= observation.rows;
      const anchor = keep ?? original;
      const bottom = count(anchor[4]) + count(anchor[6]);
      const prospective = bounds(anchor, bottom - height, height);
      // Only a bar that could actually fit at a smaller height needs
      // frames to detect that change. Hidden or horizontally clipped
      // attachments never acquire a measurement subscription.
      const shorterFits =
        height > 1 &&
        (keep !== undefined || count(original[6]) >= 3) &&
        fits(bounds(anchor, bottom - 1, 1));
      if (!keep && count(original[6]) < height + 2) {
        issue ??= "Claude's tmux pane is too small for the inset reservation";
        measureHeight ||= shorterFits;
        continue;
      }
      if (!fits(prospective)) {
        issue ??= "Reserved pane is outside the terminal viewport";
        measureHeight ||= shorterFits;
        continue;
      }
      let actual: string[];
      try {
        actual = await this.reserve(keep, height, original);
      } catch (error) {
        if (!(error instanceof InsetHeightError)) throw error;
        issue ??= error.message;
        measureHeight ||= shorterFits;
        keep = undefined;
        continue;
      }
      keep = actual;
      const box = bounds(actual, count(actual[4]), count(actual[6]));
      if (fits(box))
        return {
          clients,
          selected: client,
          layout: { kind: "layout", placement, ...client, ...box },
        };
      issue ??= "Reserved pane is outside the terminal viewport";
    }
    if (keep) {
      const pending = attached.some(
        (a) =>
          a.key === preferredKey &&
          (!a.observation ||
            a.observation.state === "locating" ||
            a.observation.state === "remeasuring"),
      );
      const zoom =
        zoomed &&
        attached.some(
          (a) =>
            a.observation?.state === "visible" && "columns" in a.observation,
        );
      if (!pending && !zoom) await this.remove([keep]);
    }
    return { clients, layout: hidden, issue, measureHeight };
  }
}
