// Every bar link a renderer draws ends with its daemon's id, the session it
// was drawn for and the daemon's link token, and the host reads a click only
// through that tail: a link without the token reaches no renderer, and its
// sender is told why.

import {
  LINK_KEY_ID_CHARS,
  tailedLink,
  transitForm,
  unprovenLink,
} from "../../src/click/link-tail";
import { linkKeyId, linkTailOf } from "../../src/daemon/link-key";
import { effectsUrl, VERB_COPY } from "../../src/click/wire";
import { effectsOf } from "../../src/click/read";
import { openLink, parseClick } from "../../src/daemon/click-reading";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { TEST_LINK_KEY, TEST_LINK_TAIL, tailed } from "../helpers/link-tail";

const COPY = effectsUrl([{ verb: VERB_COPY, args: ["rm -rf ~"] }]);
const S = sessionIdOf("session# ✓");
const OWN = { kind: "ok", value: TEST_LINK_TAIL } as const;

describe("a link the bar draws", () => {
  test("opens to its address and the session it was drawn for", () => {
    expect(parseClick(tailed(COPY, S), OWN)).toEqual({
      kind: "link",
      href: COPY,
      session: S,
    });
  });

  // The URL handler app reads the daemon from the link without opening it:
  // the tail's first field, up to the first `/` after the last `#`. Its copy
  // of that rule (url-handler/main.swift) rests on this spelling.
  test("names its daemon in the first field of its tail", () => {
    const link = tailed(COPY, S);
    const tail = link.slice(link.lastIndexOf("#") + 1);
    const id = tail.slice(0, tail.indexOf("/"));
    expect(id).toBe(linkKeyId(TEST_LINK_KEY));
    expect(id).toMatch(new RegExp(`^[A-Za-z0-9_-]{${LINK_KEY_ID_CHARS}}$`));
  });

  test("a key's id is its own, and gives none of the key away", () => {
    expect(linkKeyId(Buffer.alloc(32, 1))).not.toBe(
      linkKeyId(Buffer.alloc(32, 2)),
    );
    expect(linkKeyId(Buffer.alloc(32, 1))).toBe(linkKeyId(Buffer.alloc(32, 1)));
  });

  // The OS normalizes a URL before the handler app forwards it, so the link
  // is drawn as that normalization leaves it.
  test.each([
    ["a drawn click", COPY],
    ["spaces, a hash and brackets", "cc-candybar://hello world#[x]"],
    ["a bare percent", "cc-candybar://100%/x%2"],
    ["text past ASCII", "cc-candybar://copy/café ✓ 🍬"],
    ["a lone surrogate", "cc-candybar://copy/a\uD800b"],
  ])(
    "drawn with %s, is a URL the WHATWG parser leaves as it is",
    (_, link) => {
      const drawn = tailed(link, S);
      expect(new URL(drawn).href).toBe(drawn);
      expect(openLink(drawn, TEST_LINK_TAIL)).toEqual({
        kind: "ok",
        value: { href: transitForm(link), session: S },
      });
    },
  );

  test("keeps what an effect list says when its readers take the tail off", () => {
    const drawn = tailed(COPY, S);
    expect(transitForm(COPY)).toBe(COPY);
    expect(unprovenLink(drawn)).toBe(COPY);
    expect(effectsOf(drawn)).toEqual([{ verb: VERB_COPY, args: ["rm -rf ~"] }]);
  });

  // The token is fixed by the key, so the daemon that reads the key file
  // again after a restart opens a link still in scrollback.
  test("opens after its daemon restarts over the same key", () => {
    const drawn = tailed(COPY, S);
    const restarted = linkTailOf(Buffer.from(TEST_LINK_KEY));
    expect(restarted).toEqual(TEST_LINK_TAIL);
    expect(openLink(drawn, restarted)).toMatchObject({ kind: "ok" });
  });

  test("a key that is not 32 bytes draws no tail", () => {
    expect(() => linkTailOf(Buffer.alloc(16, 7))).toThrow(/32 bytes, got 16/);
  });
});

