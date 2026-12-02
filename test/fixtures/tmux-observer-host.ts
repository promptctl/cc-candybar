// Killed by the test independently of the recorded guardian.
import { processWorld } from "../../src/host";
import { productionTmuxServerObserver } from "../../src/daemon/tmux-server-observer";
const [socket, bundle, tmp, guardian] = process.argv.slice(2);
const stop = productionTmuxServerObserver(
  processWorld().launcher,
  [guardian!],
  bundle!,
  tmp!,
).observe(socket!, {
  snapshot: (raw) =>
    process.stdout.write(JSON.stringify(["snapshot", raw]) + "\n"),
  lost: (why) => process.stdout.write(JSON.stringify(["lost", why]) + "\n"),
});
process.stdin.resume();
process.stdin.on("end", stop);
