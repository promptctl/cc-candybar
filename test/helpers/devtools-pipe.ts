import type { Readable, Writable } from "node:stream";
import { nulFrames } from "./nul-frames";

// The messages of the Chrome DevTools Protocol: an event names its method
// and the session of the target it belongs to, and a command's answer
// carries the command's id with its result or Chrome's refusal.
export type DevtoolsEvent = { method: string; params: Record<string, unknown>; sessionId?: string };
type Reply = { id: number; result: Record<string, unknown> } | { id: number; error: { message: string } };

// The DevTools Protocol over `--remote-debugging-pipe`: Chrome reads commands
// on its fd 3 and writes answers and events on its fd 4, each message one
// JSON text ended by a NUL byte.
// [LAW:no-ambient-temporal-coupling] The session's end is one fact. `ended`
// settles with its reason when Chrome closes the pipe, stops reading it, or
// sends what the protocol cannot hold, or when its user ends it, and every
// command still pending fails with that reason. A wait on anything else the
// session delivers, such as an event, races `ended`.
export function devtoolsPipe(commands: Writable, messages: Readable) {
  let ids = 0;
  const pending = new Map<number, { method: string; resolve: (result: Record<string, unknown>) => void; reject: (error: Error) => void }>();
  const listeners = new Set<(event: DevtoolsEvent) => void>();
  const ended = Promise.withResolvers<Error>();
  let closed: Error | undefined;
  function close(reason: Error) {
    closed ??= reason;
    for (const command of pending.values()) command.reject(closed);
    pending.clear();
    ended.resolve(closed);
  }
  commands.on("error", (error) => close(Error("Chrome stopped reading its DevTools pipe: " + error.message)));
  void (async () => {
    for await (const text of nulFrames(messages, "Chrome closed its DevTools pipe midway through a message")) {
      // [LAW:parse-dont-validate] exception: Chrome is the protocol's one
      // writer, so its messages are read in the shapes the protocol documents.
      const message = JSON.parse(text) as DevtoolsEvent | Reply;
      if ("method" in message) {
        for (const listener of listeners) listener(message);
        continue;
      }
      const command = pending.get(message.id);
      if (!command) throw Error("Chrome answered a command it was not sent: " + text.slice(0, 200));
      pending.delete(message.id);
      if ("error" in message) command.reject(Error(`${command.method}: ${message.error.message}`));
      else command.resolve(message.result);
    }
    throw Error("Chrome closed its DevTools pipe");
  })().catch(close);
  return {
    ended: ended.promise,
    end: close,
    send(method: string, params: object = {}, sessionId?: string): Promise<Record<string, unknown>> {
      if (closed) return Promise.reject(closed);
      const id = ++ids;
      commands.write(JSON.stringify({ id, method, params, sessionId }) + "\0");
      return new Promise((resolve, reject) => pending.set(id, { method, resolve, reject }));
    },
    listen(listener: (event: DevtoolsEvent) => void) {
      listeners.add(listener);
    },
  };
}
