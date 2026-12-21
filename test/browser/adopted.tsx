import { contrastRatio } from "@promptctl/rich-js";
import { strFromU8, unzipSync } from "fflate";
import JSON5 from "json5";
import { Service } from "../../examples/plugins/service/app.mjs";
import type { Display, Guide } from "../../site/guide-api";
import { responseMs } from "../../src/render/response";
import { TEXT_MIN_CONTRAST } from "../../src/themes/decor";
import { WASH_MS } from "../../src/window-app/motion";
import { truecolorOf } from "../helpers/truecolor";
import { ADOPTED, fileOf, kitPlugin } from "./adoption";
import { shownOf, until } from "./runner";
import { lightOn, openStage } from "./stage";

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

// A report a step publishes, returning what the bar then shows.
type Step = () => readonly string[];

// [LAW:verifiable-goals] A fresh project, on a page of its own, takes what
// Copy and Get service kit handed over, and nothing of the Qwen page: only
// the kit's plugin files, the copied config with no live agent, and the
// service the kit runs reporting on the kit's own saved site. Under the
// copied row, the guide's minimal example and the kit's own config alike,
// /health stays still on the bar's first observation and on another of the
// same outcome, a repair that takes it from 503 to 200 plays the bound
// landing on it, light and a recoil, and another observation of the
// repaired outcome replays nothing. The kit's config shows no agent control
// until a report carries an agent. In a terminal, Juiced lights the change
// while the label stays readable.
export async function adopted(guide: Guide) {
  // [LAW:nothing-unseen] DIAG (temporary, remove with the stall's cause): every 2 s the
  // page names how many frames it has run and how many frames it has asked for, so a
  // stalled wait shows whether the page still runs frames at all.
  let diagDraws = 0;
  let diagFrames = 0;
  const diagBeat = () => {
    diagFrames += 1;
    requestAnimationFrame(diagBeat);
  };
  requestAnimationFrame(diagBeat);
  setInterval(() => console.info(`frames ${diagFrames}, draws ${diagDraws}`), 2000);
  const copied = await (await read(ADOPTED.config)).text();
  const kit = unzipSync(new Uint8Array(await (await read(ADOPTED.kit)).arrayBuffer()));
  const files = kitPlugin(kit, "service");
  guide.installPlugin("service", files);
  const saved = fileOf(files, "index.html");
  if (!saved.includes("/book")) throw Error("The kit's saved site no longer links /book, the route its repair fixes");
  const repaired = saved.replace("/book", "./tickets?seat=4#pay");
  // [LAW:one-source-of-truth] The service's own snapshot, which serve.mjs
  // writes into service.json. No agent is in it: this project runs no Qwen.
  const report = (service: Service) => guide.setData("service", JSON.stringify(service.snapshot()));
  // What the bar shows of the service's /health, read from its report.
  const healthOf = (service: Service) => [`/health ${service.status}`, `${service.failures}/${service.probes} failed`];
  // The service on a document: its report, then another probe's.
  const probing = (html: string): [Step, Step] => {
    const service = new Service(html, "");
    return [
      () => (report(service), healthOf(service)),
      () => (service.probe(), report(service), healthOf(service)),
    ];
  };
  const apply = (source: string) => {
    const notices = guide.apply(source, 0);
    if (notices.length) throw Error(notices.join("\n"));
  };

  const stage = openStage(guide);
  const { turn, bar } = stage;
  // Waits for the guide to draw a frame that shows every part, through
  // `draw`. A painter's failure ends the wait at once, and a wait the
  // test's end cuts off names what the bar showed last.
  // [LAW:nothing-unseen] A frame still pending is named in the page's log, apart from a
  // frame that arrives with the same text: the first stops a wait with no frame to read,
  // the second stops one that keeps reading a frame it has already seen. DIAG (temporary).
  const frameOf = async (shows: readonly string[], draw: () => Promise<Display>) => {
    diagDraws += 1;
    const started = performance.now();
    const pending = setInterval(
      () => console.info(`the frame for ${shows.join(" and ")} is pending after ${Math.round(performance.now() - started)} ms`),
      2000,
    );
    try {
      return await draw();
    } finally {
      clearInterval(pending);
    }
  };
  const drawing = async (shows: readonly string[], draw: () => Promise<Display>) => {
    let drawn: Display | undefined;
    let last = "";
    await until(`the bar shows ${shows.join(" and ")}`, async () => {
      stage.reported();
      const text = shownOf((drawn = await frameOf(shows, draw)));
      if (text !== last) console.info("the bar shows " + JSON.stringify((last = text)));
      return shows.every((part) => text.includes(part));
    });
    return drawn!;
  };
  const render = () => guide.render({ width: 100, rows: 12 });
  // Publishes a step's report and shows the frame that draws it, which every
  // check of that observation reads.
  const publish = async (step: Step) => {
    const frame = await drawing(step(), render);
    if (!frame.window) throw Error("Expected the WebKit window renderer");
    await stage.show(frame);
    return frame;
  };
  // [LAW:dataflow-not-control-flow] A meter's fill glows for as long as it
  // measures, so a change's light is on every other reading, as the frame
  // tells them apart.
  const changeLight = (frame: Display) => {
    const meters = new Set(frame.fragments.flat().flatMap((part) => (part.reading?.motion?.light?.kind === "fill" ? [part.reading.key] : [])));
    const { readings, elsewhere } = lightOn(bar());
    return { readings: readings.filter((reading) => !meters.has(reading.key)), elsewhere };
  };
  const dark = (frame: Display, when: string) => {
    const { readings, elsewhere } = changeLight(frame);
    const lit = readings.filter((reading) => reading.points.length);
    if (lit.length || elsewhere.length)
      throw Error(`${when}: ${lit.map((r) => `${r.text.trim()} ${r.points.length} px`).join(", ") || "no reading"} lit, ${elsewhere.length} px elsewhere, on ${shownOf(frame)}`);
  };
  // The one reading whose label holds /health, the label the visitor reads.
  const health = (frame: Display) => {
    const found = changeLight(frame).readings.filter(({ text }) => text.includes("/health"));
    if (found.length !== 1) throw Error(`${found.length} readings hold /health on ${shownOf(frame)}`);
    return found[0]!;
  };
  const top = (frame: Display) => Math.min(...health(frame).spans.map((span) => span.getBoundingClientRect().top));
  const half = WASH_MS / 2;
  // A landing's recoil peaks halfway through its shift, its flash still bright.
  const peak = responseMs.shift / 2;
  const longest = Math.max(WASH_MS, responseMs.light, responseMs.shift);

  // [LAW:one-type-per-behavior] One fresh bar under a config, through the
  // same observations whichever config it is. It ends on the frame of the
  // recovered outcome.
  const adopts = async (name: string, config: string, [first, again]: [Step, Step], [recovery, recovered]: [Step, Step]) => {
    stage.unmount();
    apply(config);
    let frame = await publish(first);
    await document.fonts.ready;
    turn(half);
    dark(frame, `${name}: the bar's first observation`);
    // [LAW:verifiable-goals] The same bar draws this over the same display,
    // so it is the reading's second observation, not a new baseline: a bar
    // that lit every observation lights here.
    frame = await publish(again);
    turn(half);
    dark(frame, `${name}: another observation of the same outcome`);
    // A landing is a halo that reaches past its reading, so it is held to
    // lighting /health, never to lighting only it.
    const resting = top(frame);
    frame = await publish(recovery);
    turn(peak);
    if (!health(frame).points.length) throw Error(`${name}: the recovery left /health dark on ${shownOf(frame)}`);
    if (top(frame) === resting) throw Error(`${name}: the recovery left /health on its line`);
    turn(longest);
    dark(frame, `${name}: once the recovery's landing has played`);
    frame = await publish(recovered);
    turn(peak);
    dark(frame, `${name}: another observation of the recovered outcome`);
    return frame;
  };

  try {
    await adopts("The copied row", copied, probing(saved), probing(repaired));

    const example = await guideExample();
    const writing = (data: string): Step => () => (guide.setData("service", data), [`/health ${JSON.parse(data).status}`]);
    await adopts("The guide example", example.config, [writing(example.before), writing(example.before)], [writing(example.after), writing(example.after)]);

    const healthy = new Service(repaired, "");
    const alone = await adopts("The kit's own layout", strFromU8(fileOf(kit, "config.json5")), probing(saved), [
      () => (report(healthy), healthOf(healthy)),
      () => (healthy.probe(), report(healthy), healthOf(healthy)),
    ]);
    // The kit's agent controls wait for an agent: with none, no Stop or
    // Undo and usage that is only text. Once the repaired service's report
    // carries a busy agent, Stop Qwen and usage that opens; once it carries
    // an idle agent with an edit, Undo.
    const [stop, undo] = ["■ Stop Qwen", "↶ Undo index.html"];
    for (const control of [stop, undo])
      if (shownOf(alone).includes(control)) throw Error(`With no agent, the kit's layout shows ${control}: ${shownOf(alone)}`);
    if (usageLinks(alone).some(Boolean)) throw Error(`With no agent, the kit's layout opens usage: ${shownOf(alone)}`);
    const agent = (busy: boolean, undo: boolean) =>
      guide.setData("service", JSON.stringify({ ...healthy.snapshot(), agent: { busy, beat: 1, undo, label: busy ? "Editing" : "Ready" } }));
    agent(true, false);
    const working = await drawing([stop, ...healthOf(healthy)], render);
    if (!usageLinks(working).every(Boolean)) throw Error(`With a busy agent, the kit's layout leaves usage closed: ${shownOf(working)}`);
    agent(false, true);
    await drawing([undo, ...healthOf(healthy)], render);
  } finally {
    stage.close();
  }
  stage.reported();

  // [LAW:verifiable-goals] The copied row in a terminal, with the renderer
  // and transitions its author sets in its globals. Each frame is read as
  // Juiced pushed it: its runs, each in the colours it is printed in.
  const row = JSON5.parse<{ globals?: object }>(copied);
  apply(JSON.stringify({ ...row, globals: { ...row.globals, renderer: "juiced", juicedTransitions: true } }));
  // A frame a terminal printed and acknowledged: the feed sends its next
  // frame once the last one is shown.
  const printed = async () => {
    const frame = await render();
    frame.commit();
    return frame;
  };
  // A frame that prints /health whole: Juiced scrambles every letter it has
  // not yet settled, and the reading's own value is what it settles to.
  const whole = async (shows: readonly string[]) => {
    let frame: Display | undefined;
    await until(`Juiced to print ${shows.join(" and ")} whole`, async () => {
      frame = await drawing(shows, printed);
      return printedText(frame) === valueOf(frame);
    });
    return frame!;
  };
  const [failing] = probing(saved);
  await whole(failing());
  const [recovery] = probing(repaired);
  const changed = await whole(recovery());
  if (changed.window) throw Error("Expected the Juiced feed");
  readable(changed, "As /health recovers");
  // [LAW:verifiable-goals] The change frame is lit: a later frame prints the
  // same label in other colours as the light fades. Every frame until then
  // prints it readably.
  await until("Juiced to fade the light on the recovered /health", async () => {
    const next = await printed();
    readable(next, "While the change plays");
    return printedText(next) === printedText(changed) && coloursOf(next) !== coloursOf(changed);
  });
}

