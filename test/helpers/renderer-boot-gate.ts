import fs from "node:fs";
import net from "node:net";
import { pathToFileURL } from "node:url";
import { SOURCE_SCRIPT } from "../../scripts/lib/daemon/process";
import { atTestEnd, testChanges } from "./test-end";

// [LAW:no-ambient-temporal-coupling] Hold the next named child before the
// actual renderer takes its boot. The host's restart delay cannot race the
// write or its watch delivery, even on a loaded runner.
// The entry written at `entry` runs the source once the gate opens, under the
// source loader: a daemon started from it, or a renderer of such a daemon,
// which runs with the daemon's own node flags.
export async function rendererBootGate(entry: string, socket: string) {
  fs.writeFileSync(
    entry,
    `import { once } from "node:events";
     import { createConnection } from "node:net";
     const gate = createConnection(${JSON.stringify(socket)});
     const [open] = await once(gate, "data");
     gate.destroy();
     if (open.toString() !== "1") throw new Error("renderer boot gate refused");
     await import(${JSON.stringify(pathToFileURL(SOURCE_SCRIPT).href)});`,
  );
  let open = true;
  const changes = testChanges();
  const waiting = new Set<net.Socket>();
  const server = net.createServer((child) => {
    child.on("error", () => child.destroy());
    if (open) child.end("1");
    else {
      waiting.add(child);
      changes.notify();
      child.once("close", () => void waiting.delete(child));
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject).listen(socket, resolve);
  });
  // [LAW:single-enforcer] Closed at the end of whatever made it, after the
  // daemon whose renderer children it holds.
  atTestEnd(
    `the renderer boot gate at ${socket}`,
    () =>
      new Promise<void>((resolve, reject) => {
        for (const child of waiting) child.destroy();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  );
  return {
    hold: () => void (open = false),
    held: () =>
      changes.waitFor(
        () => waiting.size > 0,
        "the replacement child to wait at the boot gate",
      ),
    release: () => {
      open = true;
      for (const child of waiting) child.end("1");
    },
  };
}
