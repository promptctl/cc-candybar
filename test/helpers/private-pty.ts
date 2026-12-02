// A controlling terminal owned by a test child. The worker itself can run
// with pipes for all of its stdio.
import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import type { Writable } from "node:stream";
import { atTestEnd } from "./test-end";

export function privatePty(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
) {
  const child = spawn(
    "python3",
    [path.join(__dirname, "../fixtures/pane-pty.py"), ...argv],
    { env, stdio: ["pipe", "pipe", "pipe", "pipe"] },
  );
  const size = child.stdio[3] as Writable;
  const closed = once(child, "close");
  atTestEnd("the private pseudoterminal", async () => {
    child.stdin.end();
    size.end();
    await closed;
  });
  return { child, closed, resize: (rows: number) => size.write(rows + "\n") };
}
