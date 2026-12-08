import { spawn } from "node:child_process";
import { once } from "node:events";
import type { Readable } from "node:stream";
import { shellWord } from "../../src/shell-word";
import { statusHook } from "../../scripts/lib/hook-data";
import { testAnswer } from "./test-end";

// One persistent shell, with a fresh real statusline invocation per hook. The
// NUL delimiter preserves the complete ANSI answer, including newline rows.
const STATUS_LOOP = `set -eu
[ -n "$SSH_CONNECTION" ]
cd "$1"
shift
printf 'ready\\000'
while IFS= read -r hook; do
  printf '%s\\n' "$hook" | "$@"
  printf '\\000'
done`;

async function* answers(output: Readable) {
  let pending = "";
  for await (const chunk of output.setEncoding("utf8")) {
    pending += chunk;
    let end: number;
    while ((end = pending.indexOf("\0")) !== -1) {
      yield pending.slice(0, end);
      pending = pending.slice(end + 1);
    }
  }
  if (pending) throw new Error("terminal ended midway through a statusline");
}

export function restartTerminal(
  cwd: string,
  config: string,
  command: string[],
  isolated: NodeJS.ProcessEnv,
  loopback: boolean,
) {
  const args = [
    "-c",
    STATUS_LOOP,
    "candybar-statusline",
    cwd,
    ...command,
    "--config",
    config,
  ];
  // Whitelist the remote environment explicitly. The SSH login supplies
  // its own SSH_CONNECTION. Source, private socket and fixture use the
  // loopback machine's shared filesystem.
  const variables = Object.entries(isolated).filter(
    ([k]) =>
      [
        "HOME",
        "PATH",
        "CLAUDE_CONFIG_DIR",
        "CC_CANDYBAR_SOCKET",
        "CC_CANDYBAR_NAME",
      ].includes(k) || k.startsWith("XDG_"),
  );
  const envArgs = variables.map(([k, v]) => `${k}=${v}`);
  const shell = loopback
    ? spawn("ssh", [
        "-T",
        "-o",
        "BatchMode=yes",
        "-o",
        "StrictHostKeyChecking=yes",
        "-o",
        "ConnectTimeout=5",
        "localhost",
        'exec env -i "SSH_CONNECTION=$SSH_CONNECTION" ' +
          [...envArgs, "/bin/sh", ...args].map(shellWord).join(" "),
      ])
    : spawn("/bin/sh", args, {
        env: {
          ...Object.fromEntries(variables),
          SSH_CONNECTION: "127.0.0.1 1000 127.0.0.1 22",
        },
      });
  const ended = once(shell, "close");
  void ended.catch(() => {});
  const lines = answers(shell.stdout);
  let errors = "";
  shell.stderr.setEncoding("utf8").on("data", (text) => {
    errors += text;
  });
  // stdin can close between issuing the hook and receiving the process exit.
  shell.stdin.on("error", (error) => {
    errors += error.message;
  });
  async function read() {
    const next = await testAnswer(
      lines.next(),
      () => `terminal statusline: ${errors}`,
    );
    if (next.done)
      throw new Error("terminal ended before answering: " + errors);
    return next.value;
  }
  return {
    ready: read,
    async request(index: number) {
      const marker = `nonce-${index}-end`;
      const hook = {
        ...statusHook("ssh-restart", cwd, cwd + "/ssh.jsonl"),
        model: { id: marker, display_name: marker },
      };
      shell.stdin.write(JSON.stringify(hook) + "\n");
      const output = await read();
      return { marker, fresh: output.includes(marker), output };
    },
    async close() {
      shell.stdin.end();
      try {
        const [code] = await testAnswer(ended, "the terminal shell to exit");
        if (code !== 0)
          throw new Error("terminal exit " + String(code) + ": " + errors);
      } finally {
        shell.kill();
      }
    },
  };
}
