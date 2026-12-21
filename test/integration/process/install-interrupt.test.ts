// A real installer, interrupted the way a terminal's Ctrl-C does it: SIGINT to
// the foreground process group, which the installer leads. What the
// statusline's command started is in a group of its own, so the interrupt
// never reaches it, and it ends with the installer's lifeline.
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { heldGrandchild } from "../../helpers/held-grandchild";

test("Ctrl-C during the install's question ends the installer and everything the statusline started", async () => {
  await using started = await heldGrandchild();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "install-interrupt-"));
  const home = path.join(root, "home");
  const userFile = path.join(root, "claude", "settings.json");
  const bundle = path.join(root, "checkout", "dist", "index.mjs");
  fs.mkdirSync(home);
  fs.mkdirSync(path.dirname(userFile));
  fs.mkdirSync(path.dirname(bundle), { recursive: true });
  fs.writeFileSync(bundle, "");
  fs.writeFileSync(
    userFile,
    JSON.stringify({
      statusLine: { type: "command", command: started.command },
    }),
  );
  const installer = spawn(
    process.execPath,
    [
      // Source reads its version at load, so it runs with the stamp the
      // build would define (src/version.ts).
      "--require",
      "./scripts/lib/version-stamp.cjs",
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      `import { processWorld } from "./src/host.ts";
       import { checkConfiguredClients } from "./test/helpers/installer-probe.ts";
       const [home, userFile, managedDir, bundle] = process.argv.slice(1);
       const world = processWorld();
       await checkConfiguredClients(bundle, {
         ...world,
         host: { ...world.host, home },
         claudeSettings: { userFile, managedDir },
         antigravitySettings: home + "/.gemini/antigravity-cli/settings.json",
       });`,
      home,
      userFile,
      path.join(root, "managed"),
      bundle,
    ],
    { detached: true, stdio: ["ignore", "ignore", "pipe"] },
  );
  const exited = once(installer, "exit");
  const stderr: Buffer[] = [];
  installer.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
  try {
    await Promise.race([
      started.started(),
      exited.then(([code, signal]) => {
        throw new Error(
          `installer ended ${signal ?? code} before the statusline started: ${Buffer.concat(stderr)}`,
        );
      }),
    ]);
    process.kill(-installer.pid!, "SIGINT");
    const [code, signal] = await exited;
    expect({ code, signal }).toEqual({ code: null, signal: "SIGINT" });
    await started.ended();
  } finally {
    installer.kill("SIGKILL");
    fs.rmSync(root, { recursive: true, force: true });
  }
});
