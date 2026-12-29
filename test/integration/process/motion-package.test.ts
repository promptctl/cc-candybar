import { execFileSync } from "node:child_process";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { shellEnvironment } from "../../../scripts/lib/shell";
import { describeChrome, runChrome } from "../../helpers/chrome-replay";
import { testDir } from "../../helpers/test-end";

// [LAW:behavior-not-structure] Start from the archive a caller can install.
// Both the public type check and the browser bundle resolve outside the repo.
function installConsumer(site: string) {
  const env = shellEnvironment(process.env);
  const run = (program: string, ...args: string[]) =>
    execFileSync(program, args, {
      cwd: site,
      env,
      encoding: "utf8",
      stdio: "pipe",
    });
  const pkg = path.resolve("packages/motion");
  run("pnpm", "--dir", pkg, "pack", "--out", path.join(site, "motion.tgz"));
  // Use the tested workspace versions without giving the consumer access
  // to its node_modules or development-only dependencies.
  const versions = Object.fromEntries(
    [
      "@promptctl/rich-js",
      "@promptctl/go-template-js",
      "mobx",
      "typescript",
      "esbuild",
      "react",
      "react-dom",
      "@types/react",
      "@types/react-dom",
    ].map((name) => {
      const manifest = JSON.parse(
        readFileSync(path.join("node_modules", name, "package.json"), "utf8"),
      );
      return [name, manifest.version];
    }),
  );
  writeFileSync(
    path.join(site, "package.json"),
    JSON.stringify({
      type: "module",
      private: true,
      dependencies: {
        "@promptctl/motion": "file:motion.tgz",
        ...versions,
      },
    }),
  );
  run(
    "pnpm",
    "install",
    "--prefer-offline",
    "--ignore-scripts",
    "--no-frozen-lockfile",
  );
  const exampleRoot = path.join(site, "example");
  cpSync(
    path.join(site, "node_modules/@promptctl/motion/example"),
    exampleRoot,
    { recursive: true },
  );
  const readme = readFileSync(
    path.join(site, "node_modules/@promptctl/motion/README.md"),
    "utf8",
  );
  const example = readme.split("## Move an existing job button\n")[1]!;
  const block = (language: string) =>
    example.split("```" + language + "\n")[1]!.split("```")[0]!;
  writeFileSync(path.join(site, "jobs.tsx"), block("tsx"));
  for (const [file, heading] of [
    ["ink", "Resolve live lettering"],
    ["feed", "Connect live inputs"],
    ["row", "Push through a row of jobs"],
    ["load", "Change the load on a moving control"],
    ["undo", "Undo a collision"],
    ["stop", "Change a moving stop’s speed"],
    ["hang", "Hang one control from another"],
    ["press", "Fire a letterpress punch"],
    ["beam", "Bend a loaded strip"],
    ["heat", "Cool a heated control"],
    ["light", "Light neighboring controls"],
    ["air", "Launch particles in a current"],
    ["rupture", "Break an overloaded support"],
    ["assembly", "Gather material on a live control"],
    ["handoff", "Switch drawings at a fracture milestone"],
  ] as const) {
    const source = example
      .split("## " + heading + "\n")[1]!
      .split("```ts\n")[1]!
      .split("```")[0]!;
    writeFileSync(path.join(site, file + ".ts"), source);
  }
  writeFileSync(
    path.join(site, "example.ts"),
    block("ts") +
      `
    import { createElement, StrictMode } from "react";
    import { createRoot } from "react-dom/client";
    import { flushSync } from "react-dom";
    import { Jobs, equip, type Job } from "./jobs";
    import type { Clock } from "@promptctl/motion";
    export function panel(root: HTMLElement, device: Device, clock: Clock) {
      const {layout,world} = equip(root,device,clock);
      const react = createRoot(root.appendChild(document.createElement("div")));
      return {
        world, layout,
        render(jobs: Job[]) {
          flushSync(() => react.render(createElement(StrictMode, null, createElement(Jobs, {jobs, layout}))));
        },
        dispose() { react.unmount(); world.dispose(); },
      };
    }
    import {
      deposit, events, heat, hold, impulse, kick, material, point, solid, thermal,
      type ControlPoint, type Impulse, type Layout, type Rule, type Setup, type Vec, type World,
    } from "@promptctl/motion";
    import { observe } from "@promptctl/motion/mobx";
    import { observable } from "mobx";
    import { loadJob } from "./load";

    // [LAW:types-are-the-program] Verify the declarations shipped to strict consumers.
    type Key = "job" | "stop";
    function inputs(world: World<Key>, setup: Setup<Key>) {
      loadJob(world);
      const at: ControlPoint = point(0.75, 0.25);
      const push: Impulse = impulse(0.001, -0.001);
      world.impulse("job", at, push);
      // @ts-expect-error A checked pair cannot grow extra components.
      push.push(3);
      // @ts-expect-error The point and impulse have different units.
      world.impulse("job", push, at);

      const settings = observable({ speed: 1, bounce: 0.1 });
      const speed = observe(() => settings.speed);
      const restitution = observe(() => settings.bounce);
      const kicks = events<Impulse>();
      const rules: Rule<Key>[] = [follow("job"), hold("stop", { speed }), kick("job", kicks)];
      for (const key of ["job", "stop"] as const) {
        rules.push(solid(key, { friction: 0.3, restitution }));
      }
      setup.use(...rules);
      world.select(signal(true), on => on ? rules : []);
      kicks.emit(push);
      // @ts-expect-error A kick cannot introduce a new key.
      world.use(kick("other", kicks));
      // @ts-expect-error Selected keys must belong to this setup too.
      setup.select(speed, value => [hold("other", { speed: value })]);
      // @ts-expect-error A layout spring cannot accept a pin speed.
      follow("job", { speed });
      // @ts-expect-error A kick stream cannot supply speed.
      hold("stop", { speed: kicks });
      // @ts-expect-error A speed reading cannot supply kicks.
      kick("job", speed);
      // @ts-expect-error Speed must be numeric.
      hold("stop", { speed: signal("fast") });
      // @ts-expect-error The contact coefficient must be numeric.
      solid("job", { friction: signal(false), restitution: 0 });
      // @ts-expect-error Density belongs to the admitted sheet.
      material("job", { density: signal(1), cuts: [] });
      // @ts-expect-error Cuts are fixed at admission too.
      material("job", { density: 1, cuts: signal([0.5]) });
      // @ts-expect-error A control point cannot supply an impulse.
      kick("job", events<ControlPoint>());
      // @ts-expect-error Unmeasured pairs need conversion at the source.
      kick("job", events<Vec>());
      // @ts-expect-error Emission requires a measured impulse.
      kicks.emit([0.001, 0]);
      // @ts-expect-error Foreign key rejected on thermal rule.
      setup.use(thermal("other", { specificHeat: 400 }));
      // @ts-expect-error Foreign key rejected on heat operation.
      world.commit(heat("other", { kelvin: 500 }));
      // @ts-expect-error Heat operation accepts either joules or kelvin, not both.
      heat("job", { joules: 10, kelvin: 400 });
      // @ts-expect-error Deposit requires a Population rule handle.
      deposit(follow("job"), [{ at: [0, 0] }]);
      // @ts-expect-error Fracture thresholds must be numeric or numeric readings.
      material("job", { density: 1, cuts: [], elastic: { depth: 0.005, modulus: 50000, drag: 1, maxStrain: 0.1 }, fracture: { strength: "weak", toughness: 1 } });
      // @ts-expect-error Fracture requires elastic material at compile time.
      material("job", { density: 1, cuts: [], fracture: { strength: 40000, toughness: 1 } });
    }
    // @ts-expect-error A canvas alone does not prove device initialization.
    const impostor: Device = { canvas: document.createElement("canvas"), dispose() {} };
    // @ts-expect-error The constructor owns material validation.
    const forged: Rule<"job"> = { kind: "material", key: "job", density: -1, cuts: [] };
    // @ts-expect-error Prepared material comes from a layout adapter.
    const unsupported: Layout<"job"> = { root:document.body, clock: window, commits: signal({state:"pending"}) };
    export * as api from "@promptctl/motion";
    export { jobFeed } from "./feed";
    export { movingStop } from "./stop";
    export { pinJob } from "./undo";
    export { hangTag } from "./hang";
    export { typePress, stamped } from "./press";
    export { suspendLoad } from "./beam";
    export { heatRow } from "./heat";
    export { lightRow } from "./light";
    export { nozzle } from "./air";
    export { ruptureSupport } from "./rupture";
    export { badge } from "./assembly";
    export { switchDrawings } from "./handoff";
    export function load(control: ReturnType<typeof mount>) { return loadJob(control.world); }
    export { observe, observable };
    export { runInAction } from "mobx";
    export { RichText, FlexStrip, ColorDepth, SEPARATOR_STYLES, DEFAULT_TERMINAL_THEME } from "@promptctl/rich-js";
  `,
  );
  run(
    "node_modules/.bin/tsc",
    "--strict",
    "--noEmit",
    "--target",
    "es2022",
    "--lib",
    "esnext,dom,dom.iterable",
    "--module",
    "esnext",
    "--moduleResolution",
    "bundler",
    "--jsx",
    "react-jsx",
    "example.ts",
    "row.ts",
    "ink.ts",
    "example/release.ts",
  );
  run(
    "node_modules/.bin/esbuild",
    "example/release.ts",
    "--bundle",
    "--jsx=automatic",
    "--format=esm",
    "--outfile=example/release.js",
  );
  run(
    "node_modules/.bin/esbuild",
    "example.ts",
    "--bundle",
    "--jsx=automatic",
    "--global-name=caller",
    "--metafile=dependencies.json",
    "--outfile=app.js",
  );
  const inputs = Object.keys(
    JSON.parse(readFileSync(path.join(site, "dependencies.json"), "utf8"))
      .inputs,
  );
  expect(
    inputs.every((file) =>
      path.resolve(site, file).startsWith(site + path.sep),
    ),
  ).toBe(true);
  return block("html") + "<style>" + block("css") + "</style>";
}

