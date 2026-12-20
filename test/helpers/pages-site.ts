// [LAW:one-source-of-truth] What the Pages site's test files share, each once:
// a build of site/ into the directory a test names, a probe script run in a
// bare Node process the test owns, and a fresh build's public guide driven by
// one such process per scenario.

import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { testDir, untilTestEnds } from "./test-end";

export const ROOT = process.cwd();

// The deploy alone says where the explorer sits; a build without it has no explorer to link to.
export function withoutLandscape(): NodeJS.ProcessEnv {
  const { LANDSCAPE_DIR: _, ...env } = process.env;
  return env;
}

// [LAW:single-enforcer] A synchronous probe blocks Jest's timeout and can
// expire on its own while the test still has time. The test owns the child.
export function probed(probe: string): Promise<string> {
  let progress = "";
  return untilTestEnds(async (signal) => {
    const run = promisify(execFile)(process.execPath, ["--input-type=module", "-e", probe], {
      encoding: "utf8", signal,
    });
    run.child.stderr?.on("data", (chunk) => { progress += chunk; });
    return (await run).stdout;
  }, () => "the guide probe to finish\n" + progress);
}

// site/build.mjs as a command, with the deploy's environment unless a test names its own.
export function buildSite(args: string[], env: NodeJS.ProcessEnv = {}): void {
  execFileSync("node", [path.join(ROOT, "site/build.mjs"), ...args], { stdio: "pipe", env: { ...withoutLandscape(), ...env } });
}

// [LAW:behavior-not-structure] Drive the public guide against the actual
// downloads. A page may serve the right JSON5 and still show the previous bar.
export async function probeGuide(...scenarios: string[]) {
  const out = testDir("ccb-guide-");
  buildSite([out]);
  const harness = `
      import assert from "node:assert/strict";
      import { unzipSync, strFromU8 } from "fflate";
      import { readFileSync } from "node:fs";
      const { guide } = await import(${JSON.stringify(path.join(out, "transport.js"))});
      const examples = JSON.parse(readFileSync(${JSON.stringify(path.join(out, "examples.json"))}, "utf8"));
      const example = name => readFileSync(${JSON.stringify(path.join(out, "examples") + "/")} + name, "utf8");
      const size = { width: 120, rows: 40 };
      const text = display => display.lines.flat(2).flatMap(c => c.runs.map(r => r.text)).join("");
      const draw = () => guide.render(size);
      const use = (name, time) => {
        assert.deepEqual(guide.apply(example("recipes/" + name + ".json5"), time), []);
      };
      // The reading whose value holds label, failing when none does.
      const reading=(display,label)=>{
        const found=display.fragments.flat().find(part=>part.reading?.value.includes(label))?.reading;
        if(!found) throw new Error("No reading holds " + JSON.stringify(label) + " in " + text(display));
        return found;
      };
      const motion=(display,label)=>reading(display,label).motion;
      // A frame that shows value: a text, a pattern over the text, or a
      // condition over the frame named by what.
      const until = async (value, what = String(value)) => {
        console.error("waiting for " + what);
        const shows = typeof value === "function" ? value
          : value instanceof RegExp ? result => value.test(text(result))
          : result => text(result).includes(value);
        for (let attempt=0;;attempt++) {
          const result = await draw();
          if(attempt===120) throw new Error("Missing " + what + " in " + text(result));
          if (shows(result)) return result;
          await new Promise(resolve => setTimeout(resolve, 50));
        }
      };
      guide.scenario.pause();
  `;
  // [LAW:no-ambient-temporal-coupling] Independent visits share the built
  // guide but each starts with its own session state.
  for (const scenario of scenarios) await probed(harness + scenario + "\nprocess.exit(0);\n");
}
