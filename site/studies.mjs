import path from "node:path";
import benches from "./benches.json" with { type: "json" };
import { checkPage } from "./asset-version.mjs";

// Site-only experiments live beside the guide in a deployed version. A
// standalone copy of the guide can still send readers to those experiments.
export const publicGuide = "https://promptctl.github.io/cc-candybar/main/";

// Queries and fragments choose an experience inside one file. A directory
// request, including the guide's ?inspect#demo, serves its own index.
export function studyFile(route) {
  const [name] = route.split(/[?#]/, 1);
  return !name || name.endsWith("/") ? name + "index.html" : name;
}

const guide = (source, href, title, task) => ({ source, href, title, task, portable: true });
// Most Pages-only studies ship their own HTML. An independent builder
// may produce a different artifact, or write directly into the version.
const page = (source, href, title, task, artifact = source) =>
  ({ source, href, title, task, portable: false, artifact });
const example = (file, title, task) => page(
  "packages/motion-v2/example/" + studyFile(file), "studies/examples/" + file, title, task,
);
const plate = (file, title, task) => page(
  "packages/motion-v2/example/installed-study/view/" + studyFile(file),
  "studies/interactions/view/" + file, title, task,
);

export function studies(landscape) {
  return [
    {
      id: "tranche-4", topic: "CandyMotion · Tranche 4", title: "Lantern Relay",
      entries: [{
        ...page("packages/motion-v2/example/installed-lantern/view/index.html", "studies/lantern/press.html",
          "Lantern Relay · Live press", "Run the press from opening through pickup and collection, then compare the recorded run."),
        entryPoint: "packages/motion-v2/example/installed-lantern/src/live-display.ts",
      }],
      retained: [{
        ...page("packages/motion-v2/example/lantern/crossing.html", "studies/lantern/crossing.html",
          "Lantern Relay · First meeting", "Change how two shapes move and find when they first touch, even when they start and finish apart."),
        entryPoint: "packages/motion-v2/example/lantern-crossing-view.ts",
      }, {
        ...page("packages/motion-v2/example/lantern/pickup.html", "studies/lantern/pickup.html",
          "Lantern Relay · Moving pickup", "Latch the moving parcel, block its path, then retry a refused pickup with a changed impulse."),
        entryPoint: "packages/motion-v2/example/rapier-lantern-pickup-view.ts",
      }, {
        ...page("packages/motion-v2/example/lantern/collection.html", "studies/lantern/collection.html",
          "Lantern Relay · Parcel collection", "Collect the parcel, compare strikes at two points on the receiver, and follow an accounted outlet exit."),
        entryPoint: "packages/motion-v2/example/rapier-lantern-collection-view.ts",
      }, {
        ...page("packages/motion-v2/example/lantern/path.html", "studies/lantern/path.html",
          "Lantern Relay · Path sampler", "Move the marker by distance and compare its position and bearing at the turn."),
        entryPoint: "packages/motion-v2/example/lantern-path-view.ts",
      }, {
        ...page("packages/motion-v2/example/lantern/rail.html", "studies/lantern/rail.html",
          "Lantern Relay · Closed rail", "Move the inspection head across the seam, then reverse direction and compare its bearing and left offset at the corner."),
        entryPoint: "packages/motion-v2/example/lantern-rail-view.ts",
      }, {
        ...page("packages/motion-v2/example/lantern/pitch.html", "studies/lantern/pitch.html",
          "Lantern Relay · Spaced marks", "Change the spacing of marks, keep a named mark, and compare how the pattern closes at the rail seam."),
        entryPoint: "packages/motion-v2/example/lantern-pitch-view.ts",
      }],
    },
    {
      id: "tranche-3", topic: "CandyMotion · Tranche 3", title: "Glasswing",
      entries: [{
        ...page("packages/motion-v2/example/installed-glasswing/view/index.html", "studies/glasswing/index.html",
          "Glasswing", "Reverse the coils, open the shutters and flash one window to see how its view recovers."),
        entryPoint: "packages/motion-v2/example/installed-glasswing/src/live-display.ts",
      }],
      retained: [{
        ...page("packages/motion-v2/example/glasswing/nearest.html", "studies/glasswing/nearest.html",
          "Glasswing · Nearest rim", "Move the probe across the rim, then reverse the source rows and compare the highlighted ties."),
        entryPoint: "packages/motion-v2/example/nearest-view.ts",
      }, {
        ...page("packages/motion-v2/example/glasswing/ray.html", "studies/glasswing/ray.html",
          "Glasswing · First exit", "Switch to the solid pane or shorten the ray. Compare a grazing touch with a departure."),
        entryPoint: "packages/motion-v2/example/ray-view.ts",
      }, {
        ...page("packages/motion-v2/example/glasswing/combine.html", "studies/glasswing/combine.html",
          "Glasswing · Combine panes", "Change the selected material and follow the highlighted rim back to either original pane."),
        entryPoint: "packages/motion-v2/example/combine-view.ts",
      }, {
        ...page("packages/motion-v2/example/glasswing/footprint.html", "studies/glasswing/footprint.html",
          "Glasswing · Blocked footprint", "Move the end shutters, duplicate one and compare the same measured touch under two clearance choices."),
        entryPoint: "packages/motion-v2/example/footprint-view.ts",
      }, {
        ...page("packages/motion-v2/example/glasswing/approach.html", "studies/glasswing/approach.html",
          "Glasswing · Approach clearance", "Open the shutters in sequence, then retry the final opening and watch the parked body move."),
        entryPoint: "packages/motion-v2/example/rapier-approach-view.ts",
      }, {
        ...page("packages/motion-v2/example/glasswing/assignment.html", "studies/glasswing/assignment.html",
          "Glasswing · Assign pieces", "Fill 25 vacant seats, then reorder the rows, exchange two assigned pieces, and restore the accepted layout."),
        entryPoint: "packages/motion-v2/example/assignment-view.ts",
      }, {
        ...page("packages/motion-v2/example/glasswing/steering.html", "studies/glasswing/steering.html",
          "Glasswing · Redirect in flight", "Exchange two live goals, then retry a refused step while a separate push remains pending."),
        entryPoint: "packages/motion-v2/example/rapier-steering-view.ts",
      }, {
        ...page("packages/motion-v2/example/glasswing/magnetic-field.html", "studies/glasswing/magnetic-field.html",
          "Glasswing · Magnetic field", "Move a coil and its travelling probe, turn their axes, and compare tesla readings from the same field."),
        entryPoint: "packages/motion-v2/example/magnetic-field-view.ts",
      }],
    },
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
        page("docs/design/probes/split-star/replay.html", "split-star.html", "Split Star · Replay", "Compare the same separation at 5 ms and 10 ms steps.", null),
        page("docs/design/probes/salva/index.html", "photon-wheel.html", "Photon Wheel", "Spin the paddles in water and compare with the wheel clear of the surface.", "docs/design/probes/salva/dist/index.html"),
        ...Object.entries(benches).map(([id, { title, task }]) =>
          guide("site/motion.html", "motion.html#scene=" + id, title, task)),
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
        page("proto-looks/template.html", "studies/accent-looks.html", "Accent variations", "Compare the same segments across themes and activity states.", "proto-looks/accent-looks.html"),
        page("design-docs/peer-exploration/5-landscape/explorer/index.html", (landscape ?? "landscape") + "/index.html", "Statusline landscape", "Explore other statuslines and inspect their rendered bars.", null),
      ],
    },
  ];
}

