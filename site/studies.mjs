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
// [LAW:one-source-of-truth] Each standalone interactive demo declares its
// checked-in page, TypeScript entry point, and relative stylesheet once.
const demo = (slug, folder, title, task) => ({
  ...page(`packages/motion-v2/example/${folder}/index.html`, `demos/${slug}/`, title, task),
  entryPoint: `packages/motion-v2/example/${folder}/main.ts`,
  assets: { [`demos/${slug}/demo.css`]: `packages/motion-v2/example/${folder}/demo.css` },
});
const example = (file, title, task) => page(
  "packages/motion-v2/example/" + studyFile(file), "studies/examples/" + file, title, task,
);
const plate = (file, title, task) => page(
  "packages/motion-v2/example/installed-study/view/" + studyFile(file),
  "studies/interactions/view/" + file, title, task,
);

const bookmark = (source, href, redirect) => ({ source, href, redirect, artifact: null });
const lanternPress = "studies/lantern/press.html";

export function studies(landscape) {
  return [
    {
      id: "demos", topic: "CandyMotion", title: "Interactive demos",
      entries: [
        demo("photometric", "demo-photometric", "Photometric Lamps & Apertures",
          "Drag gallery track lamps, aim directional candela cones, and switch between mirror Fresnel reflection and Beer–Lambert tinted glass."),
        demo("fracture", "demo-fracture", "Plate Fracture & Ballistic Bursts",
          "Strike or laser-slice a suspended plate into polygonal rigid bodies with glowing fracture seams, bullet-time clock, and ricocheting ballistic sparks."),
        demo("magnetic", "demo-magnetic", "Magnetic Coils & Vector Fields",
          "Drag wound dipole coils, spin their axes, and guide ferromagnetic probes through live superposed vector fields and flux streamlines."),
        demo("pendulum", "demo-pendulum", "Multi-Pendulum & Chain Joints",
          "Drag and fling multi-link revolute pin chains, bounce glowing spheres on a suspension bridge, swing a wrecking bob, and trace double-pendulum chaos."),
        demo("structures", "demo-structures", "Pyramids, Arches & Card Houses",
          "Launch brass cannonballs or drop forged weights into stone pyramids, self-supporting Roman arches, friction-balanced card houses, and twin towers."),
        demo("tumbler", "demo-tumbler", "Rotating Tumbler & Collision Lab",
          "Tumble mixed polygons in a motorized hexagonal drum, stir counter-rotating spinners, compare restitution columns, and cascade disks through brass pachinko pegs."),
      ],
      // [LAW:one-source-of-truth] Keep legacy study URLs and bookmarks built and
      // verified without exposing deprecated tranche pages in the public listing.
      retained: [
        {
          ...page("packages/motion-v2/example/installed-surfaces/view/index.html", "studies/surfaces/",
            "Signal Foundry · Departure board", "Catch a swinging route label with a pointer or keyboard, then dispatch its carrier into the tray."),
          entryPoint: "packages/motion-v2/example/installed-surfaces/src/live-display.ts",
        },
        {
          ...page("packages/motion-v2/example/installed-lantern/view/index.html", lanternPress,
            "Lantern Relay · Live press", "Run the press from opening through pickup and collection, then compare the recorded run."),
          entryPoint: "packages/motion-v2/example/installed-lantern/src/live-display.ts",
        },
        ...["crossing", "pickup", "collection", "path", "rail", "pitch"].map(name => bookmark(
          `packages/motion-v2/example/lantern/${name}.html`, `studies/lantern/${name}.html`, lanternPress,
        )),
        {
          ...page("packages/motion-v2/example/installed-glasswing/view/index.html", "studies/glasswing/index.html",
            "Glasswing", "Reverse the coils, open the shutters and flash one window to see how its view recovers."),
          entryPoint: "packages/motion-v2/example/installed-glasswing/src/live-display.ts",
        },
        {
          ...page("packages/motion-v2/example/glasswing/nearest.html", "studies/glasswing/nearest.html",
            "Glasswing · Nearest rim", "Move the probe across the rim, then reverse the source rows and compare the highlighted ties."),
          entryPoint: "packages/motion-v2/example/nearest-view.ts",
        },
        {
          ...page("packages/motion-v2/example/glasswing/ray.html", "studies/glasswing/ray.html",
            "Glasswing · First exit", "Switch to the solid pane or shorten the ray. Compare a grazing touch with a departure."),
          entryPoint: "packages/motion-v2/example/ray-view.ts",
        },
        {
          ...page("packages/motion-v2/example/glasswing/combine.html", "studies/glasswing/combine.html",
            "Glasswing · Combine panes", "Change the selected material and follow the highlighted rim back to either original pane."),
          entryPoint: "packages/motion-v2/example/combine-view.ts",
        },
        {
          ...page("packages/motion-v2/example/glasswing/footprint.html", "studies/glasswing/footprint.html",
            "Glasswing · Blocked footprint", "Move the end shutters, duplicate one and compare the same measured touch under two clearance choices."),
          entryPoint: "packages/motion-v2/example/footprint-view.ts",
        },
        {
          ...page("packages/motion-v2/example/glasswing/approach.html", "studies/glasswing/approach.html",
            "Glasswing · Approach clearance", "Open the shutters in sequence, then retry the final opening and watch the parked body move."),
          entryPoint: "packages/motion-v2/example/rapier-approach-view.ts",
        },
        {
          ...page("packages/motion-v2/example/glasswing/assignment.html", "studies/glasswing/assignment.html",
            "Glasswing · Assign pieces", "Fill 25 vacant seats, then reorder the rows, exchange two assigned pieces, and restore the accepted layout."),
          entryPoint: "packages/motion-v2/example/assignment-view.ts",
        },
        {
          ...page("packages/motion-v2/example/glasswing/steering.html", "studies/glasswing/steering.html",
            "Glasswing · Redirect in flight", "Exchange two live goals, then retry a refused step while a separate push remains pending."),
          entryPoint: "packages/motion-v2/example/rapier-steering-view.ts",
        },
        {
          ...page("packages/motion-v2/example/glasswing/magnetic-field.html", "studies/glasswing/magnetic-field.html",
            "Glasswing · Magnetic field", "Move a coil and its travelling probe, turn their axes, and compare tesla readings from the same field."),
          entryPoint: "packages/motion-v2/example/magnetic-field-view.ts",
        },
        plate("live.html", "Suspended Plate", "Separate the plate, retry a refused step, and strike after rest. Compare the plate, moving sign and neon star in the recordings."),
        plate("index.html", "Suspended Plate · Replay", "Step through a centred cut and an offset cut. Compare where the first grain appears."),
        ...Object.entries({ duet: "index.html?scene=joint", comets: "index.html?scene=star", press: "live.html" })
          .map(([name, target]) => bookmark(`packages/motion-v2/example/${name}.html`,
            `studies/examples/${name}.html`, `studies/interactions/view/${target}`)),
        example("index.html", "Foundations", "Follow a supported box, a cut piece and a marked plate. Slow down impacts and detach and rejoin the view."),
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
  // [LAW:domain-language] The measurement page is an internal benchmark host.
  "scripts/bench/signal-foundry/index.html",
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