describeChrome("Packed motion library", () => {
  // The timeout covers packing, a fresh install, strict tsc and two cold
  // Chrome sessions. CI renders both sessions with software WebGL.
  test("a fitted button carries a live wide glyph, momentum and its current action", async () => {
    const site = testDir("ccb-motion-caller-");
    const example = installConsumer(site);
    buildSync({
      entryPoints: ["test/browser/motion.ts"],
      outfile: path.join(site, "visitor.js"),
      bundle: true,
    });
    const result = await runChrome(site, {
      html: () =>
        '<!doctype html><meta charset="utf-8"><body style="margin:0">' +
        example +
        '<script src="app.js"></script><script src="visitor.js"></script>',
      query: "",
      size: { width: 1280, height: 700 },
      webgl: true,
    });
    expect(result).toBe("live material");
    const release = path.join(site, "example");
    buildSync({
      entryPoints: ["test/browser/motion-rehearsal.ts"],
      outfile: path.join(release, "visitor.js"),
      bundle: true,
    });
    const rehearsal = await runChrome(release, {
      html: () =>
        readFileSync(path.join(release, "release.html"), "utf8").replace(
          "</body>",
          '<script src="visitor.js"></script></body>',
        ),
      query: "",
      size: { width: 1280, height: 940 },
      webgl: true,
    });
    expect(rehearsal).toBe("independent histories");
  }, 120_000);
});
