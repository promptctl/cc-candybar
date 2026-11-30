// What a click that changes a setting costs, from the click to the pane
// showing the change, against the built daemon in a world of its own.
//
// Two clicks, the same instrument. `config` persists the colour depth: the
// click writes the config file, the daemon reloads it and the pane draws the
// new depth. `menu` is the control: an ordinary session pick, which writes no
// file. Each click is sent only after the last one's frame arrived, so the
// run is one change after another and the machine carries nothing else.
//
// The headline series is `click-to-pane-frame`: the click sent, to the pane's
// frame that shows its change. The stage series are read back from the click's
// own event in the daemon's log (src/daemon/renderer-host.ts: a click's event
// carries the time of each stage its slot passed), so a slow click says where
// the time went. A stage is a part of the headline, never the headline:
// work moved from one stage to a later one lowers its stage and leaves the
// frame where it was.
//
// [LAW:no-silent-failure] A click the daemon refuses, or whose change never
// reaches the pane, fails the run with the pane's last frame; a fast sample
// of a click that did nothing is not a sample.

import { decodeAnsi, Style } from "@promptctl/rich-js";

import { effectsOf } from "../../../src/click/read.js";
import { isBarLink } from "../../../src/click/wire.js";
import { openFrameStream } from "../../../src/daemon/client-frames.js";
import { isStageField } from "../../../src/daemon/foundations/stages.js";
import { logLines } from "../../../src/daemon/log.js";
import { COLOR_COMPATIBILITIES } from "../../../src/themes/policy.js";
import { fieldsOf } from "../../../src/utils/logfmt.js";
import { measured, type Benchmark, type Series } from "../types.js";
import { msOf } from "../log-event.js";
import { until } from "../../lib/until.js";
import { inWorld, type Session, type World } from "../world.js";

const COLUMNS = 120;
// Each benchmark's daemon is its own; one session draws it.
const SESSION_SHAPE = { files: 5, commits: 1, modified: 0, untracked: 0 };
const REPLY_BUDGET_MS = 10_000;
// The changes a click cycles through, the bundled default's first.
const DEPTHS = COLOR_COMPATIBILITIES;
// The first click is the warmup, as every benchmark's is: it is no sample.
const WARMUP = 1;
const afterWarmup = <T>(all: readonly T[]): T[] => all.slice(WARMUP);
const MODES = ["a", "b"] as const;

const CONFIG = JSON.stringify({
  globals: { experimentalPane: true },
  actions: {
    depth: {
      persist: "colorCompatibility",
      cycle: [...DEPTHS],
      layer: "user",
    },
    mode: { set: "mode", cycle: [...MODES] },
  },
  variables: { mode: { kind: "state", key: "mode", default: MODES[0] } },
  segments: {
    shown: {
      template:
        'DEPTH={{ .colorCompatibility.effective }} MODE={{ .mode }} {{ action "depth" "[depth]" }} {{ action "mode" "[mode]" }}',
    },
  },
  root: { h: ["shown"] },
});

// What each case clicks and what its pane then says: the nth change's text.
interface Case {
  readonly id: string;
  readonly about: string;
  // The action the click runs: the one link whose address names it.
  readonly field: string;
  readonly shows: (nth: number) => string;
}

const CASES: readonly Case[] = [
  {
    id: "click.config",
    about:
      "a click that persists the colour depth to the config file, to the pane frame showing it",
    field: "depth",
    shows: (nth) => `DEPTH=${DEPTHS[nth % DEPTHS.length]}`,
  },
  {
    id: "click.menu",
    about:
      "an ordinary session pick, which writes no file, to the pane frame showing it",
    field: "mode",
    shows: (nth) => `MODE=${MODES[nth % MODES.length]}`,
  },
];

