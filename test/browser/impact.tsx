import type { Guide } from "../../site/guide-api";
import { panelOf, readPixels, shatterOf, surfaceOf, until } from "./runner";
import { openStage } from "./stage";

// [LAW:behavior-not-structure] The blue project label gives us one
// identifiable patch of the statusline even as menu rows come and go.
// A bright fragment can obscure a few pixels of the stationary label.
function picture(canvas: HTMLCanvasElement) {
  const { width, height, data } = readPixels(canvas);
  let blue = 0;
  for (let i = 0; i < data.length; i += 4)
    if (data[i + 2]! > 2 * Math.max(data[i]!, data[i + 1]!)) blue++;
  return { width, height, blue, data };
}

export async function probe(guide: Guide) {
  const notices = guide.apply(JSON.stringify({
    globals: { renderer: "web", effect: "none", palette: "dracula" },
    segments: {
      project: { template: "candybar", bg: "#2048f0", fg: "#ffffff" },
      state: { template: "42 passed" },
    },
    root: { h: ["project", "state"] },
  }), 0);
  if (notices.length) throw Error(notices.join("\n"));
  const stage = openStage(guide);
  const { host } = stage;
  const draw = () => guide.render({ width: 80, rows: 32 });
  async function play(what: string, retained?: number) {
    await until(what + " to start", () => {
      stage.reported();
      return !!shatterOf(host);
    });
    let previous: ImageData["data"] | undefined;
    let changes = 0;
    const sampled: { blue: number; width: number; height: number }[] = [];
    await until(what + " to reveal the bar", () => {
      stage.reported();
      const canvas = shatterOf(host);
      if (!canvas) return true;
      const box = canvas.getBoundingClientRect();
      if (!box.width || !box.height || box.top < 0 || box.bottom > panelOf(host).documentElement.clientHeight)
        throw Error(what + " escaped the reserved rows");
      const { blue, data, width, height } = picture(canvas);
      if (retained && blue < retained / 2) {
        let opaque = 0;
        for (let i = 3; i < data.length; i += 4) {
          if (data[i]) opaque++;
        }
        const gl = canvas.getContext("webgl2");
        const live = surfaceOf(host).getBoundingClientRect();
        throw Error(what + " broke up the unchanged project label " + JSON.stringify({
          retained,
          blue,
          opaque,
          width,
          height,
          box: [box.x, box.y, box.width, box.height],
          live: [live.x, live.y, live.width, live.height],
          preserved: gl?.getContextAttributes()?.preserveDrawingBuffer,
          contextLost: gl?.isContextLost(),
          sampled,
        }));
      }
      sampled.push({ blue, width, height });
      if (sampled.length > 3) sampled.shift();
      if (previous && data.some((value, i) => value !== previous![i])) changes++;
      previous = data;
      return false;
    });
    if (changes < 2) throw Error(what + " showed no intermediate motion");
    const result = picture(surfaceOf(host));
    if (!result.blue) throw Error(what + " lost the live project label");
    return result;
  }
  try {
    let display = await draw();
    await stage.show(display);
    const initial = await play("Default startup");
    for (const name of ["🍫", "✖"]) {
      const action = display.lines.flat().find(cell => cell.link?.label.includes(name))?.link;
      if (!action) throw Error("Missing menu control " + name);
      const refusal = await guide.activate(action.url);
      if (refusal) throw Error(refusal);
      display = await draw();
      await stage.show(display);
      const settled = await play("Menu " + name, initial.blue);
      if (name === "🍫" ? settled.height <= initial.height : settled.height !== initial.height)
        throw Error("The menu failed to reserve and release its rows");
    }
  } finally {
    stage.close();
  }
}
