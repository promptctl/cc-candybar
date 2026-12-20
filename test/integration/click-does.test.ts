// [LAW:verifiable-goals] brandon-menus-sjhy.5y2: hovering a button shows a URL
// that says what the click will do. test/integration/click-wire.test.ts pins the words, and
// a pin freezes whatever its author read, so this holds them to the bar's real
// clicks by facts that do not come from the table that wrote them: two different
// clicks on one screen never read alike, a click that acts on the world never
// reads as a session write, and the words change nothing about the click.

import fs from "node:fs";
import path from "node:path";
import { DOOR_GLYPH } from "../../src/config/glyph-library";
import { ABOUT_TOGGLE } from "../../src/config/about-menu";
import { TABS } from "../../src/config/menu-places";
import { EDIT_TOGGLE_ACTION } from "../../src/config/loader/edit-mode";
import {
  DOOR_TOGGLE,
  TAB_KEY,
  tabToggle,
} from "../../src/config/settings-menu";
import { effectsOf } from "../../src/click/read";
import { isBarLink } from "../../src/click/wire";
import {
  linksOf,
  startBar,
  type Bar,
  type DrawnLink,
} from "../../scripts/lib/drive-bar";
import { textOf, type Frame } from "../../src/render/frame";
import { checkoutAt } from "../helpers/checkout";
import { startBarDaemon } from "../helpers/in-worker-daemon";
import { doesOf, longNumbersSaid } from "../helpers/click-words";
import { jestTmpDir } from "../helpers/jest-tmp";
import { WORKER_SHELL } from "../helpers/session-environment";

jest.setTimeout(60_000);

const withoutDoes = (url: string): string => url.replace(/does=[^&]*&/, "");
const barLinks = (rendered: Frame): DrawnLink[] =>
  linksOf(rendered).filter((l) => isBarLink(l.url));

// What a walk clicks ahead of any other new link: what only a click brings into
// view, and these are the frames where different clicks differ least. A confirm
// shows only once armed, and an insert list only from arrange mode, beside the
// segment it inserts after.
const DRAWN_ONLY_AFTER = [
  /\.armed to armed$/,
  /^step edit\.toggle /,
  /^toggle edit\.default\.insert\./,
  /^turn .* to page /,
  /^turn .* (forward|back) a page$/,
];

// Every `2/6` a frame draws: where each paged list stands.
const positionsIn = (rendered: Frame): string[] =>
  textOf(rendered).match(/\d+\/\d+/g) ?? [];

// The positions in `after` that `before` does not hold, counted one for one, so
// a list that moved stands out from the siblings at the same position.
const moved = (before: readonly string[], after: readonly string[]): string[] =>
  before.reduce(
    (rest, p) => rest.filter((q, i) => i !== rest.indexOf(p)),
    [...after],
  );

// A click that turned a page, and the positions the bar drew around it. A link
// that names a page says which; one that turns a list on or back says only the
// direction, since the page it lands on is read when the click arrives.
interface Turn {
  readonly page: number | "forward" | "back";
  readonly before: readonly string[];
  readonly after: readonly string[];
}
interface Walked {
  readonly frames: DrawnLink[][];
  readonly turns: Turn[];
}

// What leaves the part of the menu a walk is in: the door, any tab (opening
// another closes this one), About, the close of a tab’s body, back and arrange,
// which trades the tabs for its own toolbar.
// [LAW:one-source-of-truth] Each pattern is built from the action names the
// menu declares, so a rename moves the walk with it.
const literal = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const stepping = (actions: readonly string[]): RegExp =>
  new RegExp(`^step (${actions.map(literal).join("|")}) `);
const LEAVES_THE_LINE = stepping([
  ABOUT_TOGGLE,
  ...TABS.map(({ member }) => tabToggle(member)),
]);
const LEAVES_A_TAB = new RegExp(
  [
    stepping([DOOR_TOGGLE, EDIT_TOGGLE_ACTION]).source,
    LEAVES_THE_LINE.source,
    `^close ${literal(TAB_KEY)}$`,
    "^go back ",
  ].join("|"),
);
// The clicks a part of the walk may spend before it is a failure: a part ends
// only when it has nothing left to click. Look exposes each renderer’s speed
// controls and its engine options in the same part of the walk.
const CLICKS_PER_PART = 96;

