// [LAW:one-source-of-truth] The tail every bar link ends with, as it is
// spelled: the link's URL fragment (RFC 3986 §3.5). Any web page can open a
// `cc-candybar://` link, so a renderer ends each bar link it draws with the
// daemon's id, its own name, the session it was drawn for and the daemon's
// link token, which only the daemon's renderers are handed. The daemon derives
// its part of the tail from its key (src/daemon/link-key.ts), checks it on each
// click and hands the click to the renderer the tail names, the one that can
// read what it drew (src/daemon/click-reading.ts).
//
// [LAW:effects-at-boundaries] Portable: the renderer draws through this
// module wherever it runs, so it holds no key and imports no crypto.

import { isBarLink } from "./wire.js";
import type { SessionId } from "../daemon/foundations/session-id.js";
import type { Asked } from "../utils/outcome.js";

// [LAW:one-source-of-truth] The two characters of a link's tail the URL
// handler reads without opening the link: the mark before it, and the
// separator after the daemon's id. Pinned against the handler by
// scripts/check-protocol.mjs.
const LINK_TAIL_MARK = "#";
const LINK_TAIL_SEPARATOR = "/";

// [LAW:one-source-of-truth] Which daemon a link was drawn for, spelled in the
// link itself: the first field of its tail, `#<id>/…`. A bar drawn over ssh
// is drawn by the remote's daemon and clicked on the machine the terminal is
// on, whose URL handler reads the id to reach the one daemon that can open
// the link (the handler's copy of the spelling is pinned by
// scripts/check-protocol.mjs). The id is 48 bits of a one-way function of the
// key, so it names the key and gives nothing of it away.
export const LINK_KEY_ID_CHARS = 8;
// The base64url alphabet, which is what an id is spelled in.
export const LINK_KEY_ID_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

export const isLinkKeyId = (text: string): boolean =>
  text.length === LINK_KEY_ID_CHARS &&
  [...text].every((c) => LINK_KEY_ID_ALPHABET.includes(c));

// The daemon's part of every bar link's tail: its id, and the token that says
// one of its renderers drew the link.
export interface LinkTail {
  readonly id: string;
  readonly token: string;
}

// What a renderer ends each bar link with, besides the session: the daemon's
// part, and the renderer's own name, which the link's click is handed back to.
export interface RendererTail extends LinkTail {
  readonly renderer: string;
}

// [LAW:one-source-of-truth] A link spelled as it travels: every character
// outside RFC 3986's unreserved and sub-delims, `:@/?`, escaped, and `%` kept
// only where it starts an escape. The OS hands the URL handler a link it has
// already normalized, so the link is drawn as that normalization leaves it,
// and its own `#` is escaped, so the mark before the tail is the only one. A
// lone surrogate is U+FFFD first, so no text a config writes makes the
// escape throw.
export function transitForm(link: string): string {
  return link
    .toWellFormed()
    .replace(
      /%(?![0-9A-Fa-f]{2})|[^A-Za-z0-9\-._~!$&'()*+,;=:@/?%]/gu,
      encodeURIComponent,
    );
}

// [LAW:one-source-of-truth] Where a link's tail begins: the address the bar
// drew, and the fragment after the mark, or null for a link that carries none.
// A link of another scheme carries no tail, so its own `#fragment` stays.
function splitTail(link: string): {
  readonly href: string;
  readonly tail: string | null;
} {
  const mark = isBarLink(link) ? link.lastIndexOf(LINK_TAIL_MARK) : -1;
  return mark === -1
    ? { href: link, tail: null }
    : { href: link.slice(0, mark), tail: link.slice(mark + 1) };
}

// A bar link with its tail removed, for a log or debug dump.
export const untailedLink = (link: string): string => splitTail(link).href;

// [LAW:carrying-cost] How a renderer draws its bar links for `session`: each
// in its transit form, then the tail, every field escaped. The tail is the
// same for every link of the session, so it is spelled once.
export function tailedLink(
  { id, renderer, token }: RendererTail,
  session: SessionId,
): (link: string) => string {
  const tail = `${LINK_TAIL_MARK}${[id, renderer, session, token]
    .map(encodeURIComponent)
    .join(LINK_TAIL_SEPARATOR)}`;
  return (link) => `${transitForm(link)}${tail}`;
}

// A bar link's address and what its tail says, as `tailedLink` wrote it.
export interface ReadLinkTail extends RendererTail {
  readonly href: string;
  readonly session: string;
}

// [LAW:parse-dont-validate] A bar link read back into its address and its
// tail's fields, or why it carries no tail `tailedLink` could have written.
export function readLinkTail(link: string): Asked<ReadLinkTail> {
  const failed = (reason: string): Asked<ReadLinkTail> => ({
    kind: "failed",
    reason,
  });
  const { href, tail } = splitTail(link);
  if (tail === null)
    return failed("the link carries no token: the bar did not draw it");
  let fields: string[];
  try {
    fields = tail.split(LINK_TAIL_SEPARATOR).map(decodeURIComponent);
  } catch (error) {
    return failed(`the link's tail is not escaped: ${String(error)}`);
  }
  // [LAW:parse-dont-validate] Each field read is the proof it is there.
  const [id, renderer, session, token, ...more] = fields;
  if (
    id === undefined ||
    renderer === undefined ||
    session === undefined ||
    token === undefined ||
    more.length > 0
  )
    return failed(
      `the link's tail holds ${fields.length} fields, not a daemon's id, a renderer, a session and a token: a build before this one drew it, and the bar's next redraw draws it anew, or it was changed after the bar drew it`,
    );
  return { kind: "ok", value: { href, id, renderer, session, token } };
}
