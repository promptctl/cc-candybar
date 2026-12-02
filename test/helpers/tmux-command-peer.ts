// The packaged follower and guardian launch tmux as separate processes.
// This test executable forwards the actual argv and source-file input to
// the case, which can hold a reply until the next change it wants to deliver.
import { writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { atTestEnd } from "./test-end";

export interface TmuxRequest {
  args: string[];
  input: string;
  pid: number;
}
export interface TmuxReply {
  stdout?: string;
  stderr?: string;
  code?: number;
}

export async function tmuxCommandPeer(
  dir: string,
  answer: (
    call: TmuxRequest,
    signal: AbortSignal,
  ) => TmuxReply | Promise<TmuxReply>,
) {
  const endpoint = path.join(dir, "cmd.sock");
  const program = path.join(dir, "tmux");
  writeFileSync(
    program,
    [
      "#!" + process.execPath,
      "const args = process.argv.slice(2);",
      'const input = args.includes("source-file") && args.at(-1) === "-" ? require("node:fs").readFileSync(0,"utf8") : "";',
      'const socket = require("node:net").connect(' +
        JSON.stringify(endpoint) +
        ");",
      'socket.once("connect", () => socket.write(JSON.stringify({args,input,pid:process.pid})+"\\n"));',
      'socket.setEncoding("utf8"); let received = "";',
      'socket.on("data", part => received += part);',
      'socket.once("end", () => { const {code=0,stdout="",stderr=""} = JSON.parse(received); process.stdout.write(stdout); process.stderr.write(stderr); process.exitCode=code; });',
    ].join("\n"),
    { mode: 0o700 },
  );
  const connections = new Set<net.Socket>();
  const failures: unknown[] = [];
  const server = net.createServer((socket) => {
    const lifetime = new AbortController();
    connections.add(socket);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => {
      connections.delete(socket);
      lifetime.abort();
    });
    socket.setEncoding("utf8");
    let request = "";
    const read = async (part: string) => {
      request += part;
      if (!request.endsWith("\n")) return;
      socket.off("data", read);
      try {
        const call: TmuxRequest = JSON.parse(request);
        const reply = await answer(call, lifetime.signal);
        if (!socket.destroyed) socket.end(JSON.stringify(reply));
      } catch (error) {
        failures.push(error);
        socket.end(JSON.stringify({ code: 1, stderr: String(error) }));
      }
    };
    socket.on("data", read);
  });
  await new Promise<void>((resolve, reject) =>
    server.once("error", reject).listen(endpoint, resolve),
  );
  atTestEnd("the tmux command peer", async () => {
    for (const connection of connections) connection.destroy();
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
    if (failures.length)
      throw new AggregateError(
        failures,
        "unexpected tmux fixture request: " + failures.map(String).join(", "),
      );
  });
  return { program, path: dir + path.delimiter + (process.env.PATH ?? "") };
}
