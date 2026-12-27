import { centre, click, land, until, wheel } from "./runner";

import type { PanelEvent } from "../../src/bar-window/panel-protocol";
const CELL = 16;
async function measure() {
  let revision = 0;
  let pressed: string | null = null;
  Object.defineProperty(window, "webkit", {
    value: {
      messageHandlers: {
        panel: {
          postMessage(e: PanelEvent) {
            if (e.kind === "presented") revision = e.revision;
            if (e.kind === "press") pressed = "row " + e.at.row;
          },
        },
      },
    },
  });
  await import("../../src/window-app/panel.js");
  async function fit(bar: HTMLElement, count: number) {
    window.present({
      kind: "frame",
      revision: count,
      rows: Array.from({ length: count }, (_, index) => ({
        runs: [
          { text: "row " + index, attrs: [], clickable: true, action: "press" },
        ],
      })),
    });
    await until("accepted rows", () => revision === count);
    return Array.from(bar.querySelectorAll<HTMLElement>("button"));
  }
  const bar = document.querySelector("main")!;
  const body = document.body;
  bar.style.lineHeight = `${CELL}px`;
  const viewport = innerHeight;
  // Twelve fitted rows, taller than the viewport.
  const tall = await fit(bar, 12);
  const tallHeight = bar.getBoundingClientRect().height;
  const scrollRange = body.scrollHeight - body.clientHeight;
  // Where the bar stands in the scrolling content, and how tall it is. A scroll
  // moves the viewport over the bar and leaves its place in the content alone.
  // offsetTop cannot show that, since layout does not move with a scroll.
  const content = () =>
    [
      bar.getBoundingClientRect().top + body.scrollTop,
      bar.getBoundingClientRect().height,
    ].join();
  const before = content();
  // A person reaches the last row with the wheel and presses it: the browser
  // scrolls the body and hit-tests the press, as WebKit does in the panel.
  await wheel({ x: innerWidth / 2, y: innerHeight / 2 }, 1000);
  await until(
    "the wheel to scroll the bar to its last row",
    () => body.scrollTop >= scrollRange,
  );
  const after = content();
  const last = tall.at(-1)!;
  const lastRowVisible = last.getBoundingClientRect().bottom <= innerHeight;
  await click(centre(last));
  const cellHeights = tall.every(
    (row) => row.getBoundingClientRect().height === CELL,
  );
  // Two fitted rows in the same viewport: spare space lies above the bar, so
  // its last row stays on the bottom edge.
  body.scrollTop = 0;
  const short = await fit(bar, 2);
  const shortBottom = short.at(-1)!.getBoundingClientRect().bottom;
  return {
    viewport,
    tallHeight,
    scrollRange,
    barMoved: before !== after,
    lastRowVisible,
    lastRowPressed: pressed,
    cellHeights,
    shortBottom,
  };
}

land(measure().then((result) => JSON.stringify(result)));