// The pane's frames as they arrive, each stamped on arrival.
function observePane(socket: string, session: Session) {
  const frames: Array<{
    readonly at: number;
    readonly decoded: ReturnType<typeof decodeAnsi>;
  }> = [];
  let ended: string | null = null;
  let refused: string | null = null;
  const stream = openFrameStream(
    socket,
    session.id,
    "pane",
    (resp) => {
      // [LAW:no-silent-failure] The feed's own reason is the failure's.
      if (!resp.ok) refused = JSON.stringify(resp);
      if (!resp.ok || !("output" in resp)) return;
      frames.push({ at: performance.now(), decoded: decodeAnsi(resp.output) });
    },
    (end) => {
      ended = JSON.stringify(end);
    },
  );
  const latest = () => frames.at(-1)?.decoded ?? null;
  return {
    // The time of the first frame at or after `since` that shows `text`.
    // A frame is kept whole, so one faster than the ask is not missed.
    async shown(text: string, since: number): Promise<number> {
      const hit = () =>
        frames.find(
          ({ at, decoded }) => at >= since && decoded.plain.includes(text),
        );
      await until(
        () => hit() !== undefined,
        () =>
          `the pane to show ${text}; its last frame: ${JSON.stringify(latest()?.plain ?? null)}${refused === null ? "" : `; its feed refused: ${refused}`}${ended === null ? "" : `; its stream ended: ${ended}`}`,
        REPLY_BUDGET_MS,
      );
      return hit()!.at;
    },
    // The link the pane's latest frame draws for the click that changes
    // `field`: a link is the frame's own, so each click takes the newest.
    linkTo(field: string): string {
      const frame = latest();
      const urls =
        frame?.spans.flatMap(({ style }) =>
          style instanceof Style && style.link !== undefined
            ? [style.link]
            : [],
        ) ?? [];
      const url = urls.find(
        (u) =>
          isBarLink(u) && effectsOf(u).some(({ args }) => args.includes(field)),
      );
      if (url === undefined)
        throw new Error(
          `the pane drew no link that runs ${field}; its last frame: ${JSON.stringify(frame?.plain ?? null)}; its links: ${JSON.stringify(urls.filter(isBarLink).map(effectsOf))}`,
        );
      return url;
    },
    close: stream.close,
  };
}

// The stage times of every click event the daemon logged, in the order they
// were logged. A stage a click did not run, or could not time, is not in its
// map: absent is not zero.
function stagesOfClicks(world: World): ReadonlyArray<Map<string, number>> {
  return logLines(world.log)
    .filter((line) => / click req=/.test(line))
    .map((line) => {
      const stages = new Map<string, number>();
      for (const [key, value] of fieldsOf(line))
        if (isStageField(key) && value !== "-")
          stages.set(key, msOf(line, key));
      return stages;
    });
}

async function run(world: World, { field, shows }: Case, samples: number) {
  const session = world.session("config-click", SESSION_SHAPE, 1);
  await world.settle(session, COLUMNS);
  const pane = observePane(
    world.clientEnv(COLUMNS).CC_CANDYBAR_SOCKET!,
    session,
  );
  try {
    const clicked: number[] = [];
    // The pane shows the bar's first state before any click.
    await pane.shown(shows(0), 0);
    for (let nth = 1; nth <= samples + WARMUP; nth++) {
      const url = pane.linkTo(field);
      const sent = performance.now();
      const answered = await world.click(url);
      if (answered.kind !== "ok")
        throw new Error(
          `the click ${nth} of ${field} was refused: ${JSON.stringify(answered)}`,
        );
      clicked.push((await pane.shown(shows(nth), sent)) - sent);
    }
    return clicked;
  } finally {
    pane.close();
  }
}

export const CONFIG_CLICKS: readonly Benchmark[] = CASES.map(
  (c): Benchmark => ({
    id: c.id,
    group: "click",
    about: c.about,
    samples: 36,
    run: (plan) =>
      inWorld(
        plan.world,
        async (world) => {
          const clicked = await run(world, c, plan.samples);
          // The log writes a click's event once the click is answered, so the
          // last one can come a moment after the pane's frame.
          let logged = stagesOfClicks(world);
          await until(
            () => (logged = stagesOfClicks(world)).length >= clicked.length,
            () =>
              `${clicked.length} click events in the daemon's log, saw ${logged.length}`,
            REPLY_BUDGET_MS,
          );
          if (logged.length !== clicked.length)
            throw new Error(
              `${clicked.length} clicks timed, ${logged.length} click events logged`,
            );
          const events = afterWarmup(logged);
          // Each stage over the clicks that ran it, so its count says how many.
          const names = [...new Set(events.flatMap((e) => [...e.keys()]))];
          const stages: Series[] = names.map((name) => ({
            name: `stage.${name}`,
            samples: events.flatMap((e) => (e.has(name) ? [e.get(name)!] : [])),
          }));
          return measured([
            { name: "click-to-pane-frame", samples: afterWarmup(clicked) },
            ...stages,
          ]);
        },
        CONFIG,
      ),
  }),
);
