import type { Readable } from "node:stream";

// [LAW:one-source-of-truth] The messages of a stream that ends each one with a
// NUL byte, in order, however the stream chunks them. A stream that ends
// inside a message fails with `unfinished`, never drops its tail.
export async function* nulFrames(stream: Readable, unfinished: string) {
  let pending = "";
  for await (const chunk of stream.setEncoding("utf8")) {
    pending += chunk;
    for (let end = pending.indexOf("\0"); end !== -1; end = pending.indexOf("\0")) {
      yield pending.slice(0, end);
      pending = pending.slice(end + 1);
    }
  }
  if (pending) throw new Error(unfinished);
}
