import { controls, device } from "../../src/window-app/controls.js";
import { partKey } from "../../src/render/part.js";
import type { PanelRow, PanelRun } from "../../src/render/picture.js";
import { handClock, land, motionLayerOf } from "./runner";

const label = "Shatter & Assemble";
function row(
  role: PanelRow["role"],
  text: string,
  action: string,
  split = false,
): PanelRow {
  return {
    role,
    runs: (split ? [...text] : [text]).map((text, index) => ({
      [partKey]: { kind: "body", key: action },
      text,
      attrs: [],
      clickable: true,
      action,
      fg: "#ffffff",
      bg: index % 2 ? "#0000ff" : "#ff0000",
    })),
  };
}

async function exercise() {
  const style = document.createElement("link");
  style.rel = "stylesheet";
  style.href = "panel.css";
  const loaded = new Promise<void>(
    (resolve) => (style.onload = () => resolve()),
  );
  document.head.append(style);
  const gpu = await device();
  await loaded;
  const bar = document.body.appendChild(document.createElement("main"));
  bar.style.cssText = "font-size:16px;line-height:22px";
  await document.fonts.load(getComputedStyle(bar).font, label);
  const clock = handClock();
  const panel = controls(
    bar,
    gpu,
    () => {},
    (error) => {
      throw error;
    },
    clock.clock,
  );
  const at = (x: number, y: number) => {
    const box = bar.getBoundingClientRect();
    return panel.hit(box.left + x, box.top + y);
  };
  // Equal-looking, unnamed links still address different original runs
  // when a sample coalesces them.
  const link = (text: string): PanelRun => ({
    text,
    attrs: [],
    clickable: true,
  });
  panel.show([{ runs: [link("ABCD")] }], [{ runs: [link("AB"), link("CD")] }]);
  clock.turn(16);
  const links = [5, 33].map((x) => at(x, 11)?.at.run);

  function pixel(x: number, y: number) {
    const canvas = motionLayerOf(bar);
    const scale = canvas.width / bar.getBoundingClientRect().width;
    return canvas.getContext("2d")!.getImageData(x * scale, y * scale, 1, 1)
      .data;
  }
  const colorAt = (x: number) => {
    const [red, , blue, alpha] = pixel(x, 2);
    if (alpha !== 255) throw Error("A transparent hole opened in the menu");
    return red! > blue! ? "red" : "blue";
  };
  // The first logical Hebrew link is on the right. Its paint and
  // activation have to agree even when a label changes direction.
  panel.show([
    {
      runs: [
        { ...link("אב"), bg: "#ff0000" },
        { ...link("גד"), bg: "#0000ff" },
      ],
    },
  ]);
  clock.turn(16);
  const width = bar.querySelector("button")!.getBoundingClientRect().width;
  const rtl = [width - 3, 3].map((x) => [at(x, 11)?.at.run, colorAt(x)]);
  const concealed = (text: string): PanelRun => ({
    ...link(text),
    attrs: ["conceal", "strike"],
    underline: "single",
    underlineColor: "#ff0000",
  });
  bar.style.colorScheme = "light";
  panel.show([{ runs: [concealed("AB"), concealed("CD")] }]);
  clock.turn(16);
  const light = pixel(25, 2)[0]!;
  bar.style.colorScheme = "dark";
  panel.refit();
  clock.turn(16);
  const dark = pixel(25, 2)[0]!;
  const themeChanged = light > dark;
  for (let y = 1; y < 21; y++) {
    const [red, green] = pixel(25, y);
    if (red !== green) throw Error("A concealed decoration is visible");
  }

  // A Powerline triangle overhangs its advance. Across this join the
  // second triangle and the field to its left share one red color.
  panel.show([
    {
      runs: [
        { ...link("\ue0b0"), bg: "#ff0000", fg: "#000000" },
        { ...link("\ue0b0"), bg: "#0000ff", fg: "#ff0000" },
      ],
    },
  ]);
  clock.turn(16);
  const seam = bar.querySelector("button")!.getBoundingClientRect().width / 2;
  if (pixel(Math.floor(seam) - 1, 4)[0]! < 240)
    throw Error("Dark seam between join glyphs");

  const menu = row("menu", label, "shatter");
  const body = row("bar", "Candy Sample", "piece");
  const original = [menu, body];
  panel.show(original);
  clock.turn(16);
  const button = bar.querySelector('[data-action="shatter"]');
  const effect = { id: "shatter", seed: 9, barRows: [1] };
  panel.show(original, original, undefined, effect);
  clock.turn(50);
  const moved = !panel.idle() && !at(50, 33);
  const split = row("menu", label, "shatter", true);
  const replay = row("menu", "Replay", "replay");
  const changed = [menu, replay, body];

  // [LAW:behavior-not-structure] Admit a menu at the former bar index
  // during assembly. Exercise both sampled ink and a newly fitted view.
  for (let frame = 0; frame < 50; frame++) {
    const paint = frame % 2 === 0;
    const rows = [
      paint ? split : menu,
      replay,
      paint ? row("bar", "Candy Sample", "piece", true) : body,
    ];
    panel.sample(() =>
      panel.show(rows, frame % 3 ? changed : rows, undefined, effect),
    );
    clock.turn(40);
    if (
      bar.querySelector('[data-action="shatter"]') !== button ||
      at(160, 11)?.action !== "shatter" ||
      at(30, 33)?.action !== "replay"
    )
      throw Error(
        "A live menu control moved or lost its action on frame " + frame,
      );
    if (colorAt(14) !== (paint ? "blue" : "red"))
      throw Error("The second glyph kept stale paint on frame " + frame);
  }
  const idle = panel.idle() && at(50, 55)?.action === "piece";
  panel.dispose();
  return JSON.stringify({
    links,
    rtl,
    themeChanged,
    moved,
    idle,
  });
}

land(exercise());
