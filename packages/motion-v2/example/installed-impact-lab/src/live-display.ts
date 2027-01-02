import {
  centroid,
  firstExit,
  footprintCoverage,
  locate,
  materialSpans,
  nearest,
  plateFrame,
  Region,
  subtractRegions,
} from "@promptctl/candymotion";
import { loadRapier } from "@promptctl/candymotion/rapier";
import { drawing, mark, pane, rectangle, stock, type XY } from "./geometry.js";
import {
  camera,
  localAt,
  middle,
  nearestGrain,
  paint,
  pick,
  strikeMark,
  type Piece,
} from "./paint.js";
import { impactLab, take, type PieceMark, type Settings } from "./study.js";

type Tool =
  | "inspect"
  | "strike"
  | "pin"
  | "fasten"
  | "join"
  | "draw"
  | "punch"
  | "nozzle"
  | "fanA"
  | "fanB";
type Probe = { from: XY; to?: XY; nearest?: XY };
const hints: Record<Tool, string> = {
  inspect:
    "Tap a piece to inspect its rim and first exit, or a grain to read its wind.",
  strike: "Tap material to throw the striker at its nearby rim.",
  pin: "Tap material to catch it on a hinge at its current position.",
  fasten: "Tap material to fasten its position and angle to a bracket.",
  join: "Tap a mark on each of two different pieces to join them.",
  draw: "Drag a closed outline to replace the workbench with your pane.",
  punch:
    "Drag a rectangle inside the selected pane to punch a hole and reset the bench.",
  nozzle: "Drag to move the nozzle. Its new stream starts on release.",
  fanA: "Drag fan A to a new origin. Use its aim slider to turn it.",
  fanB: "Drag fan B to a new origin. Use its aim slider to turn it.",
};

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw Error(`Missing ${id}`);
  return found as T;
}
function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

