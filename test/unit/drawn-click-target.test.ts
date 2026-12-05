import { ColorSpec, RichText, Segment, Style } from "@promptctl/rich-js";
import { effectsUrl, VERB_COPY, VERB_SET_STATE } from "../../src/click/wire";
import {
  DISCLOSURE_CLOSED,
  DISCLOSURE_GLYPH_CLOSE,
} from "../../src/config/disclosure";
import { parseClick } from "../../src/daemon/click-reading";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { encodedAnswer, placedFrame } from "../../src/render/answer";
import { disclosureCloseFragment } from "../../src/render/disclosure-close";
import { readClick } from "../../src/renderer/click";
import { runLines } from "../../src/render/frame";
import { RENDER_THEME, resolvedStyle } from "../../src/render/rich-theme";
import { createCcCandybarEngine } from "../../src/template-engine/engine";
import { heldCell } from "../../src/template-engine/layout";
import { TEST_LINK_TAIL, tailed } from "../helpers/link-tail";
import { TEST_ENGINE } from "../helpers/test-engine";

const SESSION = sessionIdOf("session");
const CLOSE = DISCLOSURE_GLYPH_CLOSE;
const KEY = "groups.details";
const ACTION = {
  kind: "action",
  effects: [{
    verb: VERB_SET_STATE,
    args: [SESSION, KEY, DISCLOSURE_CLOSED],
  }],
} as const;

function runs(fragments: readonly RichText[]) {
  const text = RichText.fromFragments(fragments);
  const segments = [...text.render({ maxWidth: 80, theme: RENDER_THEME })];
  return runLines([...Segment.simplify(segments)], null).flat();
}

const template = (source: string, scope: object) =>
  createCcCandybarEngine(TEST_ENGINE).parse(source).evaluate(scope);

test("adjacent equivalent close targets retain one action and a different key retains its own", () => {
  const control = disclosureCloseFragment(SESSION, KEY);
  const other = disclosureCloseFragment(SESSION, "groups.other");
  // Copies of an existing run body have no per-draw action lookup.
  expect(runs([control, control.copy(), other])).toEqual([
    { text: CLOSE + CLOSE, link: ACTION },
    {
      text: CLOSE,
      link: {
        kind: "action",
        effects: [{
          verb: VERB_SET_STATE,
          args: [SESSION, "groups.other", DISCLOSURE_CLOSED],
        }],
      },
    },
  ]);
  expect(
    runs(template('{{ bold (style "underline" .control) }}', { control })),
  ).toEqual([{ text: CLOSE, link: ACTION }]);
});

test("an authored href cannot acquire or resurrect the generated target", () => {
  const control = disclosureCloseFragment(SESSION, KEY);
  const marker = resolvedStyle(control.style).link;
  if (marker === undefined)
    throw new Error("test needs the carrier Style.link");
  const external = "https://example.test/page?query=%2B#section";
  const osc = `\u001b${marker}`;
  const scope = { control, marker, external, osc, spec: `bold link ${marker}` };

  for (const expression of [
    "{{ link .marker .control }}",
    "{{ link .marker (link .external .control) }}",
    "{{ link .marker (style .spec .control) }}",
    "{{ style .spec .control }}",
    "{{ link .osc .control }}",
  ]) {
    expect(runs([control, ...template(expression, scope)])).toEqual([
      { text: CLOSE, link: ACTION },
      { text: CLOSE, link: { kind: "href", url: marker } },
    ]);
  }
  expect(runs(template("{{ link .external .control }}", scope))).toEqual([
    { text: CLOSE, link: external },
  ]);
  expect(
    runs([new RichText(CLOSE, { style: new Style({ link: marker }) })]),
  ).toEqual([{ text: CLOSE }]);
});

test("named style overlays keep the original safe href and a held placement carries no target", () => {
  const ordinary = new RichText("external", { style: "bright_white" });
  const url = "https://example.test/%2B#x";
  expect(
    runs(template("{{ link .url .ordinary }}", { url, ordinary })),
  ).toEqual([{ text: "external", link: url }]);
  const control = disclosureCloseFragment(SESSION, KEY);
  const held = heldCell({
    text: control,
    placement: {
      id: "menu",
      effect: "none",
      ground: ColorSpec.parse("#000000").getTruecolor(),
    },
  });
  expect(runs([held.text])).toEqual([{ text: CLOSE }]);
});

test("the renderer tails the generated control and an authored link alike, and reads each back as the click it drew", () => {
  const raw = effectsUrl(ACTION.effects);
  const control = disclosureCloseFragment(SESSION, KEY);
  const copy = "cc-candybar://copy/literal%20text";
  const authored = template('{{ link .copy "literal" }}', { copy });
  const answer = encodedAnswer(
    placedFrame(
      {
        depth: "none",
        rows: [{ kind: "bar", runs: runs([control, ...authored]) }],
        nextChange: Infinity,
        motion: "still",
        pending: [],
      },
      (href) => tailed(href, SESSION),
    ),
    "frame",
  );
  const drawn = tailed(raw, SESSION);
  const authoredLink = tailed(copy, SESSION);
  expect(JSON.parse(answer).frame.rows[0]?.runs).toEqual([
    { text: CLOSE, link: drawn },
    { text: "literal", link: authoredLink },
  ]);
  // The daemon opens each for the session it was drawn in, and the renderer
  // reads what it means.
  const clicked = (link: string) => {
    const opened = parseClick(link, { kind: "ok", value: TEST_LINK_TAIL });
    if (opened.kind !== "link") throw new Error(opened.problem);
    expect(opened.session).toBe(SESSION);
    return readClick({ link: opened.href, session: opened.session }, []);
  };
  expect(clicked(drawn)).toMatchObject({
    scope: "session",
    session: SESSION,
    steps: [
      {
        kind: "state-writes",
        writes: [{ verb: VERB_SET_STATE, args: [KEY, DISCLOSURE_CLOSED] }],
      },
    ],
  });
  expect(clicked(authoredLink)).toMatchObject({
    scope: "global",
    session: SESSION,
    steps: [{ kind: "global", verb: VERB_COPY, value: "literal text" }],
  });
});

// The tail names the one session a click acts for, and an effect's own
// argument cannot switch it.
test("a link whose action names another session than its tail is refused", () => {
  const link = effectsUrl([
    { verb: VERB_SET_STATE, args: ["another-session", KEY, DISCLOSURE_CLOSED] },
  ]);
  expect(() => readClick({ link, session: SESSION }, [])).toThrow(
    "the link's action and its frame name different sessions",
  );
});
