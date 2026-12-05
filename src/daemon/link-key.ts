// [LAW:effects-at-boundaries] The daemon's link key, and the tail it gives
// every bar link (src/click/link-tail.ts). The key is stable across
// restarts, and the id and the token are fixed by it, so a link still in
// scrollback opens after the daemon that drew it is gone.

import fs from "node:fs";
import path from "node:path";
import { createHmac, randomBytes } from "node:crypto";
import { LINK_KEY_ID_CHARS, type LinkTail } from "../click/link-tail.js";
import type { Asked } from "../utils/outcome.js";
import { publishByLink } from "../utils/atomic-write.js";
import { quietLogger, type DaemonLogger } from "../utils/logger.js";

// The key file holds this many random bytes.
export const LINK_KEY_BYTES = 32;

const LINK_KEY_ID_DOMAIN = "cc-candybar link key id";
// The token is 96 bits, so no page can find it by opening links in turn.
const LINK_TOKEN_BYTES = 12;
const LINK_TOKEN_DOMAIN = "cc-candybar link token";

// Spelled from base64 by hand, because the page's Buffer has no base64url.
function base64url(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

export function linkKeyId(key: Buffer): string {
  const digest = createHmac("sha256", key).update(LINK_KEY_ID_DOMAIN).digest();
  return base64url(digest.subarray(0, (LINK_KEY_ID_CHARS * 3) / 4));
}

// The tail the key gives every bar link: the key's id, and its token, a
// one-way function of the key that no page can know.
export function linkTailOf(key: Buffer): LinkTail {
  const token = createHmac("sha256", key).update(LINK_TOKEN_DOMAIN).digest();
  return {
    id: linkKeyId(key),
    token: base64url(token.subarray(0, LINK_TOKEN_BYTES)),
  };
}

// [LAW:one-source-of-truth] The tail of the key `key` serves, derived once
// for each key it serves rather than at every click and renderer boot.
export function linkTailFrom(key: () => Asked<Buffer>): () => Asked<LinkTail> {
  let derived: { readonly key: Buffer; readonly tail: LinkTail } | undefined;
  return () => {
    const read = key();
    if (read.kind === "failed") return read;
    if (derived?.key !== read.value)
      derived = { key: read.value, tail: linkTailOf(read.value) };
    return { kind: "ok", value: derived.tail };
  };
}

export function linkKeyFile(dir: string): string {
  return path.join(dir, "link.key");
}

// [LAW:one-source-of-truth] First use reads the file and retains its key
// for every renderer's boot and every click. An unsuccessful read is retried
// at the next use, so removing a broken file recovers clicks without
// restarting the daemon. A renderer takes the tail as it starts, so one that
// started without it draws links again only once the daemon restarts.
export function linkKeyFromFile(
  file: string,
  log: DaemonLogger = quietLogger,
): () => Asked<Buffer> {
  let key: Buffer | undefined;
  return () => {
    try {
      key ??= readOrCreate(file, log);
      return { kind: "ok", value: key };
    } catch (e) {
      return { kind: "failed", reason: (e as Error).message };
    }
  };
}

// The key on disk, made first when there is none: a state directory that
// cannot be written still serves the key it holds.
// [LAW:no-silent-failure] A key file of the wrong length is refused loudly,
// naming the file, never replaced: a replaced key silently voids every link
// already drawn.
function readOrCreate(file: string, log: DaemonLogger): Buffer {
  let key: Buffer;
  try {
    key = fs.readFileSync(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    create(file, log);
    key = fs.readFileSync(file);
  }
  if (key.length !== LINK_KEY_BYTES) {
    throw new Error(
      `link key ${file} holds ${key.length} bytes, not ${LINK_KEY_BYTES}: remove it and a new one is made (links drawn before then stop working)`,
    );
  }
  return key;
}

// [LAW:no-ambient-temporal-coupling] Published by link: a key lands whole or
// finds one already there, so a racer never reads a key half written, and
// every racer, published or taken, ends on the key that landed. Readable by
// this user alone: whoever holds it can forge a link that runs a program.
function create(file: string, log: DaemonLogger): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const { leftover } = publishByLink(file, randomBytes(LINK_KEY_BYTES), 0o600);
  if (leftover !== null) log("warn", `link key: ${leftover}`);
}
