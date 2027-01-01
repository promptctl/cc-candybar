import type { Display, Examples, Guide } from "../../site/guide-api";
import type { Result } from "../../src/bar-window/motion";
import { aimAt, mouse, send, shownOf, until } from "./runner";
import { openReadings } from "./recovery";

type Call = { id: string; result: Result; target: string };

// The project as the Qwen session publishes it, with its latest returned
// call or none. What the session publishes for each tool is the session
// test's to prove; this phase draws it.
const project = (call?: Call) =>
  JSON.stringify({
    state: "running", warnings: 1, errors: 0, passed: 2, failed: 2, status: 503, probes: 7, failures: 2, detail: "",
    agent: {
      busy: false,
      undo: false,
      label: call ? "Ready · ✓ Test · " + call.result : "Ready",
      ...(call && { call }),
    },
  });

// [LAW:verifiable-goals] A returned call lights its target on the live
// panel, even across a reflow, without taking over the target's input.
export async function traced(guide: Guide) {
  const examples = (await (await fetch("./examples.json")).json()) as Examples;
  guide.installPlugin("service", examples.plugins.service);
  // [LAW:one-source-of-truth] The config is applied once, as on the page:
  // a call reaches the bar as the session's data, not as a new config.
  const notices = guide.apply(examples.recipes.qwen, "qwen");
  if (notices.length) throw Error(notices.join("\n"));
  const stage = openReadings(guide);
  // The session's frame at a width, once the guide has drawn the call.
  const frame = async (call: Call | undefined, width: number) => {
    let drawn: Display | undefined;
    await until(`the bar at ${width} columns holds ${call?.id ?? "no call"}`, async () => {
      drawn = await guide.render({ width, rows: 12 });
      if (!drawn.window) throw Error("Expected the WebKit window renderer");
      const held = new Set(drawn.fragments.flat().flatMap((part) => part.reading?.motion?.trace?.id ?? []));
      return [...held].join() === (call?.id ?? "") && shownOf(drawn).includes("Tests ·");
    });
    return drawn!;
  };
  const call = async (next: Call | undefined, width: number) => {
    guide.setData("service", project(next));
    return frame(next, width);
  };
  try {
    const first = await call({ id: "call-0", result: "pass", target: "tests" }, 100);
    (await stage.draw(first)).check("A call present at startup", []);
    const fail: Call = { id: "call-1", result: "fail", target: "tests" };
    const lit = await stage.draw(await call(fail, 100));
    const target = () => Array.from(stage.bar().querySelectorAll("button:enabled")).find(button => button.textContent!.includes("Tests ·"))!;
    const before = target().getBoundingClientRect();
    await mouse({ type: "mouseMoved", ...aimAt(target()) });
    await until("the lit Tests control to answer the pointer", () => !!stage.bar().querySelector("[data-pointer-feedback]"));
    lit.turn(50);
    const wrapped = await stage.draw(await frame(fail, 40));
    const after = target().getBoundingClientRect();
    if (before.y === after.y && before.x === after.x) throw Error("Tests did not reflow at 40 columns");
    // The original flash expires after 180 ms. Read again after its
    // deadline but before a second flash at reflow would have expired.
    const during = wrapped.sample();
    wrapped.turn(120);
    wrapped.check("A reflow restarting the flash", []);
    wrapped.check("Reflow during the call", ["tests"], during);
    (await stage.draw(await frame(fail, 40))).check("An already observed call", []);
    (await stage.draw(await call({ id: "call-2", result: "warn", target: "deploy" }, 40))).check("A missing target", []);
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    try {
      (await stage.draw(await call({ id: "call-3", result: "fail", target: "tests" }, 40))).check("Reduced motion", []);
    } finally {
      await send("Emulation.setEmulatedMedia", { features: [] });
    }
    (await stage.draw(await call({ id: "call-4", result: "pass", target: "tests" }, 40))).check("Motion restored", ["tests"]);
    (await stage.draw(await call(undefined, 40))).check("A cleared call", []);
  } finally {
    stage.close();
  }
}