// Every frame a walk of the bar draws. It walks the open door's line and the
// bar, then each tab's body in turn, so what it reaches is every part of the
// menu, whatever order the draw puts them in. Inside a part each click takes a
// link not yet clicked, those first, and the part ends when it has none.
async function walk(bar: Bar): Promise<Walked> {
  await bar.render();
  const opened = (await bar.click(DOOR_GLYPH)).rendered;
  const frames = [barLinks(opened)];
  const turns: Turn[] = [];
  let before = positionsIn(opened);
  const clicked = new Set<string>();
  const follow = async (link: DrawnLink): Promise<void> => {
    const { rendered } = await bar.follow(link.url);
    frames.push(barLinks(rendered));
    const after = positionsIn(rendered);
    const said = doesOf(link.url);
    const page =
      /to page (\d+)/.exec(said)?.[1] ??
      /^turn .* (forward|back) a page$/.exec(said)?.[1];
    if (page !== undefined)
      turns.push({
        page: page === "forward" || page === "back" ? page : Number(page),
        before,
        after,
      });
    before = after;
  };
  const drawn = (pattern: RegExp): DrawnLink | undefined =>
    frames.at(-1)!.find((l) => pattern.test(doesOf(l.url)));
  // [LAW:no-silent-failure] A part that still has a fresh link when its
  // clicks run out fails, rather than ending as if it had covered everything.
  const crawl = async (leaves: RegExp): Promise<void> => {
    for (let n = 0; ; n++) {
      const fresh = frames
        .at(-1)!
        .filter(
          (l) =>
            !clicked.has(l.url) &&
            !/clickMode/.test(doesOf(l.url)) &&
            !leaves.test(doesOf(l.url)),
        );
      const next =
        DRAWN_ONLY_AFTER.flatMap((only) =>
          fresh.filter((l) => only.test(doesOf(l.url))),
        )[0] ?? fresh[0];
      if (next === undefined) return;
      if (n === CLICKS_PER_PART)
        throw new Error(
          `a part of the menu still had links to click after ${CLICKS_PER_PART}: ${fresh.map((l) => doesOf(l.url)).join(" | ")}`,
        );
      clicked.add(next.url);
      await follow(next);
    }
  };
  // About replaces the line. Visit it and come back through the same button.
  const about = stepping([ABOUT_TOGGLE]);
  await follow(drawn(about)!);
  await follow(drawn(about)!);
  await crawl(LEAVES_THE_LINE);
  for (const { member } of TABS) {
    // The way to a tab from wherever the last part left the bar: out of the
    // diagnostics viewer, through the door while it is shut (its click opens
    // and closes alike), onto the tab.
    const tab = stepping([tabToggle(member)]);
    const viewer = drawn(/^close diagnostics$/);
    if (viewer !== undefined) await follow(viewer);
    const door = drawn(stepping([DOOR_TOGGLE]));
    if (drawn(tab) === undefined && door !== undefined) await follow(door);
    const open = drawn(tab);
    if (open === undefined)
      throw new Error(
        `no ${member} tab drawn: ${frames
          .at(-1)!
          .map((l) => doesOf(l.url))
          .join(" | ")}`,
      );
    await follow(open);
    await crawl(LEAVES_A_TAB);
  }
  return { frames, turns };
}

// The example config, where its plugin's path still reads: a bar copies the
// config it is given into a scratch directory.
function pluginConfig(): string {
  const example = path.resolve(__dirname, "../../examples/plugin-deploy.json5");
  const config = path.join(scratchDir("click-does-"), "config.json5");
  fs.writeFileSync(
    config,
    fs
      .readFileSync(example, "utf8")
      .replace("./plugins", () => path.join(path.dirname(example), "plugins")),
  );
  return config;
}

