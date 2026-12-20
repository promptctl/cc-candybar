import { ColorRgba, contrastRatio } from "@promptctl/rich-js";
import { strFromU8, unzipSync } from "fflate";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { Service } from "../../examples/plugins/service/app.mjs";
import type { Display, Guide } from "../../site/guide-api";
import { Bar } from "../../site/ui/bar";
import { pageBar } from "../../site/ui/controls";
import { Player } from "../../site/ui/player";
import { responseMs } from "../../src/render/response";
import { TEXT_MIN_CONTRAST } from "../../src/themes/decor";
import { WASH_MS } from "../../src/window-app/motion";
import { ADOPTED } from "./adoption";
import { barHost, handClock, litPixels, motionLayerOf, nextFrame, shownOf, until } from "./runner";

const read = async (path: string) => {
  const response = await fetch("./" + path);
  if (!response.ok) throw Error(`${path} answered ${response.status}`);
  return response;
};

// The minimal example in the live-sessions guide, fence by fence: its
// config, then the service.json it starts from and the one it changes to.
async function guideExample() {
  const doc = await (await read("docs/live-sessions.md")).text();
  const heading = "### Reuse a moving reading";
  const at = doc.indexOf(heading);
  if (at < 0) throw Error(`docs/live-sessions.md has no ${heading}`);
  const section = doc.slice(at + heading.length).split(/\n#{1,3} /)[0]!;
  const fences = Array.from(section.matchAll(/```(\w+)\n([\s\S]*?)```/g), ([, lang, body]) => ({ lang, body: body! }));
  const langs = fences.map((f) => f.lang).join();
  if (langs !== "json5,json,json") throw Error(`${heading} holds ${langs} fences, not its config and two readings`);
  const [config, before, after] = fences.map((f) => f.body);
  return { config: config!, before: before!, after: after! };
}

// [LAW:verifiable-goals] A fresh project, on a page of its own, takes what
// Copy and Get service kit handed over, and nothing of the Qwen page: only
// the kit's plugin files, the copied config with no live agent, and the
// service the kit runs reporting on the kit's own saved site. /health stays
// still on the bar's first observation and on another probe of the same
// outcome, and a repair that takes it from 503 to 200 plays the bound
// landing on it: light and a recoil. The guide's minimal example does the
// same from the inputs it names. In a terminal, Juiced lights the change
// while every frame still reads the label. The kit's whole layout shows no
// agent control until a report carries an agent.
export async function adopted(guide: Guide) {
  const copied = await (await read(ADOPTED.config)).text();
  const kit = unzipSync(new Uint8Array(await (await read(ADOPTED.kit)).arrayBuffer()));
  const prefix = "plugins/service/";
  const files = Object.fromEntries(
    Object.entries(kit)
      .filter(([path]) => path.startsWith(prefix) && !path.endsWith("/"))
      .map(([path, bytes]) => [path.slice(prefix.length), strFromU8(bytes)]),
  );
  guide.installPlugin("service", files);
  const saved = files["index.html"];
  if (!saved?.includes("/book")) throw Error("The kit's saved site no longer links /book, the route its repair fixes");
  const repaired = saved.replace("/book", "./tickets?seat=4#pay");
  // [LAW:one-source-of-truth] The service's own report, as serve.mjs writes
  // service.json. No agent is in it: this project runs no Qwen.
  const report = (service: Service) => guide.setData("service", JSON.stringify(service.snapshot()));
  const apply = (source: string) => {
    const notices = guide.apply(source, 0);
    if (notices.length) throw Error(notices.join("\n"));
  };
  const render = () => guide.render({ width: 100, rows: 12 });
  // A frame Juiced pushed, as a terminal that printed it acknowledges it:
  // the feed sends its next frame once the last one is shown.
  const printed = async () => {
    const frame = await render();
    frame.commit();
    return frame;
  };
  // A wait the test's end cuts off names what the bar showed last.
  const drawing = async (shows: string, draw = render) => {
    let drawn: Display | undefined;
    let last = "";
    await until(`the bar shows ${shows}`, async () => {
      const text = shownOf((drawn = await draw()));
      if (text !== last) console.info("the bar shows " + JSON.stringify((last = text)));
      return text.includes(shows);
    });
    return drawn!;
  };

  const host = barHost();
  const root = createRoot(host);
  const failures: string[] = [];
  const reported = () => {
    if (failures.length) throw Error(failures.join("\n"));
  };
  const player = new Player(guide, () => {}, (message) => void failures.push(message));
  // [LAW:no-ambient-temporal-coupling] A landing is product time, so the
  // phase turns the layer's clock by hand.
  const hand = handClock();
  const turn = (ms: number) => {
    hand.turn(ms);
    reported();
  };
  const show = async (shows: string) => {
    const drawn = await drawing(shows);
    if (!drawn.window) throw Error("Expected the WebKit window renderer");
    flushSync(() => root.render(<Bar surface={pageBar(drawn)} player={player} clock={hand.clock} />));
    await nextFrame();
    reported();
  };
  const bar = () => host.querySelector<HTMLElement>(".bar")!;
  const lit = () => litPixels(motionLayerOf(bar())).points.length;
  const top = () => Math.min(...Array.from(bar().querySelectorAll("[data-motion]"), (s) => s.getBoundingClientRect().top));
  const half = WASH_MS / 2;
  // A landing's recoil peaks halfway through its shift, its flash still bright.
  const peak = responseMs.shift / 2;
  const still = (when: string) => {
    turn(half);
    if (lit()) throw Error(`${when}: ${lit()} px lit on ${bar().textContent}`);
  };
  const lands = async (when: string, shows: string, publish: () => void) => {
    const resting = top();
    publish();
    await show(shows);
    turn(peak);
    if (!lit()) throw Error(`${when} left /health dark on ${bar().textContent}`);
    if (top() === resting) throw Error(`${when} left /health on its line`);
    turn(Math.max(WASH_MS, responseMs.light, responseMs.shift));
    if (lit()) throw Error(`${when}: still lit once its landing has played`);
  };

  try {
    // The copied row, under the window renderer it names by default.
    apply(copied);
    const failing = new Service(saved, "");
    report(failing);
    await show("/health 503");
    await document.fonts.ready;
    still("The bar's first observation");
    // [LAW:verifiable-goals] The same bar draws this probe over the same
    // display, so it is the reading's second observation, not a new
    // baseline: a bar that lit every observation lights here.
    failing.probe();
    report(failing);
    await show(`${failing.failures}/${failing.probes} failed`);
    still("Another probe of the same outcome");
    await lands("The repair", "/health 200", () => report(new Service(repaired, "")));

    // The guide's own example, from the inputs it names.
    const example = await guideExample();
    flushSync(() => root.render(null));
    apply(example.config);
    guide.setData("service", example.before);
    await show("503");
    still("The guide example's first observation");
    await lands("The guide example's recovery", "200", () => guide.setData("service", example.after));
  } finally {
    root.unmount();
    host.remove();
  }
  reported();

  // [LAW:verifiable-goals] The copied row in a terminal. The change frame
  // Juiced pushes is lit, which a later frame of the same text drawn
  // differently proves, and every frame from it on reads the whole label.
  const terminal = JSON.parse(copied) as { globals?: object };
  apply(JSON.stringify({ ...terminal, globals: { ...terminal.globals, renderer: "juiced", juicedTransitions: true } }));
  // The whole label, so the wait outlasts Juiced's entrance, which
  // scrambles every letter it has not yet settled.
  report(new Service(saved, ""));
  await drawing("/health 503 · 1/1 failed ↻", printed);
  report(new Service(repaired, ""));
  const label = "/health 200 · 0/1 failed ↻";
  const changed = await drawing(label, printed);
  if (changed.window) throw Error("Expected the Juiced feed");
  // [LAW:verifiable-goals] Readable as a terminal draws it: the label's
  // characters, each in the colours its SGR set, at the text floor.
  const readable = (frame: Display, when: string) => {
    const cells = printedCells(frame.ansi());
    const text = cells.map((cell) => cell.char).join("");
    const found = text.indexOf(label);
    if (found < 0) throw Error(`${when}, the terminal prints ${JSON.stringify(text)}, not ${JSON.stringify(label)}`);
    const at = Array.from(text.slice(0, found)).length;
    for (const { char, fg, bg } of cells.slice(at, at + Array.from(label).length)) {
      if (char === " ") continue;
      if (!fg || !bg) throw Error(`${when}, the terminal prints ${JSON.stringify(char)} in its own default colours`);
      const ratio = contrastRatio(new ColorRgba(...fg), new ColorRgba(...bg));
      if (ratio < TEXT_MIN_CONTRAST)
        throw Error(`${when}, the terminal prints ${JSON.stringify(char)} of ${JSON.stringify(label)} at ${ratio.toFixed(2)}:1, under ${TEXT_MIN_CONTRAST}:1`);
    }
  };
  readable(changed, "As /health recovers");
  const first = changed.ansi();
  await until("Juiced to draw the recovered /health differently", async () => {
    const next = await printed();
    readable(next, "While the change plays");
    return shownOf(next) === shownOf(changed) && next.ansi() !== first;
  });

  // The kit's whole layout keeps the agent's controls for where an agent
  // reports: none without one, and Stop Qwen once a report carries a busy
  // agent.
  const layout = strFromU8(kit["config.json5"]!);
  apply(layout);
  const quiet = new Service(saved, "");
  report(quiet);
  const alone = shownOf(await drawing("/health 503", printed));
  for (const control of ["Stop Qwen", "Undo index.html"])
    if (alone.includes(control)) throw Error(`With no agent, the kit's layout shows ${control}: ${alone}`);
  guide.setData("service", JSON.stringify({ ...quiet.snapshot(), agent: { busy: true, beat: 1, undo: false, label: "Editing" } }));
  await drawing("■ Stop Qwen", printed);
}

type Rgb = [number, number, number];
// Every character a terminal prints from `ansi`, in the colours the SGR
// before it set: true colour, or the terminal's own default where unset.
// Any other colour form fails, since its colours are the terminal's palette.
function printedCells(ansi: string) {
  const cells: { char: string; fg?: Rgb; bg?: Rgb }[] = [];
  let fg: Rgb | undefined;
  let bg: Rgb | undefined;
  for (const [token, params, final] of ansi.matchAll(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[([0-9;:?]*)([A-Za-z])|[^\x1b]/gsu)) {
    if (!token.startsWith("\x1b")) {
      if (token !== "\n" && token !== "\r") cells.push({ char: token, fg, bg });
      continue;
    }
    if (final !== "m") continue;
    const codes = (params || "0").split(";").map(Number);
    for (let i = 0; i < codes.length; i++) {
      const code = codes[i]!;
      if (code === 0) fg = bg = undefined;
      else if (code === 39) fg = undefined;
      else if (code === 49) bg = undefined;
      else if (code === 38 || code === 48) {
        if (codes[i + 1] !== 2) throw Error(`The terminal colour ${params} is not true colour`);
        const rgb = codes.slice(i + 2, i + 5) as Rgb;
        if (code === 38) fg = rgb;
        else bg = rgb;
        i += 4;
      } else if ((code >= 30 && code <= 37) || (code >= 40 && code <= 47) || (code >= 90 && code <= 107))
        throw Error(`The terminal colour ${params} is from the terminal's palette`);
    }
  }
  return cells;
}
