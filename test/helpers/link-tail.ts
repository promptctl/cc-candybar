import { tailedLink } from "../../src/click/link-tail";
import { linkTailOf } from "../../src/daemon/link-key";
import type { SessionId } from "../../src/daemon/foundations/session-id";

// The fixed key a test's daemon holds, as the daemon holds its key file's,
// and the tail its renderers end each bar link with.
export const TEST_LINK_KEY = Buffer.alloc(32, 7);
export const TEST_LINK_TAIL = linkTailOf(TEST_LINK_KEY);

// `link` as a bar drawn for `session` by the test daemon's renderer draws it.
export const tailed = (link: string, session: SessionId): string =>
  tailedLink(TEST_LINK_TAIL, session)(link);

// A click request for `verb` and its still-encoded `value`, over the link a
// bar drawn for `session` would carry.
export const tailedClick = (verb: string, value: string, session: SessionId) =>
  ({
    kind: "click",
    url: tailed(`cc-candybar://${verb}/${value}`, session),
  }) as const;