// The scratch directories a run makes live under one worker-owned root, so a
// worker that dies before cleanup leaves a directory the sweep can name.
const scratchRoot = jestTmpDir("fixtures");
fs.mkdirSync(scratchRoot);
const scratchDir = (name: string): string =>
  fs.mkdtempSync(path.join(scratchRoot, name));
afterAll(() => fs.rmSync(scratchRoot, { recursive: true, force: true }));

const plainCheckout = (): string => checkoutAt(scratchDir("click-does-"));
// A git checkout whose path holds a long run of digits, as an agent worktree's
// name can: the bar runs from it, and the words that name it say so.
const digitCheckout = (): string =>
  checkoutAt(scratchDir("click-does-12345678-"));

describe.each([
  ["the default bar", () => null, plainCheckout],
  ["a bar with a plugin's long segment name", pluginConfig, plainCheckout],
  [
    "a bar run from a checkout whose path holds digits",
    () => null,
    digitCheckout,
  ],
])("%s: its links say what their clicks do", (_, config, checkout) => {
  let bar: Bar;
  let frames: DrawnLink[][];
  let turns: Turn[];
  let links: DrawnLink[];

  beforeAll(async () => {
    bar = await startBar(
      {
        width: 160,
        rows: 60,
        config: config(),
        cwd: checkout(),
        ssh: false,
        shell: WORKER_SHELL,
      },
      startBarDaemon,
    );
    ({ frames, turns } = await walk(bar));
    links = [...new Map(frames.flat().map((l) => [l.url, l])).values()];
  });
  afterAll(async () => bar.stop());

  test("the walk reaches a confirm, an insert list and a stepper's two directions", () => {
    const texts = links.map((l) => doesOf(l.url));
    expect(texts).toContain("type /clear and 1 more");
    expect(texts.some((t) => t.startsWith("edit insert:"))).toBe(true);
    expect(texts.some((t) => t.startsWith("reset "))).toBe(true);
    expect(texts.some((t) => /^step .* up by /.test(t))).toBe(true);
    expect(texts.some((t) => /^step .* down by /.test(t))).toBe(true);
  });

  test("a link that names a page lands on the page the bar numbers so", () => {
    expect(turns.length).toBeGreaterThan(0);
    for (const { page, before, after } of turns) {
      const [now, ...more] = moved(before, after);
      expect(more).toEqual([]);
      const landed = Number(now!.split("/")[0]);
      if (page === "forward" || page === "back") {
        // One list moved one page, the way the link said.
        const [was] = moved(after, before);
        expect(landed - Number(was!.split("/")[0])).toBe(
          page === "forward" ? 1 : -1,
        );
      } else {
        expect(landed).toBe(page);
      }
    }
  });

  test("no link's words hold a number the bar never shows", () => {
    expect(links.flatMap((l) => longNumbersSaid(l.url))).toEqual([]);
  });

  test("every bar link says something, in printable ASCII", () => {
    expect(links.filter((l) => doesOf(l.url) === "")).toEqual([]);
    expect(links.filter((l) => !/^[\x21-\x7e]+$/.test(l.url))).toEqual([]);
  });

  test("two different clicks on one screen never read alike", () => {
    const alike = frames.flatMap((frame) => {
      const urls = new Map<string, Set<string>>();
      for (const { url } of frame)
        urls.set(doesOf(url), (urls.get(doesOf(url)) ?? new Set()).add(url));
      return [...urls].filter(([, set]) => set.size > 1).map(([text]) => text);
    });
    expect(alike).toEqual([]);
  });

  test("a click that acts beyond the session never reads as a session write", () => {
    const acting = links.filter((l) =>
      effectsOf(l.url).some(
        (e) =>
          e.verb !== "set-state" &&
          e.verb !== "step-state" &&
          e.verb !== "ring-state" &&
          e.verb !== "turn-page",
      ),
    );
    expect(acting.length).toBeGreaterThan(0);
    expect(
      acting
        .map((l) => doesOf(l.url))
        .filter((t) => /^(set|close|turn) /.test(t)),
    ).toEqual([]);
  });

  test("the words change nothing about the click", () => {
    for (const { url } of links)
      expect(effectsOf(url)).toEqual(effectsOf(withoutDoes(url)));
  });
});
