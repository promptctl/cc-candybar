import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import net from "node:net";
import path from "node:path";

// [LAW:single-enforcer] A reservation pane holds a connection to the
// follower that split it and removes its own pane once that connection ends.
// The kernel ends it when the follower ends, however it ends, the host's
// death included. While the follower runs, its layout resizes or removes its
// own rows; once it is gone, nothing else has to.
export interface Reservation {
  readonly title: string;
  // The follower's socket that each of its reservation panes connects to.
  readonly holder: string;
}

export interface HeldReservation {
  readonly reservation: Reservation;
  // Ends every connection, and with them every pane reserved under it.
  release(): Promise<void>;
}

// `dir` is a private directory: anyone who can connect holds nothing but a
// connection the follower never reads.
export async function holdReservation(dir: string): Promise<HeldReservation> {
  const id = randomUUID();
  const holder = path.join(
    dir,
    `w-${id.replaceAll("-", "").slice(0, 16)}.sock`,
  );
  const held = new Set<net.Socket>();
  const server = net.createServer((connection) => {
    held.add(connection);
    connection.resume();
    // A connection that ends, by error or not, ends its pane, and the
    // follower's next layout finds the rows gone.
    connection.on("error", () => connection.destroy());
    connection.once("close", () => held.delete(connection));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(holder, () => {
      server.off("error", reject);
      resolve();
    });
  });
  return {
    reservation: { title: `cc-candybar-window-${id}`, holder },
    release: async () => {
      for (const connection of held) connection.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(holder, { force: true });
    },
  };
}

// Both selection and cleanup name the pane using tmux's own format language.
// The title is never reused, so it alone names this follower's rows.
export function reservationPredicate(title: string): string {
  if (!/^cc-candybar-window-[a-zA-Z0-9-]+$/.test(title))
    throw new Error("Invalid reservation title");
  return `#{m:/bin/sh -c * ${title} *,#{pane_start_command}}`;
}

// The reservation pane's process. Its first act turns `remain-on-exit` off
// for its own pane, as the bar pane's does, so a server that keeps a dead
// pane's rows keeps none of these.
export function reservationCommand(
  reservation: Reservation,
  tmux: { readonly executable: string; readonly socket: string },
): string[] {
  return [
    "/bin/sh",
    "-c",
    '"$2" -S "$3" set-option -pt "$TMUX_PANE" remain-on-exit off && exec /usr/bin/nc -d -U "$1"',
    reservation.title,
    reservation.holder,
    tmux.executable,
    tmux.socket,
  ];
}
