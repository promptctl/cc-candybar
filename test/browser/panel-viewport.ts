import { centre, click, land, mouse, until } from "./runner";

// The panel's page, laid out by its own stylesheet. The body is the viewport;
// the bar lays out every fitted row at the terminal's cell height, whatever
// part of it the viewport holds. This probe reads layout only: it opens no
// window and draws no canvas.
const CELL = 16;

function fit(bar: HTMLElement, count: number): HTMLElement[] {
  bar.replaceChildren();
  return Array.from({ length: count }, (_, index) => {
    const row = document.createElement("div");
    row.className = "row";
    row.textContent = `row ${index}`;
    bar.append(row);
    return row;
  });
}

async function measure() {
  const bar = document.querySelector("main")!;
  const body = document.body;
  bar.style.lineHeight = `${CELL}px`;
  const viewport = innerHeight;
  // Twelve fitted rows, taller than the viewport.
  const tall = fit(bar, 12);
  const tallHeight = bar.getBoundingClientRect().height;
  const scrollRange = body.scrollHeight - body.clientHeight;
  // Where the bar stands in the scrolling content, and how tall it is. A scroll
  // moves the viewport over the bar and leaves its place in the content alone.
  // offsetTop cannot show that, since layout does not move with a scroll.
  const content = () =>
    [bar.getBoundingClientRect().top + body.scrollTop, bar.getBoundingClientRect().height].join();
  const before = content();
  // A person reaches the last row with the wheel and presses it: the browser
  // scrolls the body and hit-tests the press, as WebKit does in the panel.
  await mouse({ type: "mouseWheel", x: innerWidth / 2, y: innerHeight / 2, deltaX: 0, deltaY: 1000 });
  await until("the wheel to scroll the bar to its last row", () => body.scrollTop >= scrollRange);
  const after = content();
  const last = tall.at(-1)!;
  const lastRowVisible = last.getBoundingClientRect().bottom <= innerHeight;
  let pressed: string | null = null;
  document.addEventListener("pointerdown", (event) => (pressed = (event.target as Element).textContent), { once: true });
  await click(centre(last));
  const cellHeights = tall.every((row) => row.getBoundingClientRect().height === CELL);
  // Two fitted rows in the same viewport: spare space lies above the bar, so
  // its last row stays on the bottom edge.
  body.scrollTop = 0;
  const short = fit(bar, 2);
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