export const retainedStudies = groups => groups.flatMap(section => section.retained ?? []);

const glasswing = "packages/motion-v2/example/installed-glasswing/";
export const glasswingFiles = {
  "studies/glasswing/app/study.css": glasswing + "view/study.css",
  "studies/glasswing/app/glasswing-comparisons.json": glasswing + "evidence/glasswing-comparisons.json",
  "studies/glasswing/app/glasswing-live.json": glasswing + "evidence/glasswing-live.json",
};

export const comparisonFiles = ["view/study.css", "evidence/display.json", "evidence/rigid-controls.json"];

// Every checked-in browser page must be registered or have another purpose.
const otherPages = new Set([
  "site/home-head.html", "site/layout.html", // fragments
  "site/live.html", // redirect to the registered inspector
  "scripts/bar-web/index.html", "src/window-app/index.html", // native hosts
]);

/** @param {string} [deployment] */
export function checkStudies(entries, tracked, read, deployment, retained = []) {
  const inventory = [...entries, ...retained];
  const sources = new Set(inventory.map(entry => entry.source));
  for (const file of tracked) {
    if (file.endsWith(".html") && !otherPages.has(file) && !sources.has(file)
        && !/^design-docs\/[^/]+-one-pager\.html$/.test(file))
      throw new Error(`Unlisted browser page: ${file}. Register it in site/studies.mjs.`);
  }
  const index = read("studies.html");
  const files = new Set([
    "studies.html",
    ...inventory.map(({ href }) => studyFile(href)),
    ...Object.keys(glasswingFiles),
    ...comparisonFiles.map(name => "studies/interactions/" + name),
    // Browser console probes are entry points with no importing HTML.
    ...["screen", "windows", "print"].map(name => `studies/examples/app/rapier-${name}.js`),
  ]);
  for (const { href } of entries) {
    const link = "./" + href.replaceAll("&", "&amp;");
    if (!index.includes(`<a href="${link}"`)) throw new Error(`Missing study link: ${href}`);
  }
  for (const target of files) {
    const contents = target === "studies.html" ? index : read(target);
    if (!contents.length) throw new Error(`Empty study asset: ${target}`);
    if (target.endsWith(".html")) {
      for (const asset of checkPage(contents, target, deployment)) {
        const file = path.posix.join(path.posix.dirname(target), asset);
        if (file.startsWith("../")) throw new Error(`Asset outside the published version: ${asset} in ${target}`);
        files.add(file);
      }
    } else if (target.endsWith(".js")) {
      // esbuild splits shared imports into content-addressed chunks.
      for (const [, chunk] of contents.matchAll(/"\.\/(chunk-[A-Z0-9]+\.js)"/g))
        files.add(path.posix.join(path.posix.dirname(target), chunk));
    }
  }
}
