import type { Display, Guide } from "../../site/guide-api";
import { motionOf, paintOwner, partOf } from "../../src/render/part";
import { handClock, panelOf, shatterOf, shownOf, surfaceOf, until } from "./runner";
import { openStage } from "./stage";

// [LAW:no-ambient-temporal-coupling] Move the panel's display and its timer
// deadlines together. Chrome still delivers the guide's changes and paints
// the page. Slow GPU readback cannot eat the flash between two samples.
function drive(child: Window) {
  const hand = handClock(child.performance.now());
  const { requestAnimationFrame, cancelAnimationFrame, setTimeout, clearTimeout } = child;
  const { now } = child.performance;
  const timers = new Map<number, { at: number; tick(): void }>();
  let id = 0;
  child.performance.now = hand.now;
  child.requestAnimationFrame = tick => hand.clock.requestAnimationFrame(() => tick(hand.now()));
  child.cancelAnimationFrame = hand.clock.cancelAnimationFrame;
  child.setTimeout = (tick, ms = 0) => {
    if (typeof tick !== "function") throw Error("Expected a panel timer callback");
    timers.set(--id, { at: hand.now() + ms, tick: () => tick() });
    return id;
  };
  child.clearTimeout = key => {
    if (key !== undefined && !timers.delete(key)) clearTimeout.call(child, key);
  };
  return {
    child,
    restore() {
      Object.assign(child, { requestAnimationFrame, cancelAnimationFrame, setTimeout, clearTimeout });
      child.performance.now = now;
    },
    turn(ms: number) {
      hand.elapse(ms);
      for (const [id, timer] of timers)
        if (timer.at <= hand.now() && timers.delete(id)) timer.tick();
      hand.turn(0);
    },
  };
}

// [LAW:behavior-not-structure] Light now falls on the same canvas as the
// labels. Read a patch around each signal's centre, where its own lamp is
// strongest. Adjacent rows can legitimately catch some reflected light.
function patches(display: Display, canvas: HTMLCanvasElement) {
  const doc = canvas.ownerDocument;
  const bounds = canvas.getBoundingClientRect();
  const scale = canvas.width / bounds.width;
  const ctx = canvas.getContext("2d")!;
  const samples = new Map<string, Uint8ClampedArray>();
  for (const [y, row] of display.rows.entries()) {
    const buttons = Array.from(doc.querySelectorAll<HTMLElement>(`.row[data-row="${y}"] button`));
    for (const run of row.runs) {
      const reading = motionOf(run);
      const signal = reading?.signal;
      if (!signal || samples.has(signal.name)) continue;
      const boxes = buttons.flatMap(button => {
        const part = partOf(row.runs[Number(button.dataset.run)]!);
        return part && paintOwner(part) === reading.key ? [button.getBoundingClientRect()] : [];
      });
      if (!boxes.length) throw Error("Missing " + signal.name + " in " + shownOf(display));
      const x = (boxes[0]!.left + boxes.at(-1)!.right) / 2 - bounds.left;
      const top = boxes[0]!.top - bounds.top;
      const y = top + boxes[0]!.height / 2;
      const patch = ctx.getImageData((x - 5) * scale, (y - 5) * scale, 10 * scale, 10 * scale);
      if (!patch.data.some((channel, i) => i % 4 === 3 && channel))
        throw Error("The bar painted no " + signal.name + " pixels");
      samples.set(signal.name, patch.data);
    }
  }
  if (!samples.size) throw Error("No service readings in " + shownOf(display));
  return samples;
}

// Compare a reading to itself after its lamp has gone out. Changes to the
// reading's text, value, palette or position cannot light it in this test.
function response(during: ReturnType<typeof patches>, resting: ReturnType<typeof patches>) {
  const gain = new Map<string, number>();
  for (const [name, before] of during) {
    const after = resting.get(name)!;
    let light = 0, dark = 0;
    for (let i = 0; i < before.length; i++) {
      if (i % 4 === 3) continue;
      light += before[i]!;
      dark += after[i]!;
    }
    gain.set(name, light / dark - 1);
  }
  return gain;
}

export function openReadings(guide: Guide) {
  const stage = openStage(guide);
  let clock: ReturnType<typeof drive> | undefined;
  return {
    ...stage,
    async draw(display: Display) {
      await stage.show(display);
      const doc = panelOf(stage.host);
      const text = shownOf(display);
      let last: string | null | undefined;
      await until("the panel to show " + text, () => {
        // The active panel commits its refit and paints in one turn.
        // Let it publish without spending any of the response's duration.
        clock?.turn(0);
        stage.reported();
        const current = doc.querySelector(".controls")?.textContent;
        if (current !== last && current !== text) console.info("The panel shows " + JSON.stringify(current));
        last = current;
        return !shatterOf(stage.host) && current === text;
      });
      if (clock?.child !== doc.defaultView) {
        const driven = drive(doc.defaultView!);
        clock = driven;
        // A hidden tab can attach a fresh panel to the same iframe. Let
        // its first picture use the browser's clock again.
        display.lifetime.addEventListener("abort", () => {
          if (clock !== driven) return;
          driven.restore();
          clock = undefined;
        }, { once: true });
      }
      const { turn } = clock;
      const sample = () => {
        stage.reported();
        return patches(display, surfaceOf(stage.host));
      };
      turn(0);
      turn(16);
      return {
        turn,
        sample,
        // The flash is constant during a recoil. Only the moving material
        // changes the picture of /health between these two instants.
        recoil(what: string, expected: boolean) {
          const first = sample();
          const old = first.get("health");
          if (!old) throw Error(what + " had no /health reading");
          turn(50);
          const next = sample().get("health")!;
          if (old.some((v, i) => v !== next[i]) !== expected)
            throw Error(what + (expected ? " showed no recoil on /health" : " left /health recoiling"));
          return first;
        },
        check(what: string, expected: string[], before = sample()) {
          turn(500);
          turn(500);
          const settled = sample();
          const gain = response(before, settled);
          if (!expected.length) {
            for (const [name, patch] of before)
              if (patch.some((v, i) => v !== settled.get(name)![i]))
                throw Error(what + " replayed motion on " + name);
          }
          // A direct flash adds roughly a third to the sRGB channels.
          // Distinguish it from the weaker falloff on a neighboring row.
          const lit = [...gain].filter(([, change]) => change > 0.14).map(([name]) => name);
          if (lit.sort().join() !== [...expected].sort().join())
            throw Error(`${what}: expected ${expected.join() || "no flash"}, measured ${JSON.stringify(Object.fromEntries(gain))} on ${shownOf(display)}`);
        },
      };
    },
  };
}
