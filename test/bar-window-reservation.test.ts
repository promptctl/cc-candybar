import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import {
  holdReservation,
  reservationCommand,
  type Reservation,
} from "../src/bar-window/reservation";
import { tmuxExecutable } from "../src/proc/tmux";
import { WORLD } from "./helpers/host";
import { tmuxServer } from "./helpers/private-tmux";
import { atTestEnd, eventually, testDir } from "./helpers/test-end";

const HOLDER = path.join(__dirname, "fixtures", "hold-reservation.ts");

// [LAW:behavior-not-structure] Only a real tmux server shows the rows gone.
// Each server keeps a dead pane's rows, so only the reservation's own
// removal can take them. A pane's title is the layout's business, not the
// reservation's, so these splits carry none.
async function reserving() {
  const dir = testDir("ccb-res-");
  const server = tmuxServer(dir, { cols: 80, rows: 24 });
  server.run("set-option", "-g", "remain-on-exit", "on");
  const executable = await tmuxExecutable(WORLD.launcher, "bar-window.tmux");
  const split = (reservation: Reservation) =>
    server
      .run(
        "split-window",
        "-d",
        "-l",
        "1",
        "-t",
        server.pane,
        "-P",
        "-F",
        "#{pane_id}",
        ...reservationCommand(reservation, {
          executable,
          socket: server.socket,
        }),
      )
      .trim();
  // Each pane and what it runs now: a dead pane's rows stay, running nothing.
  const panes = () =>
    new Map(
      server
        .run(
          "list-panes",
          "-a",
          "-F",
          "#{pane_id} #{?pane_dead,dead,#{pane_current_command}}",
        )
        .trim()
        .split("\n")
        .map((row) => row.split(" ") as [string, string]),
    );
  return { dir, split, panes };
}

test("a killed follower's reserved rows go with it, and no one else's", async () => {
  const { dir, split, panes } = await reserving();
  const holder = spawn(process.execPath, ["--import", "tsx", HOLDER, dir], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  atTestEnd(`the reservation holder ${holder.pid}`, () =>
    holder.kill("SIGKILL"),
  );
  const exited = once(holder, "exit");
  const mine = await holdReservation(dir);
  atTestEnd("this test's reservation", () => mine.release());
  const kept = split(mine.reservation);
  const [line] = (await Promise.race([
    once(holder.stdout, "data"),
    exited.then(([code, signal]) => {
      throw new Error(`holder ended first: code=${code} signal=${signal}`);
    }),
  ])) as [Buffer];
  const killed = split(JSON.parse(line.toString()) as Reservation);
  await eventually(
    () => panes().get(killed) === "nc" && panes().get(kept) === "nc",
    () => "both reservations held: " + JSON.stringify([...panes()]),
  );
  holder.kill("SIGKILL");
  await exited;
  await eventually(
    () => !panes().has(killed),
    "the killed follower's reservation removed",
  );
  expect(panes().get(kept)).toBe("nc");
  await mine.release();
  await eventually(() => !panes().has(kept), "a released reservation removed");
});

test("a reservation split after its follower ended goes at once", async () => {
  const { dir, split, panes } = await reserving();
  const ended = await holdReservation(dir);
  await ended.release();
  const pane = split(ended.reservation);
  await eventually(
    () => !panes().has(pane),
    "the orphaned reservation removed",
  );
});