async function start() {
  const fork = await loadRapier();
  const canvas = element<HTMLCanvasElement>("bench");
  const input = (id: string) => element<HTMLInputElement>(id);
  const select = (id: string) => element<HTMLSelectElement>(id);
  const button = (id: string) => element<HTMLButtonElement>(id);
  const text = (id: string, value: string) => {
    element(id).textContent = value;
  };
  const number = (id: string) => input(id).valueAsNumber;
  const checked = (id: string) => input(id).checked;
  let lab = impactLab(fork);
  let tool: Tool = "inspect",
    playing = !matchMedia("(prefers-reduced-motion: reduce)").matches;
  let attached = true,
    lost = false,
    streaming = false,
    nozzle: XY = { x: 4, y: 1 };
  let selected: PieceMark | undefined = {
    id: lab.root,
    at: strikeMark(lab.snapshot().bodies[0]!),
  };
  let first: PieceMark | undefined,
    probe: Probe | undefined,
    grain: symbol | undefined;
  let gesture: { pointer: number; points: XY[]; piece?: Piece } | undefined;
  let displayed: ReturnType<typeof lab.snapshot> | undefined;
  let last = performance.now(),
    request: number | undefined,
    timer: number | undefined;
  let failed: "step" | "owed" | undefined,
    strikeWatch:
      | { target: symbol; hammer?: symbol; contactTick?: number }
      | undefined,
    pieceNames = new Map<symbol, string>(),
    grainNames = new Map<symbol, string>();
  let pieceCount = 0,
    grainCount = 0,
    lastMeasure = "No plate contact recorded yet.",
    grainExchanges = new Map<
      symbol,
      {
        source: "collision" | "neighbor";
        other: symbol;
        x: number;
        y: number;
      }
    >(),
    strongestContact = 0,
    seamAccepted = false;

  function announce(
    title: string,
    call: string,
    cause: string,
    result: string,
  ) {
    text("activity", title);
    text("call", call);
    text("input", cause);
    text("message", result);
  }
  function stop() {
    if (request !== undefined) cancelAnimationFrame(request);
    if (timer !== undefined) clearTimeout(timer);
    request = timer = undefined;
  }
  function observe(
    report: ReturnType<typeof lab.advance>,
    operation: "step" | "owed" = "owed",
  ) {
    const scene = lab.snapshot();
    const spray = report.transfers.find((t) => t.source === "Fracture spray");
    for (const contact of report.transfers.filter(
      (t) => t.source === "contact",
    )) {
      const value = contact.amount as {
        from?: symbol;
        to?: symbol;
        impulse?: { x: number; y: number };
      };
      if (
        strikeWatch &&
        ((value.from === strikeWatch.target &&
          value.to === strikeWatch.hammer) ||
          (value.to === strikeWatch.target &&
            value.from === strikeWatch.hammer)) &&
        value.impulse &&
        Math.hypot(value.impulse.x, value.impulse.y) >= 0.005
      )
        strikeWatch.contactTick ??= scene.tick;
      if (value.impulse) {
        const magnitude = Math.hypot(value.impulse.x, value.impulse.y);
        if (magnitude > strongestContact && magnitude >= 0.005) {
          strongestContact = magnitude;
          lastMeasure = `Contact impulse (${value.impulse.x.toFixed(2)}, ${value.impulse.y.toFixed(2)}) N·s`;
        }
      }
    }
    if (spray) seamAccepted = true;
    for (const transfer of report.transfers) {
      if (
        transfer.source !== "disc impact" &&
        transfer.source !== "grain interaction"
      )
        continue;
      const impulse = transfer.amount as {
        from: symbol;
        to: symbol;
        x: number;
        y: number;
      };
      const source =
        transfer.source === "disc impact" ? "collision" : "neighbor";
      // The credit receives the signed impulse and the debit receives its
      // negative. Keep the observation with each actual recipient.
      grainExchanges.set(impulse.to, {
        source,
        other: impulse.from,
        x: impulse.x,
        y: impulse.y,
      });
      grainExchanges.set(impulse.from, {
        source,
        other: impulse.to,
        x: -impulse.x,
        y: -impulse.y,
      });
    }
    if (
      strikeWatch &&
      !scene.bodies.some((p) => p.id === strikeWatch!.target)
    ) {
      announce(
        "Pane separated",
        "breakOnImpact · assembly",
        `Tick ${scene.tick}`,
        "The accepted split replaced the struck piece. Seam spray follows when enabled.",
      );
      strikeWatch = undefined;
    } else if (
      strikeWatch?.contactTick !== undefined &&
      scene.tick >= strikeWatch.contactTick + 2
    ) {
      announce(
        "Pane stayed whole",
        "breakOnImpact · contact",
        `Tick ${scene.tick}`,
        "Contact was accepted, but no split followed. A low impulse or a cut along the rim can leave the pane whole.",
      );
      strikeWatch = undefined;
    }
    if (!report.accepted) {
      failed = operation;
      playing = false;
      announce(
        "Solve paused",
        operation === "step" ? "advance(1) · retry" : "elapse(0) · retry",
        `Tick ${scene.tick}`,
        `${report.cause}. Change the fracture direction or threshold, then retry the ${operation === "step" ? "step" : "owed time"}.`,
      );
    }
  }
  function advanceTo(now: number, limit = 12) {
    const elapsed = Math.max(0, now - last);
    last = now;
    if (playing && elapsed > 0) observe(lab.elapse(elapsed, limit));
  }
  function schedule() {
    if (
      !playing ||
      document.hidden ||
      request !== undefined ||
      timer !== undefined
    )
      return;
    const wake = lab.world.time.wake;
    if (!wake && !lab.world.time.backlog) return;
    const delay = wake?.delay.value ?? 0;
    if (delay > 32)
      timer = window.setTimeout(
        () => {
          timer = undefined;
          frame(performance.now());
        },
        Math.min(delay, 1000),
      );
    else request = requestAnimationFrame(frame);
  }
  function frame(now: number) {
    request = undefined;
    try {
      advanceTo(now);
      render();
      schedule();
    } catch (error) {
      playing = false;
      stop();
      announce("Workbench paused", "elapse", "", errorText(error));
      render();
    }
  }
  function command(work: () => void) {
    stop();
    // Settle the preceding inputs before changing them. An idle canvas may
    // have been asleep for minutes; a small frame budget would owe that time
    // after the new action and run the action against the wrong tick.
    advanceTo(performance.now(), Number.MAX_SAFE_INTEGER);
    try {
      work();
    } catch (error) {
      announce("Action needs a new input", "", "", errorText(error));
    }
    render();
    schedule();
  }
  function currentPiece(): Piece {
    const scene = lab.snapshot();
    const piece = scene.bodies.find((p) => p.id === selected?.id);
    if (!piece) throw Error("Choose a live piece first.");
    return piece;
  }
  function currentMark(): PieceMark {
    const piece = currentPiece();
    const choice =
      selected?.id === piece.id
        ? selected
        : { id: piece.id, at: middle(piece) };
    const where = locate(piece.region, mark(choice.at.x, choice.at.y));
    if (where !== "material" && where !== "boundary")
      throw Error("Choose a solid material mark for a joint.");
    return choice;
  }
  function selectPiece(choice: PieceMark) {
    selected = choice;
    probe = undefined;
  }
  function optionNames<T extends { id: symbol }>(
    id: string,
    items: readonly T[],
    names: Map<symbol, string>,
    prefix: string,
    count: () => number,
    choice?: symbol,
  ) {
    const box = select(id);
    const live = new Set(items.map((p) => p.id));
    for (const key of names.keys()) if (!live.has(key)) names.delete(key);
    for (const p of items)
      if (!names.has(p.id)) names.set(p.id, `${prefix} ${count()}`);
    const signature = [...names.values()].join("|");
    if (box.dataset.signature !== signature) {
      box.replaceChildren(
        ...items.map((p) => new Option(names.get(p.id)!, names.get(p.id)!)),
      );
      if (!items.length) box.add(new Option(`No ${prefix.toLowerCase()}s`, ""));
      box.dataset.signature = signature;
    }
    if (choice && names.has(choice)) box.value = names.get(choice)!;
    return items.find((p) => names.get(p.id) === box.value);
  }
  function render() {
    const scene = lab.snapshot();
    if (!scene.bodies.some((p) => p.id === selected?.id)) {
      const p = scene.bodies[0];
      selected = p ? { id: p.id, at: middle(p) } : undefined;
      probe = undefined;
    }
    if (first && !scene.bodies.some((p) => p.id === first!.id))
      first = undefined;
    button("join-finish").disabled = !first;
    const piece = optionNames(
      "piece",
      scene.bodies,
      pieceNames,
      "Piece",
      () => ++pieceCount,
      selected?.id,
    );
    if (!piece && scene.bodies.length)
      selected = { id: scene.bodies[0]!.id, at: middle(scene.bodies[0]!) };
    if (!scene.grains.some((g) => g.id === grain)) grain = scene.grains[0]?.id;
    optionNames(
      "grain",
      scene.grains,
      grainNames,
      "Grain",
      () => ++grainCount,
      grain,
    );
    const liveGrains = new Set<symbol>(scene.grains.map((g) => g.id));
    for (const id of grainExchanges.keys())
      if (!liveGrains.has(id)) grainExchanges.delete(id);
    const sample = scene.grains.find((g) => g.id === grain),
      wind = sample && scene.wind(sample.id),
      exchange = sample && grainExchanges.get(sample.id),
      body = scene.bodies.find((p) => p.id === selected?.id);
    text(
      "clock",
      `Tick ${scene.tick}${scene.backlog ? ` · ${scene.backlog} owed` : ""}`,
    );
    text(
      "measure",
      `${scene.bodies.length} piece${scene.bodies.length === 1 ? "" : "s"} · ${scene.emission.live} live · ${scene.emission.served} served · ${scene.emission.unserved} missed. ${lastMeasure}${seamAccepted ? " · Seam spray accepted" : ""}`,
    );
    text(
      "motion",
      [
        body &&
          `${pieceNames.get(body.id)} v (${body.pose.vx.toFixed(2)}, ${body.pose.vy.toFixed(2)}) m/s · spin ${body.pose.spin.toFixed(2)} rad/s`,
        sample &&
          `${grainNames.get(sample.id)} v (${sample.vx.toFixed(2)}, ${sample.vy.toFixed(2)}) m/s`,
      ]
        .filter(Boolean)
        .join(" · "),
    );
    text(
      "exchange",
      !sample
        ? ""
        : !exchange
          ? "No accepted grain exchange for this grain yet."
          : `${exchange.source === "collision" ? "Collision" : "Neighbor force"} on ${grainNames.get(sample.id)} from ${grainNames.get(exchange.other) ?? "another grain"} · impulse (${exchange.x.toFixed(2)}, ${exchange.y.toFixed(2)}) N·s`,
    );
    element("exchange").hidden = !sample;
    text(
      "wind",
      !sample
        ? "Wind: emit a grain to sample."
        : !wind
          ? `Wind at ${grainNames.get(sample.id)}: no source.`
          : `Wind at ${grainNames.get(sample.id)}: (${wind.wind.value.x.value.toFixed(2)}, ${wind.wind.value.y.value.toFixed(2)}) m/s; drag (${wind.force.x.value.toFixed(2)}, ${wind.force.y.value.toFixed(2)}) N.${wind.wind.sources.length > 1 && Math.hypot(wind.wind.value.x.value, wind.wind.value.y.value) < 1e-9 ? " Opposing sources cancel." : ""}`,
    );
    text("play", playing ? "Pause" : "Play");
    text("stream", streaming ? "Stop stream" : "Start stream");
    button("retry").hidden = !failed;
    if (attached && !lost) {
      paint(canvas, scene, {
        selected,
        grain,
        grainName: grain && grainNames.get(grain),
        join: first,
        nozzle,
        gesture: gesture?.points,
        mode: tool,
        probe,
      });
      displayed = scene;
    }
  }
  function reset(region = pane(), position?: XY, angle = 0) {
    const next = impactLab(fork, { region, position, angle });
    let nextMark: PieceMark;
    try {
      next.configure(settings(next.snapshot().settings));
      next.rate(0.045 ** (1 - number("rate") / 100));
      nextMark = { id: next.root, at: strikeMark(next.snapshot().bodies[0]!) };
    } catch (error) {
      next.dispose();
      throw error;
    }
    lab.dispose();
    lab = next;
    streaming = false;
    failed = strikeWatch = undefined;
    first = probe = undefined;
    grain = undefined;
    gesture = undefined;
    pieceNames = new Map();
    grainNames = new Map();
    pieceCount = grainCount = 0;
    selected = nextMark;
    lastMeasure = "No plate contact recorded yet.";
    grainExchanges.clear();
    strongestContact = 0;
    seamAccepted = false;
    last = performance.now();
    announce(
      "Pane ready",
      "Region · assembly",
      "A new pane is pinned to the bracket.",
      "Throw a striker or choose a canvas tool.",
    );
  }
  function settings(prior = lab.snapshot().settings): Settings {
    const bearing = (id: string): readonly [number, number] => {
      const degrees = number(id);
      if (degrees === 0) return [1, 0];
      if (degrees === 180 || degrees === -180) return [-1, 0];
      if (degrees === 90) return [0, 1];
      if (degrees === -90) return [0, -1];
      const a = (degrees * Math.PI) / 180;
      return [Math.cos(a), Math.sin(a)];
    };
    const direction: readonly [number, number] =
      select("direction").value === "diagonal"
        ? [1, -0.55]
        : select("direction").value === "horizontal"
          ? [1, 0]
          : [0, 1];
    return {
      ...prior,
      rating: number("rating"),
      direction,
      restitution: number("bounce"),
      collisions: checked("collisions"),
      cohesion: checked("cohesion"),
      pull: number("pull"),
      push: number("push"),
      damping: number("damping"),
      fans: [
        {
          ...prior.fans[0],
          enabled: checked("enable-a"),
          direction: bearing("aim-a"),
        },
        {
          ...prior.fans[1],
          enabled: checked("enable-b"),
          direction: bearing("aim-b"),
        },
      ],
    };
  }
  function applySettings() {
    try {
      lab.configure(settings());
    } catch (error) {
      const accepted = lab.snapshot().settings;
      input("collisions").checked = accepted.collisions;
      input("cohesion").checked = accepted.cohesion;
      throw error;
    }
    announce(
      "Material updated",
      "breakOnImpact · discs · cohesion · wind",
      "Current controls applied to the live scene.",
      "The next accepted interval uses these settings.",
    );
  }
  function strike(choice = selected) {
    if (!choice) throw Error("Choose a live piece first.");
    const piece = lab.snapshot().bodies.find((p) => p.id === choice.id);
    if (!piece) throw Error("That piece has separated. Choose a live piece.");
    const at = strikeMark(piece, choice.at);
    selected = { id: piece.id, at };
    lab.throwStriker(piece.id, at, number("speed"), checked("seam"));
    strikeWatch = { target: piece.id, hammer: lab.snapshot().hammerId };
    strongestContact = 0;
    seamAccepted = false;
    lastMeasure = "Striker in flight.";
    announce(
      "Striker launched",
      "assembly · breakOnImpact · sprayOnBreak",
      `${number("speed").toFixed(1)} m/s · ${number("rating").toFixed(1)} N·s threshold`,
      "Watch the contact and the next accepted split.",
    );
  }
  function inspect(choice: PieceMark) {
    selectPiece(choice);
    const piece = currentPiece(),
      at = mark(choice.at.x, choice.at.y),
      where = locate(piece.region, at);
    const rim = nearest(piece.region, at).points[0];
    const [dx, dy] = lab.snapshot().settings.direction,
      length = Math.hypot(dx, dy);
    const end = mark(at.x + (2 * dx) / length, at.y + (2 * dy) / length);
    const exit =
      where === "material"
        ? firstExit(piece.region, at, [dx, dy], 2)
        : undefined;
    const spans = materialSpans(piece.region, at, end);
    const footprint = new Region(stock, [
      rectangle(at.x - 0.12, at.y - 0.12, 0.24, 0.24),
    ]);
    const coverage = footprintCoverage(footprint, [
      { id: piece.id, region: piece.region },
    ]);
    probe = { from: at, to: exit?.point ?? end, nearest: rim };
    announce(
      `Probe · ${where}`,
      "nearest · firstExit · materialSpans · footprintCoverage",
      `Material (${at.x.toFixed(2)}, ${at.y.toFixed(2)}) m · 2 m ray`,
      `Rim ${nearest(piece.region, at).signed.toFixed(3)} m · ${where !== "material" ? "first exit requires an interior start" : exit ? `first exit ${exit.distance.toFixed(3)} m` : "no exit within reach"} · ${spans.length} material span(s) · footprint ${coverage.blockedArea().toFixed(3)} m².`,
    );
  }
  function catchAt(choice: PieceMark, kind: "pin" | "fasten") {
    selectPiece(choice);
    lab.catchPiece(choice.id, choice.at, kind);
    announce(
      kind === "pin" ? "Hinge attached" : "Piece fastened",
      `assembly · ${kind}`,
      `Material (${choice.at.x.toFixed(2)}, ${choice.at.y.toFixed(2)}) m`,
      "The bracket holds the accepted material mark.",
    );
  }
  function joinAt(choice: PieceMark) {
    selectPiece(choice);
    if (!first) {
      first = choice;
      announce(
        "First mark set",
        "assembly",
        "Choose a second piece.",
        "Tap another piece or use Join selected.",
      );
      return;
    }
    const kind = select("joint").value as "pin" | "fasten";
    lab.joinPieces(first, choice, kind);
    first = undefined;
    announce(
      "Pieces joined",
      `assembly · ${kind}`,
      "Two material marks",
      "The live pieces are connected at the selected marks.",
    );
  }
  function place(at: XY) {
    if (
      !Number.isFinite(at.x) ||
      !Number.isFinite(at.y) ||
      at.x < 0 ||
      at.x > 8.5 ||
      at.y < 0 ||
      at.y > 4.4
    )
      throw Error("Choose a finite world position inside the workbench.");
    if (tool === "nozzle") {
      if (streaming) lab.source(at, number("stream-rate"));
      nozzle = { ...at };
      announce(
        "Nozzle moved",
        "emitter.stream",
        `(${at.x.toFixed(1)}, ${at.y.toFixed(1)}) m`,
        "Future births use the new location.",
      );
      return;
    }
    if (tool === "fanA" || tool === "fanB") {
      const s = lab.snapshot().settings,
        i = tool === "fanA" ? 0 : 1;
      const fans: Settings["fans"] =
        i === 0
          ? [{ ...s.fans[0], at }, s.fans[1]]
          : [s.fans[0], { ...s.fans[1], at }];
      lab.configure({ ...s, fans });
      announce(
        `Fan ${i ? "B" : "A"} moved`,
        "parallelFan · wind",
        `(${at.x.toFixed(1)}, ${at.y.toFixed(1)}) m`,
        "The combined wind is sampled at each moving grain.",
      );
      return;
    }
    if (tool === "punch") {
      const p = currentPiece(),
        local = localAt(p, at);
      punch(
        mark(local.x - 0.25, local.y - 0.25),
        mark(local.x + 0.25, local.y + 0.25),
        p,
      );
      return;
    }
    const choice = pick(lab.snapshot(), at, selected, tool === "inspect");
    if (!choice) throw Error("Tap inside a live piece.");
    useChoice(choice);
  }
  function useChoice(choice: PieceMark) {
    if (tool === "inspect") inspect(choice);
    else if (tool === "strike") strike(choice);
    else if (tool === "pin" || tool === "fasten") catchAt(choice, tool);
    else if (tool === "join") joinAt(choice);
  }
  function punch(a: XY, b: XY, p: Piece) {
    if (lab.snapshot().bodies.length !== 1)
      throw Error("Reset to one pane before punching.");
    const x = Math.min(a.x, b.x),
      y = Math.min(a.y, b.y),
      w = Math.abs(b.x - a.x),
      h = Math.abs(b.y - a.y);
    if (w < 0.1 || h < 0.1) throw Error("Drag a larger rectangle.");
    const hole = new Region(stock, [rectangle(x, y, w, h)]);
    const cover = footprintCoverage(hole, [{ id: p.id, region: p.region }]);
    if (Math.abs(cover.blockedArea() - w * h) > 1e-8)
      throw Error("The punch must fit inside solid material.");
    const result = subtractRegions(p.region, hole);
    if (!result) throw Error("The punch would remove the whole pane.");
    const position = plateFrame(p.region, 1).world(
      centroid(result.region),
      p.pose,
    );
    reset(result.region, position, p.pose.angle);
    announce(
      "Pane punched",
      "footprintCoverage · subtractRegions",
      `${w.toFixed(2)} × ${h.toFixed(2)} m`,
      "The new pane contains the cutout.",
    );
  }
  function draw(points: readonly XY[]) {
    const same = (a: XY, b: XY) => a.x === b.x && a.y === b.y;
    const outline = points.filter((p, i) => !i || !same(p, points[i - 1]!));
    if (outline.length > 1 && same(outline[0]!, outline.at(-1)!)) outline.pop();
    if (outline.length < 3) throw Error("Draw at least three corners.");
    const region = drawing(outline),
      position = centroid(region);
    reset(region, position);
    announce(
      "Pane drawn",
      "Region · assembly",
      `${outline.length} outline points`,
      "Your outline is now pinned on the workbench.",
    );
  }

  for (const el of Array.from(
    document.querySelectorAll<HTMLButtonElement>("[data-tool]"),
  ))
    el.onclick = () =>
      command(() => {
        tool = el.dataset.tool as Tool;
        first = undefined;
        gesture = undefined;
        for (const b of Array.from(
          document.querySelectorAll<HTMLButtonElement>("[data-tool]"),
        ))
          b.setAttribute("aria-pressed", String(b === el));
        text("hint", hints[tool]);
        canvas.dataset.tool = tool;
      });
  function point(e: PointerEvent) {
    return camera(canvas).client(e);
  }
  canvas.onpointerdown = (e) => {
    if (gesture || !attached || !displayed || e.button !== 0) return;
    const at = point(e);
    if (["draw", "punch", "nozzle", "fanA", "fanB"].includes(tool)) {
      let piece: Piece | undefined;
      try {
        if (tool === "punch") {
          piece = displayed.bodies.find((p) => p.id === selected?.id);
          if (!piece) throw Error("Choose a displayed piece first.");
        }
      } catch (error) {
        command(() => {
          throw error;
        });
        return;
      }
      gesture = { pointer: e.pointerId, points: [at], piece };
      canvas.setPointerCapture(e.pointerId);
    } else {
      // Resolve what the visitor saw before command() settles elapsed time.
      // A retired identity must be selected again; never pick its successor.
      const g =
        tool === "inspect"
          ? nearestGrain(
              displayed,
              at,
              Math.max(0.16, 8 / camera(canvas).scale),
            )
          : undefined;
      const choice = g
        ? undefined
        : pick(displayed, at, selected, tool === "inspect");
      command(() => {
        const live = lab.snapshot();
        if (g) {
          if (!live.grains.some((p) => p.id === g.id))
            throw Error("That grain has left the workbench. Select another.");
          grain = g.id;
          announce(
            "Grain selected",
            "Flight.wind",
            `Grain at (${g.x.toFixed(2)}, ${g.y.toFixed(2)})`,
            "Read the combined wind and drag below.",
          );
        } else {
          if (!choice) throw Error("Tap inside a displayed piece.");
          if (!live.bodies.some((p) => p.id === choice.id))
            throw Error("That piece separated. Select a live piece.");
          useChoice(choice);
        }
      });
    }
  };
  canvas.onpointermove = (e) => {
    if (gesture?.pointer !== e.pointerId) return;
    const at = point(e),
      prev = gesture.points.at(-1)!;
    if (tool === "draw") {
      if (
        gesture.points.length < 64 &&
        Math.hypot(at.x - prev.x, at.y - prev.y) > 0.12
      )
        gesture.points.push(at);
    } else gesture.points = [gesture.points[0]!, at];
    render();
  };
  canvas.onpointerup = (e) => {
    if (gesture?.pointer !== e.pointerId) return;
    const g = gesture,
      at = point(e);
    gesture = undefined;
    command(() => {
      if (tool === "draw") {
        const start = g.points[0]!,
          last = g.points.at(-1)!;
        if (
          Math.hypot(at.x - last.x, at.y - last.y) > 0.12 &&
          Math.hypot(at.x - start.x, at.y - start.y) > 0.12
        )
          g.points.push(at);
        if (
          g.points.length > 1 &&
          Math.hypot(
            g.points.at(-1)!.x - start.x,
            g.points.at(-1)!.y - start.y,
          ) <= 0.12
        )
          g.points.pop();
        draw(g.points);
      } else if (tool === "punch" && g.piece) {
        const live = lab.snapshot().bodies.find((p) => p.id === g.piece!.id);
        if (!live) throw Error("That pane separated. Select a live pane.");
        punch(localAt(g.piece, g.points[0]!), localAt(live, at), live);
      } else place(at);
    });
  };
  const cancel = (e: PointerEvent) => {
    if (gesture?.pointer === e.pointerId) {
      gesture = undefined;
      render();
    }
  };
  canvas.onpointercancel = cancel;
  canvas.onlostpointercapture = cancel;

  button("play").onclick = () =>
    command(() => {
      if (failed && !playing) throw Error("Retry the owed time first.");
      playing = !playing;
      last = performance.now();
    });
  button("step").onclick = () => command(step);
  function step() {
    if (failed) throw Error("Retry the failed advance first.");
    playing = false;
    observe(lab.advance(1), "step");
  }
  button("reset").onclick = () => command(() => reset());
  button("solid").onclick = () => command(() => reset(pane()));
  button("punched").onclick = () => command(() => reset(pane(true)));
  button("throw").onclick = () => command(() => strike());
  button("catch").onclick = () =>
    command(() =>
      catchAt(currentMark(), select("joint").value as "pin" | "fasten"),
    );
  button("release").onclick = () =>
    command(() => {
      lab.release();
      first = undefined;
      announce(
        "Connections released",
        "assembly · release",
        "All brackets",
        "Pieces can move freely.",
      );
    });
  button("join-start").onclick = () =>
    command(() => {
      first = currentMark();
      announce(
        "First mark set",
        "assembly",
        "Choose another piece.",
        "Select a second piece and join it.",
      );
    });
  button("join-finish").onclick = () =>
    command(() => {
      if (!first) throw Error("Mark the first piece before joining.");
      joinAt(currentMark());
    });
  button("stream").onclick = () =>
    command(() => {
      lab.source(nozzle, streaming ? 0 : number("stream-rate"));
      streaming = !streaming;
      announce(
        streaming ? "Stream running" : "Stream stopped",
        "emitter.stream",
        `${number("stream-rate")} requests/s`,
        "Live, served and missed counts appear in the measurements.",
      );
    });
  button("burst").onclick = () =>
    command(() => {
      lab.burst(nozzle, 12);
      announce(
        "Burst requested",
        "emitter.along",
        "12 distinct nozzle sites",
        "The next accepted interval admits the available grains.",
      );
    });
  button("retry").onclick = () =>
    command(() => {
      const operation = failed;
      if (!operation) return;
      failed = undefined;
      const report = operation === "step" ? lab.advance(1) : lab.elapse(0, 32);
      observe(report, operation);
      if (!failed) {
        playing = operation === "owed";
        last = performance.now();
        announce(
          operation === "step" ? "Step recovered" : "Owed time recovered",
          operation === "step" ? "advance(1)" : "elapse(0)",
          "Updated cause",
          operation === "step"
            ? "The step was accepted; playback remains paused."
            : "The accepted scene resumed.",
        );
      }
    });
  select("piece").onchange = () =>
    command(() => {
      const p = lab
        .snapshot()
        .bodies.find((p) => pieceNames.get(p.id) === select("piece").value);
      if (p) selectPiece({ id: p.id, at: middle(p) });
    });
  select("grain").onchange = () =>
    command(() => {
      grain = lab
        .snapshot()
        .grains.find((g) => grainNames.get(g.id) === select("grain").value)?.id;
    });
  button("place").onclick = () =>
    command(() => place({ x: number("place-x"), y: number("place-y") }));
  button("draw-submit").onclick = () =>
    command(() =>
      draw(
        element<HTMLTextAreaElement>("outline")
          .value.trim()
          .split(/\n/)
          .map((row) => {
            const fields = row.split(",").map((field) => field.trim());
            const parts = fields.map(Number);
            if (
              fields.length !== 2 ||
              fields.some((field) => !field) ||
              parts.some((n) => !Number.isFinite(n))
            )
              throw Error("Enter one x,y pair per line.");
            return { x: parts[0]!, y: parts[1]! };
          }),
      ),
    );
  const units: Record<string, string> = {
    speed: " m/s",
    rating: " N·s",
    bounce: "",
    pull: " N/m",
    push: " N/m",
    damping: " N·s/m",
    "stream-rate": "/s",
    "aim-a": "°",
    "aim-b": "°",
  };
  function output(id: string, value: string) {
    document.querySelector<HTMLOutputElement>(`output[for="${id}"]`)!.value =
      value;
  }
  for (const [id, unit] of Object.entries(units)) {
    const show = () => output(id, input(id).value + unit);
    show();
    input(id).oninput = () => {
      show();
      if (!["speed"].includes(id))
        command(() => {
          if (id === "stream-rate") {
            if (streaming) lab.source(nozzle, number(id));
          } else applySettings();
        });
    };
  }
  for (const id of [
    "direction",
    "enable-a",
    "enable-b",
    "collisions",
    "cohesion",
  ])
    element(id).onchange = () => command(applySettings);
  input("rate").oninput = () =>
    command(() => {
      const rate = 0.045 ** (1 - number("rate") / 100);
      lab.rate(rate);
      output("rate", `${rate.toFixed(3)}×`);
    });
  output("rate", "1.000×");
  input("view").onchange = () =>
    command(() => {
      attached = checked("view");
      canvas.style.visibility = attached ? "visible" : "hidden";
      const loading = element("loading");
      loading.hidden = attached;
      loading.textContent = "Canvas detached. The simulation continues.";
    });
  canvas.addEventListener("contextlost", () => {
    lost = true;
  });
  canvas.addEventListener("contextrestored", () => {
    lost = false;
    render();
  });
  canvas.onkeydown = (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (
      e.key === " " ||
      e.key === "ArrowRight" ||
      e.key.toLowerCase() === "s"
    ) {
      e.preventDefault();
      command(() => {
        if (e.key === " ") {
          if (failed) throw Error("Retry the owed time first.");
          playing = !playing;
          last = performance.now();
        } else if (e.key === "ArrowRight") {
          step();
        } else strike();
      });
    }
  };
  const resize = new ResizeObserver(() => {
    if (attached && !lost) render();
  });
  resize.observe(canvas);
  document.addEventListener("visibilitychange", () => {
    stop();
    last = performance.now();
    schedule();
  });
  window.addEventListener("pagehide", (e) => {
    stop();
    if (!e.persisted) {
      resize.disconnect();
      lab.dispose();
    }
  });
  window.addEventListener("pageshow", (e) => {
    if (e.persisted) {
      last = performance.now();
      render();
      schedule();
    }
  });
  element("loading").hidden = true;
  element<HTMLFieldSetElement>("controls").disabled = false;
  render();
  schedule();
}

start().catch((error) => {
  console.error(error);
  element("loading").hidden = false;
  textError(error);
});
function textError(error: unknown) {
  element("loading").textContent =
    `Could not start the workbench: ${errorText(error)}. Reload to retry.`;
}
