import { spawn } from "node:child_process";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import {
  holdReservation,
  reservationCommand,
  type Reservation,
} from "../../src/bar-window/reservation";
import { atTestEnd, testDir } from "../helpers/test-end";

const HOLDER = path.join(__dirname, "../fixtures", "hold-reservation.ts");

async function connect(reservation: Reservation) {
  const peer = net.connect(reservation.holder);
  atTestEnd("the reservation client", () => peer.destroy());
  await once(peer, "connect");
  return peer;
}

test("a killed follower releases only its own connected reservation", async () => {
  const dir = testDir("ccb-res-");
  const holder = spawn(process.execPath, ["--import", "tsx", HOLDER, dir], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  atTestEnd("the child reservation holder", () => holder.kill("SIGKILL"));
  const exited = once(holder, "exit");
  const [line] = (await Promise.race([
    once(holder.stdout, "data"),
    exited.then(([code, signal]) => {
      throw new Error(
        `holder ended before announcing its socket: ${code} ${signal}`,
      );
    }),
  ])) as [Buffer];
  const other = await holdReservation(dir);
  atTestEnd("the other holder", () => other.release());
  const kept = await connect(other.reservation);
  const ended = await connect(JSON.parse(line.toString()) as Reservation);
  // A hard kill may reset an accepted Unix connection. The surviving
  // holder must keep its own peer open until released.
  const disconnected = (socket: net.Socket) =>
    new Promise<void>((resolve, reject) => {
      socket.once("error", (error: NodeJS.ErrnoException) => {
        if (error.code !== "ECONNRESET") reject(error);
      });
      socket.once("close", () => resolve());
    });
  const end = disconnected(ended);
  const release = disconnected(kept);
  holder.kill("SIGKILL");
  await Promise.all([exited, end]);
  expect(kept.destroyed).toBe(false);
  await other.release();
  await release;
});

test("the reservation command disables remain-on-exit on its own pane and exits when the holder goes away", async () => {
  const dir = testDir("ccb-res-cmd-");
  const reservation = {
    title: "cc-candybar-window-test",
    holder: path.join(dir, "hold"),
  };
  const executable = path.join(dir, "fake-tmux");
  writeFileSync(executable, '#!/bin/sh\nprintf "%s\\n" "$@"\n', {
    mode: 0o700,
  });
  const holder = net.createServer();
  holder.listen(reservation.holder);
  await once(holder, "listening");
  atTestEnd("the command's holder", () => holder.listening && holder.close());
  const accepted = once(holder, "connection");
  const command = reservationCommand(reservation, {
    executable,
    socket: "/fixture/server",
  });
  const run = () => {
    const child = spawn(command[0]!, command.slice(1), {
      env: { ...process.env, TMUX_PANE: "%9" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    atTestEnd("the reservation command", () => child.kill());
    let output = "";
    child.stdout.on("data", (data) => {
      output += data;
    });
    const closed = once(child, "close").then(([code]) => ({
      code,
      args: output.trimEnd().split("\n"),
    }));
    return closed;
  };
  const running = run();
  const peer = await Promise.race([
    accepted.then(([socket]) => socket as net.Socket),
    running.then((result) => {
      throw Error(
        "reservation exited before connecting: " + JSON.stringify(result),
      );
    }),
  ]);
  peer.end();
  const args = [
    "-S",
    "/fixture/server",
    "set-option",
    "-pt",
    "%9",
    "remain-on-exit",
    "off",
  ];
  expect(await running).toEqual({ code: 0, args });
  await new Promise<void>((resolve, reject) =>
    holder.close((error) => (error ? reject(error) : resolve())),
  );
  const orphan = await run();
  expect(orphan.args).toEqual(args);
  expect(orphan.code).not.toBe(0);
});
