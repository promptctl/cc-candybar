import type { Frame } from "@promptctl/motion";
import { controls, device } from "../../src/window-app/controls.js";
import { partKey } from "../../src/render/part.js";
import type { PanelRow, PanelRun } from "../../src/render/picture.js";
import { handClock, land } from "./runner";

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
  let current: Frame<string>;
  const panel = controls(
    bar,
    gpu,
    (frame) => {
      if (frame) current = frame;
    },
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
    const canvas = bar.querySelector<HTMLCanvasElement>(
      "canvas[data-motion-view]",
    )!;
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

  // One fitted segment can wrap, change fonts and contain several links.
  // Address clicks by the original runs even when Shimmer splits the first.
  const git = { kind: "body", key: "git" } as const;
  const branch: PanelRun = {
    ...link("main"),
    [partKey]: git,
    action: "branch",
    attrs: ["bold"],
    bg: "#ff0000",
  };
  const gap: PanelRun = {
    text: "  ",
    [partKey]: git,
    attrs: [],
    clickable: false,
  };
  const sync: PanelRun = {
    ...link("sync"),
    [partKey]: git,
    action: "sync",
    attrs: ["italic"],
    underline: "single",
    bg: "#0000ff",
  };
  const wrapped: PanelRow = {
    role: "bar",
    runs: [
      { ...branch, text: "log", action: "history" },
      { ...gap, text: " ", [partKey]: { kind: "join", left: "git" } },
    ],
  };
  const fitted: PanelRow[] = [
    { role: "bar", runs: [branch, gap, sync] },
    wrapped,
  ];
  const painted: PanelRow[] = [
    {
      role: "bar",
      runs: [
        { ...branch, text: "ma" },
        { ...branch, text: "in", bg: "#0000ff" },
        gap,
        sync,
      ],
    },
    wrapped,
  ];
  function inspectGit() {
    return {
      keys: current.pieces.map((piece) => piece.key),
      targets: [
        [30, 11],
        [75, 11],
        [8, 33],
      ].map(([x, y]) => {
        const hit = at(x!, y!);
        return [hit?.action, hit?.at.row, hit?.at.run, hit?.clickable];
      }),
      disabled: !!at(48, 11)?.clickable,
      outside: !!at(75, 33),
      colors: [4, 30, 75].map(colorAt),
    };
  }
  panel.show(fitted);
  clock.turn(16);
  const before = inspectGit();
  const preview = { id: "shatter", seed: 5, barRows: [0, 1] };
  panel.show(fitted, fitted, undefined, preview);
  clock.turn(50);
  const flying = !panel.idle();
  for (let frame = 0; frame < 50; frame++) {
    panel.sample(() =>
      panel.show(frame % 2 ? painted : fitted, fitted, undefined, preview),
    );
    clock.turn(40);
  }
  const after = inspectGit();
  const settled = panel.idle();

  const menu = row("menu", label, "shatter");
  const body = row("bar", "Candy Sample", "piece");
  const original = [menu, body];
  panel.show(original);
  clock.turn(16);
  const button = bar.querySelector('[data-action="shatter"]');
  const effect = { id: "shatter", seed: 9, barRows: [1] };
  panel.show(original, original, undefined, effect);
  clock.turn(50);
  const stage = bar.querySelector<HTMLCanvasElement>("canvas[data-shatter]")!;
  const context = stage.getContext("webgl2")!;
  if (stage.width <= 1 || stage.height <= 1 || context.isContextLost())
    throw Error("The running preview has no drawing buffer");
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
  if (stage.width !== 1 || stage.height !== 1 || context.isContextLost())
    throw Error(
      "The idle preview held a panel-sized buffer or lost its context",
    );
  // Two menus hung from the same placement can be opened in either order.
  const drop = (name: string): PanelRow => ({
    role: "menu",
    runs: [
      {
        ...row("menu", name, name).runs[0]!,
        [partKey]: { kind: "body", key: "tester", menuRow: name },
      },
    ],
  });
  const lower = drop("endcaps");
  panel.show([lower, body]);
  clock.turn(16);
  const retained = bar.querySelector('[data-action="endcaps"]');
  for (const drops of [[drop("theme"), lower], [lower]]) {
    panel.show([...drops, body]);
    clock.turn(16);
    if (
      !retained ||
      bar.querySelector('[data-action="endcaps"]') !== retained ||
      at(8, drops.length * 22 - 11)?.action !== "endcaps"
    )
      throw Error(
        "Inserting or closing a sibling menu replaced the retained control",
      );
  }
  const released = new Promise<void>((resolve) =>
    stage.addEventListener("webglcontextlost", () => resolve(), { once: true }),
  );
  panel.dispose();
  await released;
  return JSON.stringify({
    before,
    after,
    flying,
    settled,
    links,
    rtl,
    themeChanged,
    moved,
    idle,
  });
}

land(exercise());