// The /health reading's value in a frame, as Inspect reads it.
function valueOf(frame: Display) {
  const reading = frame.fragments.flat().find((part) => part.reading?.name === "plugins.service.health")?.reading;
  if (!reading) throw Error(`The frame holds no /health reading: ${shownOf(frame)}`);
  return reading.value.trim();
}
const printedText = (frame: Display) => printedRuns(frame).map((run) => run.text).join("").trim();

// Which of the session's usage readings are controls: an agent's usage
// opens its explanation, so its text is a link only where an agent reports.
function usageLinks(display: Display) {
  const usage = display.lines.flat().filter((cell) => /tokens|Context \d/.test(cell.runs.map((run) => run.text).join("")));
  if (!usage.length) throw Error(`The kit's layout shows no session usage: ${shownOf(display)}`);
  return usage.map((cell) => !!cell.link);
}

// What a frame prints of /health, run by run, with the colours each run is
// printed in.
function printedRuns(frame: Display) {
  const cells = frame.lines.flat().filter((cell) => cell.runs.map((run) => run.text).join("").includes("/health"));
  if (cells.length !== 1) throw Error(`${cells.length} cells print /health on ${shownOf(frame)}`);
  return cells[0]!.runs.filter((run) => run.text.trim());
}
const coloursOf = (frame: Display) => JSON.stringify(printedRuns(frame).map(({ text, fg, bg }) => [text, fg, bg]));

// [LAW:verifiable-goals] Readable as a terminal prints it: every run of
// /health at the text floor.
function readable(frame: Display, when: string) {
  for (const { text, fg, bg } of printedRuns(frame)) {
    const ratio = contrastRatio(truecolorOf(fg), truecolorOf(bg));
    if (!(ratio >= TEXT_MIN_CONTRAST))
      throw Error(`${when}, the terminal prints ${JSON.stringify(text)} at ${ratio.toFixed(2)}:1, under ${TEXT_MIN_CONTRAST}:1, on ${shownOf(frame)}`);
  }
}
