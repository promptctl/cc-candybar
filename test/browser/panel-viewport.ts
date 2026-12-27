import { click, land, until, wheel } from "./runner";

async function measure() {
  const win = globalThis.window;
  const doc = win.document;
  let pressed: string | null = null;
  Object.defineProperty(win, "webkit", {
    value: {
      messageHandlers: {
        panel: {
          postMessage(event: { kind: string; at?: { row: number } }) {
            if (event.kind === "press") pressed = "row " + event.at!.row;
          },
        },
      },
    },
  });
  await import("../../src/window-app/panel.js");
  const bar = doc.querySelector("main")!;
  const body = doc.body;
  const cell = 16;
  await win.metrics(cell, 8);
  const fit = (count: number) =>
    win.present({
      kind: "frame",
      revision: count,
      rows: Array.from({ length: count }, (_, i) => ({
        runs: [
          {
            text: "row " + i,
            attrs: [],
            clickable: true,
            action: "row " + i,
            bg: i % 2 ? "#0000ff" : "#ff0000",
          },
        ],
      })),
    });
  const viewport = win.innerHeight;
  await fit(12);
  const canvas = bar.querySelector("canvas")!;
  const tallHeight = bar.getBoundingClientRect().height;
  const scrollRange = body.scrollHeight - body.clientHeight;
  const content = () => bar.getBoundingClientRect().top + body.scrollTop;
  const before = content();
  await wheel({ x: win.innerWidth / 2, y: viewport / 2 }, 1000);
  await until("last Motion row visible", () => body.scrollTop >= scrollRange);
  const after = content();
  const lastRowVisible = canvas.getBoundingClientRect().bottom <= viewport;
  await click({ x: 10, y: viewport - 8 });
  const ctx = canvas.getContext("2d")!;
  const cellHeights = Array.from(
    { length: 12 },
    (_, i) =>
      ctx.getImageData(1, i * cell + 1, 1, 1).data[i % 2 ? 2 : 0] === 255,
  ).every(Boolean);
  body.scrollTop = 0;
  await fit(2);
  return {
    viewport,
    tallHeight,
    scrollRange,
    barMoved: before !== after,
    lastRowVisible,
    lastRowPressed: pressed,
    cellHeights,
    shortBottom: canvas.getBoundingClientRect().bottom,
  };
}
land(measure().then((result) => JSON.stringify(result)));
