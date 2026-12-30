import path from "node:path";
import { localAssets } from "./asset-version.mjs";

// Site-only experiments live beside the guide in a deployed version. A
// standalone copy of the guide can still send readers to those experiments.
export const publicGuide = "https://promptctl.github.io/cc-candybar/main/";
const guide = (source, href, title, task) => ({ source, href, title, task, portable: true });
const page = (source, href, title, task) => ({ source, href, title, task, portable: false });
const example = (file, title, task) => page(
  "packages/motion-v2/example/" + file.split("?")[0], "studies/examples/" + file, title, task,
);
const plate = (file, title, task) => page(
  "packages/motion-v2/example/installed-study/view/" + file.split("?")[0],
  "studies/interactions/view/" + file, title, task,
);
const bench = (id, title, task) => guide("site/motion.html", "motion.html#scene=" + id, title, task);

export function studies(landscape) {
  return [
    {
      id: "tranche-2", topic: "CandyMotion · Tranche 2", title: "Interactions",
      entries: [
        plate("live.html", "Suspended Plate · Live", "Press Play. Adjust and retry at each pause, then strike the plate after it settles."),
        plate("index.html", "Suspended Plate · Replay", "Step through a centred cut and an offset cut. Compare where the first grain appears."),
        example("duet.html", "Sun & Tide", "Switch between a pivot and a rigid joint, then release the plates in flight."),
        plate("index.html?scene=joint", "Moving sign · Replay", "Compare a pinned sign with a fixed sign under the same load."),
        example("comets.html", "Twin Comets", "Fire the jets and watch the joined halves break away from each other."),
        plate("index.html?scene=star", "Neon star · Replay", "Scrub through the break and compare the trails in two views."),
        example("press.html", "Split Press", "Pull the two bridges in either order. Strike the free piece after separation."),
      ],
    },
    {
      id: "tranche-1", topic: "CandyMotion · Tranche 1", title: "Foundations",
      entries: [
        example("index.html?study", "Marked plate", "Strike the plate and follow its mark through rotation and impact."),
        example("index.html?study&ink=red", "Red ink comparison", "Repeat the marked plate study with a different paint colour."),
        example("index.html?part", "Cut piece", "Track a shaped piece as it falls and settles on the support."),
        example("index.html", "Supported box", "Slow the impact down, detach the view and rejoin the moving box."),
      ],
    },
    {
      id: "motion", topic: "Physical experiments", title: "Motion playground",
      entries: [
        guide("site/shatter.html", "shatter.html", "Shatter", "Break a live statusline into fragments and watch the cells reassemble."),
        guide("packages/motion/example/release.html", "release.html", "Release rehearsal", "Undo a launch while keeping a later gate adjustment."),
        page("docs/design/probes/split-star/replay.html", "split-star.html", "Split Star · Replay", "Compare the same separation at 5 ms and 10 ms steps."),
        page("docs/design/probes/salva/index.html", "photon-wheel.html", "Photon Wheel", "Spin the paddles in water and compare with the wheel clear of the surface."),
        bench("elastic", "Elastic beam", "Pluck a loaded beam. Move the support and compare contact stress."),
        bench("joints", "Strike the plate", "Compare the rebound on different mounts."),
        bench("impacts", "Impact forecast", "Launch a hammer and compare two futures over the next 250 ms."),
        bench("thermal", "Cooling surfaces", "Give two finishes an equal heat pulse and compare their cooling rates."),
        bench("fracture", "Progressive fracture", "Change the material strength and strike the row under a lamp."),
      ],
    },
    {
      id: "renderer", topic: "Candybar", title: "Colour, layout & transitions",
      entries: [
        guide("site/index.html", "?inspect#demo", "Live bar & inspector", "Select a segment to inspect the configuration behind it."),
        page("design-docs/renderer-transitions/renderer-transitions.html", "studies/renderer-transitions.html", "Renderer transitions", "Switch between WebKit and Juiced, then replay the same pattern."),
        page("design-docs/renderer-transitions/juiced-scramble-3381761021.cast", "studies/juiced-scramble-3381761021.cast", "Juiced recording · .cast", "Download the terminal recording for playback in asciinema."),
        page("design-docs/endcap-studies.html", "studies/endcap-studies.html", "Endcap studies", "Bring a shuffled row into alignment one shared setting at a time."),
        page("design-docs/colour-demo.html", "studies/colour-demo.html", "Theme colours", "Compare accent choices drawn from each theme’s own palette."),
        page("proto-looks/template.html", "studies/accent-looks.html", "Accent variations", "Compare the same segments across themes and activity states."),
        page("design-docs/peer-exploration/5-landscape/explorer/index.html", (landscape ?? "landscape") + "/index.html", "Statusline landscape", "Explore other statuslines and inspect their rendered bars."),
      ],
    },
  ];
}

export const comparisonFiles = ["view/study.css", "evidence/display.json", "evidence/rigid-controls.json"];

// Every checked-in browser page must be registered or have another purpose.
const otherPages = new Set([
  "site/home-head.html", "site/layout.html", // fragments
  "site/live.html", // redirect to the registered inspector
  "scripts/bar-web/index.html", "src/window-app/index.html", // native hosts
]);

export function checkStudies(entries, tracked, read, tag = "") {
  const sources = new Set(entries.map(entry => entry.source));
  for (const file of tracked) {
    if (file.endsWith(".html") && !otherPages.has(file) && !sources.has(file)
        && !/^design-docs\/[^/]+-one-pager\.html$/.test(file))
      throw new Error(`Unlisted browser page: ${file}. Register it in site/studies.mjs.`);
  }
  const index = read("studies.html");
  const files = new Set([
    ...comparisonFiles.map(name => "studies/interactions/" + name),
  ]);
  for (const { href } of entries) {
    const link = "./" + href.replaceAll("&", "&amp;");
    if (!index.includes(`<a href="${link}"`)) throw new Error(`Missing study link: ${href}`);
    const target = href.split(/[?#]/)[0] || "index.html";
    files.add(target);
  }
  for (const target of files) {
    const contents = read(target);
    if (!contents.length) throw new Error(`Empty study asset: ${target}`);
    if (target.endsWith(".html") && target.startsWith("studies/")) {
      for (const [, asset, version = ""] of contents.matchAll(localAssets)) {
        if (version !== tag) throw new Error(`Outdated ${asset} in ${target}`);
        files.add(path.posix.join(path.posix.dirname(target), asset));
      }
    }
  }
}
