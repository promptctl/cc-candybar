import type { Readable, Writable } from "node:stream";

// One message of the Chrome DevTools Protocol: a command's answer carries
// the command's id, an event carries a method, and either may name the
// session of the target it belongs to.
export type DevtoolsMessage = {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { message: string };
  sessionId?: string;
};

// The DevTools Protocol over `--remote-debugging-pipe`: Chrome reads commands
// on its fd 3 and writes answers and events on its fd 4, each message one
// JSON text ended by a NUL byte.
export function devtoolsPipe(commands: Writable, messages: Readable) {
  let ids = 0;
  const pending = new Map<number, { method: string; resolve: (result: Record<string, unknown>) => void; reject: (error: Error) => void }>();
  const listeners = new Set<(event: DevtoolsMessage) => void>();
  let closed: Error | undefined;
  let buffered = "";
  messages.setEncoding("utf8");
  messages.on("data", (chunk: string) => {
    buffered += chunk;
    for (let end = buffered.indexOf("\0"); end >= 0; end = buffered.indexOf("\0")) {
      const message = JSON.parse(buffered.slice(0, end)) as DevtoolsMessage;
      buffered = buffered.slice(end + 1);
      if (message.id === undefined) {
        for (const listener of listeners) listener(message);
        continue;
      }
      const command = pending.get(message.id)!;
      pending.delete(message.id);
      if (message.error) command.reject(Error(`${command.method}: ${message.error.message}`));
      else command.resolve(message.result!);
    }
  });
  // [LAW:no-silent-failure] A command Chrome can no longer answer fails
  // with the reason, never hangs.
  function close(reason: string) {
    closed ??= Error(reason);
    for (const command of pending.values()) command.reject(closed);
    pending.clear();
  }
  messages.on("close", () => close("Chrome closed its DevTools pipe"));
  commands.on("error", (error) => close("Chrome stopped reading its DevTools pipe: " + error.message));
  return {
    send(method: string, params: object = {}, sessionId?: string): Promise<Record<string, unknown>> {
      if (closed) return Promise.reject(closed);
      const id = ++ids;
      commands.write(JSON.stringify({ id, method, params, sessionId }) + "\0");
      return new Promise((resolve, reject) => pending.set(id, { method, resolve, reject }));
    },
    listen(listener: (event: DevtoolsMessage) => void) {
      listeners.add(listener);
    },
  };
}
