import type { Guide } from "../../site/guide-api";
import { POWERLINE } from "../helpers/powerline";
import { panelOf, readPixels, surfaceOf, until } from "./runner";
import { openStage } from "./stage";

// [LAW:behavior-not-structure] A moving palette changes the fitted bar's
// pixels without a new session render or a different text layout.
export async function moving(guide: Guide) {
  const notices = guide.apply(JSON.stringify({
    globals: { renderer: "web", effect: "wheel", webTransitions: false, endcaps: "powerline", palette: "tokyo-night" },
    actions: { go: { settings: [{ key: "renderer", value: "web" }] } },
    segments: {
      snack: { template: "🍫 ☕ 🚀" },
      state: { template: '42 passed {{ action "go" "retry" }}' },
    },
    root: { h: ["snack", "model", "state"] },
  }), 0);
  if (notices.length) throw Error(notices.join("\n"));
  const stage = openStage(guide);
  let renders = 0;
  stage.player.refresh = () => void renders++;
  try {
    const display = await guide.render({ width: 100, rows: 8 });
    if (!display.window) throw Error("Expected the WebKit window renderer");
    await stage.show(display);
    const doc = panelOf(stage.host);
    const fit = () => JSON.stringify(Array.from(doc.querySelectorAll(".row button"), label => {
      const { x, y, width, height } = label.getBoundingClientRect();
      return [label.textContent, x, y, width, height];
    }));
    const fitted = fit();
    if (!fitted.includes("🚀") || !Object.values(POWERLINE).some(edge => fitted.includes(edge)) ||
        !doc.querySelector('button[data-action="go"]:enabled'))
      throw Error("Missing emoji, powerline or action in the moving bar " + fitted);
    const pixels = () => readPixels(surfaceOf(stage.host)).data;
    let last = pixels();
    for (let turn = 0; turn < 2; turn++) {
      await until("the wheel to recolor the panel", () => {
        stage.reported();
        const current = pixels();
        if (!current.some((value, i) => value !== last[i])) return false;
        last = current;
        return true;
      });
      if (fit() !== fitted) throw Error("Motion moved or relabelled a control");
    }
    if (renders) throw Error(`Motion alone asked for ${renders} full renders`);
    guide.showing(false);
    if (display.current()) throw Error("Hiding the tab left its display current");
    guide.showing(true);
    const returned = await guide.render({ width: 100, rows: 8 });
    await stage.show(returned);
    if (!returned.current() || !panelOf(stage.host).querySelector('button[data-action="go"]:enabled'))
      throw Error("The returning tab lost its live action");
  } finally {
    stage.close();
  }
}
