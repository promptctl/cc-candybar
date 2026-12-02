// A window follower's reservation held by a process of its own, so a test can
// kill it: it prints the reservation, then holds it until it is killed.
// test/integration/bar-window-reservation.test.ts spawns it.
import { holdReservation } from "../../src/bar-window/reservation";

void holdReservation(process.argv[2]!).then((held) =>
  process.stdout.write(JSON.stringify(held.reservation) + "\n"),
);