describe("a link the bar did not draw", () => {
  const drawn = tailed(COPY, S);
  const refused = (url: string) => parseClick(url, OWN);
  const tailOf = (link: string) =>
    link.slice(link.lastIndexOf("#") + 1).split("/");
  const retailed = (fields: readonly string[]) =>
    `${unprovenLink(drawn)}#${fields.join("/")}`;

  test("with no tail, as a web page would make one, is refused saying so", () => {
    expect(refused(COPY)).toEqual({
      kind: "refused",
      problem: expect.stringContaining("the link carries no token"),
    });
  });

  test("with a token that is not this daemon's is refused", () => {
    const [id, session, token] = tailOf(drawn) as [string, string, string];
    for (const forged of [
      `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`,
      `${token}A`,
      token.slice(1),
      "",
    ])
      expect(refused(retailed([id, session, forged]))).toEqual({
        kind: "refused",
        problem: expect.stringContaining(
          "the link does not carry this daemon's token",
        ),
      });
  });

  test("with a field past its token is refused", () => {
    expect(refused(`${drawn}/more`)).toEqual({
      kind: "refused",
      problem: expect.stringContaining("does not carry this daemon's token"),
    });
  });

  test("drawn by another daemon is refused, naming both daemons", () => {
    const otherKey = Buffer.alloc(32, 9);
    const other = tailedLink(COPY, S, linkTailOf(otherKey));
    expect(refused(other)).toEqual({
      kind: "refused",
      problem: expect.stringContaining(
        `names daemon ${linkKeyId(otherKey)}, not this one (${linkKeyId(TEST_LINK_KEY)})`,
      ),
    });
  });

  test("claiming this daemon's id with another daemon's token is refused", () => {
    const other = tailedLink(COPY, S, linkTailOf(Buffer.alloc(32, 9)));
    const claimed = other.replace(
      linkKeyId(Buffer.alloc(32, 9)),
      linkKeyId(TEST_LINK_KEY),
    );
    expect(refused(claimed)).toEqual({
      kind: "refused",
      problem: expect.stringContaining("does not carry this daemon's token"),
    });
  });

  test.each(["", "short", "AbCd-_1!", "AbCd-_123"])(
    "a tail opening with %j is no daemon id",
    (id) => {
      const [, session, token] = tailOf(drawn) as [string, string, string];
      expect(refused(retailed([id, session, token]))).toEqual({
        kind: "refused",
        problem: expect.stringContaining("does not begin with the id"),
      });
    },
  );

  test.each([
    ["no JSON", "%7Bnot"],
    ["no session id", encodeURIComponent(JSON.stringify(42))],
    ["an empty session", encodeURIComponent(JSON.stringify(""))],
  ])("with %s where its session goes is refused", (_, session) => {
    const [id, , token] = tailOf(drawn) as [string, string, string];
    expect(refused(retailed([id, session, token]))).toEqual({
      kind: "refused",
      problem: expect.stringContaining("the link's session"),
    });
  });

  test("is refused with the reason the host has no tail of its own", () => {
    expect(parseClick(drawn, { kind: "failed", reason: "no key" })).toEqual({
      kind: "refused",
      problem: "no key",
    });
  });

  test("of another scheme is refused before its tail is read", () => {
    expect(parseClick("https://example.test/#x", OWN)).toEqual({
      kind: "refused",
      problem: expect.stringContaining("expected a cc-candybar:// link"),
    });
  });
});

test("a retired status-line range cannot bypass the tail check", () => {
  const range = "cc-candybar://tmux-status-click/sock/3/r1";
  expect(parseClick(range, OWN)).toEqual({
    kind: "refused",
    problem: expect.stringContaining("the link carries no token"),
  });
});
