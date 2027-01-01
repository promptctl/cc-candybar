import {
  accepted,
  actionHost,
  argumentContract,
  beginRefit,
  colourRamp,
  colourTransform,
  compositeInk,
  createTimedWorld,
  displayAction,
  emptyFit,
  fadeAt,
  finishRefit,
  fitCells,
  gestures,
  installAction,
  installArgumentAction,
  linearRGB,
  livePlacement,
  picture,
  pictureSurface,
  pointVelocity,
  premultipliedInk,
  Region,
  retained,
  samplePosition,
  skipContribution,
  straightInk,
  stripePhase,
  type ActionRef,
  type ArgumentAction,
  type ArgumentActionRef,
  type CellLayout,
  type CommittedPosition,
  type DesktopMapping,
  type PickedAction,
  type Elapsed,
  type Face,
  type GestureId,
  type LinearRGB,
  type Lifetime,
  type LiveAction,
  type Picture,
  type PictureCamera,
  type PictureLayer,
  type Quantity,
  type Reference,
  type Refitted,
  type SpatialPlane,
  type Step,
  type SurfacePoint,
  type TextSpan,
  type Tick,
  type Viewport,
} from "@promptctl/candymotion";
import {
  assembly,
  captureLoad,
  loadRapier,
  type AssemblyFrame,
  type Body,
  type BodyForce,
  type BodyImpulse,
} from "@promptctl/candymotion/rapier";
import {
  clusterCellWidth,
  createAlternateFont,
  createFoundryFont,
  perforatedBacking,
  rectContour,
  vectorEmblem,
  type EmblemKind,
  type RetirableFont,
} from "./fonts.js";

export type RapierFork = Awaited<ReturnType<typeof loadRapier>>;
export type AuthorVariant = "text" | "emblem";
export type CameraName = "overview" | "detail";

export interface RouteSpec {
  readonly id: string;
  readonly key: string;
  readonly badge: string;
  readonly label: string;
  readonly destination: string;
  readonly bay: string;
  readonly emblem: EmblemKind;
  readonly hue: LinearRGB;
}

export interface CommandProvider {
  readonly name: string;
  readonly defaultHandlerTag: string;
  readonly commandName: (spec: RouteSpec) => string;
  readonly effectName: (spec: RouteSpec) => string;
}

export const defaultCommandProvider: CommandProvider = Object.freeze({
  name: "foundry-dispatch-provider",
  defaultHandlerTag: "foundry-dispatch-v1",
  commandName: (spec: RouteSpec) => `Dispatch ${spec.key} (${spec.destination})`,
  effectName: (spec: RouteSpec) => `dispatch:${spec.id}`,
});

export interface FoundryOptions {
  readonly variant?: AuthorVariant;
  readonly font?: RetirableFont;
  readonly commandProvider?: CommandProvider;
  readonly columns?: number;
  readonly reducedMotion?: boolean;
  readonly routes?: readonly RouteSpec[];
  readonly overviewViewport?: Viewport;
  readonly detailViewport?: Viewport;
  readonly overviewMapping?: DesktopMapping;
  readonly detailMapping?: DesktopMapping;
  readonly onEffect?: (effectName: string, routeId: string) => void;
  readonly recordReceipts?: boolean;
  /** Optional test hook to veto a specific proposed tick after Rapier steps. */
  readonly refuseOnTick?: (tick: number) => boolean;
}

export interface DispatchArgument {
  readonly routeId: string;
  readonly bay: string;
  readonly markX: number;
  readonly markY: number;
}

export interface DispatchedEntry {
  readonly sequence: number;
  readonly routeId: string;
  readonly key: string;
  readonly label: string;
  readonly destination: string;
  readonly bay: string;
  readonly tick: number;
  readonly revision: number;
  readonly via: string;
  readonly handlerTag: string;
}

export interface CarrierSnapshot {
  readonly routeId: string;
  readonly key: string;
  readonly badge: string;
  readonly label: string;
  readonly destination: string;
  readonly bay: string;
  readonly emblem: EmblemKind;
  readonly status: "waiting" | "dispatched";
  readonly available: boolean;
  readonly focused: boolean;
  readonly selected: boolean;
  readonly hovered: boolean;
  readonly bodyLife: string;
  readonly placementIdentity: symbol;
  readonly slotIndex: number;
  readonly anchorX: number;
  readonly x: number;
  readonly y: number;
  readonly angle: number;
  readonly vx: number;
  readonly vy: number;
  readonly spin: number;
  readonly sleeping: boolean;
  readonly stripeMaterial: number;
  readonly stripeWorld: number;
  readonly colourLinear: LinearRGB;
  readonly colourSrgb: { readonly r: number; readonly g: number; readonly b: number };
  readonly layout: CellLayout | undefined;
  readonly emblemRegion: Region<symbol> | undefined;
}

export interface PickedMark {
  readonly routeId: string;
  readonly camera: CameraName;
  readonly localX: number;
  readonly localY: number;
  readonly depthM: number;
  readonly stripePhase: number;
}

export interface FoundryScene {
  readonly variant: AuthorVariant;
  readonly tick: number;
  readonly revision: number;
  readonly backlog: number;
  readonly remainderMs: string;
  readonly rate: number;
  readonly nativeSteps: number;
  readonly reducedMotion: boolean;
  readonly selectedRouteId: string | undefined;
  readonly focusedRouteId: string | undefined;
  readonly heldRouteId: string | undefined;
  readonly pickedMark: PickedMark | undefined;
  readonly carriers: readonly CarrierSnapshot[];
  readonly ledger: readonly DispatchedEntry[];
  readonly trayCount: number;
  readonly waitingCount: number;
  readonly wakeTick: number | undefined;
  readonly wakeCause: string | undefined;
  readonly lastEffectCount: number;
  readonly lastActivation: string | undefined;
  readonly stripeOriginX: number;
}

export interface FoundryOperation {
  readonly accepted: boolean;
  readonly cause?: string;
  readonly completed?: number;
  readonly tick?: number;
  readonly target?: unknown;
}

export interface IntervalReceipt {
  readonly tick: number;
  readonly revision: number;
  readonly sources: readonly string[];
}

interface BoardLedgerState {
  readonly dispatched: readonly DispatchedEntry[];
  readonly nextSequence: number;
}

type CommittedCarrierPose = CommittedPosition & { readonly angle: number };

interface CarrierRuntime<W extends symbol> {
  spec: RouteSpec;
  readonly bodyKey: symbol;
  readonly pinKey: symbol;
  readonly source: symbol;
  readonly face: Face<symbol>;
  readonly drive: Lifetime<W>;
  actionRef: ActionRef<W>;
  argRef: ArgumentActionRef<W, DispatchArgument>;
  handlerTag: string;
  available: boolean;
  status: "waiting" | "dispatched";
  slotIndex: number;
  layout: CellLayout | undefined;
  emblemRegion: Region<symbol> | undefined;
  layoutRevision: number;
  committedPrev: CommittedCarrierPose | undefined;
  committedCurr: CommittedCarrierPose;
}

interface CarrierInkRecord {
  readonly routeId: string;
  readonly layout: CellLayout | undefined;
  readonly emblem: Region<symbol> | undefined;
  readonly revision: number;
}

const STEP: Step = { unit: "simulation ms", value: 10 };
const px = (value: number): Quantity<"px"> => ({ unit: "px", value });

// [LAW:one-source-of-truth] Single canonical geometry shared by Rapier physics,
// perspective picking surfaces, browser rendering, and verification tests.
export const BOARD_GEOMETRY = Object.freeze({
  cardHalfW: 0.24,
  cardHalfH: 0.17,
  cardZ: 3.2,
  backingZ: 3.32,
  rearBayZ: 3.45,
  railY: 0.86,
  hangY: 0.51,
  trayY: -0.82,
  trayHalfW: 1.75,
  trayWallH: 0.24,
  backingOriginY: 0.25,
  backingHalfW: 1.8,
  backingHalfH: 0.72,
  apertureHalfW: 0.26,
  apertureHalfH: 0.2,
  apertureOffsetY: -0.28,
});

const CARD_HALF_W = BOARD_GEOMETRY.cardHalfW;
const CARD_HALF_H = BOARD_GEOMETRY.cardHalfH;
const CARD_Z = BOARD_GEOMETRY.cardZ;
const BACKING_Z = BOARD_GEOMETRY.backingZ;
const REAR_BAY_Z = BOARD_GEOMETRY.rearBayZ;
const RAIL_Y = BOARD_GEOMETRY.railY;
const HANG_Y = BOARD_GEOMETRY.hangY;
const TRAY_Y = BOARD_GEOMETRY.trayY;
const TROLLEY_HALF_H = 0.03;
const RAIL_HALF_H = 0.02;
const TROLLEY_MASS = 2;
const SUSPENSION = RAIL_Y - HANG_Y;

export const DEFAULT_TEXT_ROUTES: readonly RouteSpec[] = Object.freeze([
  {
    id: "route-a-north",
    key: "A",
    badge: "A",
    label: " A·N",
    destination: "North Yard",
    bay: "Bay 1",
    emblem: "ring",
    hue: linearRGB(0.95, 0.62, 0.14),
  },
  {
    id: "route-a-east",
    key: "A",
    badge: "A",
    label: " A·E",
    destination: "East Pier",
    bay: "Bay 2",
    emblem: "diamond",
    hue: linearRGB(0.22, 0.78, 0.64),
  },
  {
    id: "route-e-relay",
    key: "e\u0301",
    badge: "e\u0301",
    label: " e\u0301·R",
    destination: "Relay Gate",
    bay: "Bay 3",
    emblem: "chevron",
    hue: linearRGB(0.42, 0.62, 0.96),
  },
  {
    id: "route-jie-harbour",
    key: "界",
    badge: "界",
    label: " 界·H",
    destination: "Harbour",
    bay: "Bay 4",
    emblem: "hex",
    hue: linearRGB(0.92, 0.38, 0.42),
  },
  {
    id: "route-c-foundry",
    key: "C",
    badge: "C",
    label: " C·F",
    destination: "Foundry",
    bay: "Bay 5",
    emblem: "seal",
    hue: linearRGB(0.76, 0.56, 0.95),
  },
]);

export const DEFAULT_EMBLEM_ROUTES: readonly RouteSpec[] = Object.freeze([
  {
    id: "emblem-ring-west",
    key: "A",
    badge: "◯",
    label: "Ring",
    destination: "West Siding",
    bay: "Slot 1",
    emblem: "ring",
    hue: linearRGB(0.94, 0.56, 0.2),
  },
  {
    id: "emblem-ring-south",
    key: "A",
    badge: "◇",
    label: "Diamond",
    destination: "South Lock",
    bay: "Slot 2",
    emblem: "diamond",
    hue: linearRGB(0.28, 0.82, 0.66),
  },
  {
    id: "emblem-chevron",
    key: "V",
    badge: "⌃",
    label: "Chevron",
    destination: "Signal Tower",
    bay: "Slot 3",
    emblem: "chevron",
    hue: linearRGB(0.48, 0.68, 0.96),
  },
  {
    id: "emblem-hex",
    key: "H",
    badge: "⬡",
    label: "Hex",
    destination: "Dock Basin",
    bay: "Slot 4",
    emblem: "hex",
    hue: linearRGB(0.88, 0.44, 0.48),
  },
  {
    id: "emblem-seal",
    key: "S",
    badge: "▣",
    label: "Seal",
    destination: "Central Shed",
    bay: "Slot 5",
    emblem: "seal",
    hue: linearRGB(0.78, 0.58, 0.94),
  },
]);

function unwrap<T>(outcome: { readonly accepted: boolean; readonly result?: T; readonly cause?: string }): T {
  if (!outcome.accepted) {
    throw Error(`Signal Foundry edit refused: ${outcome.cause ?? "unknown"}`);
  }
  return outcome.result as T;
}

function makeTextSpans(text: string, action: symbol): readonly TextSpan[] {
  // [LAW:one-source-of-truth] Partition the route string cleanly on grapheme boundaries.
  const segments = Array.from(
    new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text),
  );
  return segments.map((seg) => ({
    start: seg.index,
    end: seg.index + seg.segment.length,
    action: seg.segment === " " ? undefined : action,
  }));
}

function slotAnchorX(index: number, total: number): number {
  const spacing = 0.62;
  return (index - (total - 1) / 2) * spacing;
}

function bodyPlane(
  frame: symbol,
  x: number,
  y: number,
  angle: number,
  z = CARD_Z,
): SpatialPlane<symbol> {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return {
    frame,
    origin: [x, y, z],
    u: [c, s, 0],
    v: [-s, c, 0],
  };
}

/**
 * Signal Foundry departure board built strictly from public CandyMotion exports.
 * Drives both the playable Pages demo and the independent installation checks.
 */
export function createFoundryBoard(
  native: RapierFork,
  options: FoundryOptions = {},
) {
  const variant: AuthorVariant = options.variant ?? "text";
  const font: RetirableFont =
    options.font ??
    (variant === "text" ? createFoundryFont() : createAlternateFont());
  // [LAW:locality-or-seam] Command naming & effect routing come from an explicit provider seam.
  const commandProvider: CommandProvider =
    options.commandProvider ?? defaultCommandProvider;
  const routes =
    options.routes ??
    (variant === "text" ? DEFAULT_TEXT_ROUTES : DEFAULT_EMBLEM_ROUTES);
  let columns = options.columns ?? (variant === "text" ? 6 : 8);
  let reducedMotion = options.reducedMotion ?? false;
  let stripeOriginX = 0;

  // Instrument Rapier step calls without altering solver semantics.
  let nativeSteps = 0;
  class MeasuredWorld extends native.World {
    override step(eventQueue?: InstanceType<RapierFork["EventQueue"]>) {
      nativeSteps++;
      super.step(eventQueue);
    }
    static override restoreSnapshot(bytes: Uint8Array): MeasuredWorld {
      const restored = native.World.restoreSnapshot(bytes);
      Object.setPrototypeOf(restored, MeasuredWorld.prototype);
      return restored;
    }
  }
  const fork: RapierFork = { ...native, World: MeasuredWorld };

  const worldScope = Symbol(`signal-foundry:${variant}`);
  type WorldScope = typeof worldScope;
  const world = createTimedWorld(worldScope, STEP);

  // Colour mapping (V03) and sRGB encoding.
  const statusRamp = colourRamp(
    { at: 0, colour: linearRGB(0.18, 0.22, 0.25) },
    { at: 1, colour: linearRGB(0.95, 0.65, 0.18) },
  );
  const srgbEncode = colourTransform("srgb");

  // Material frame shared by all carrier card regions.
  const cardFrame = Symbol("carrier-card");
  const cardRegion = new Region(cardFrame, [
    rectContour(
      cardFrame,
      -CARD_HALF_W,
      -CARD_HALF_H,
      CARD_HALF_W * 2,
      CARD_HALF_H * 2,
    ),
  ]);
  const backingFrame = Symbol("perforated-backing");
  const backingRegion = perforatedBacking(
    backingFrame,
    BOARD_GEOMETRY.backingHalfW,
    BOARD_GEOMETRY.backingHalfH,
    BOARD_GEOMETRY.apertureHalfW,
    BOARD_GEOMETRY.apertureHalfH,
    0,
    BOARD_GEOMETRY.apertureOffsetY,
  );
  const backingFace: Face<symbol> = Object.freeze({
    id: Symbol("backing-face"),
    representation: backingFrame,
    domain: "face" as const,
  });
  const rearBayFrame = Symbol("rear-bay");
  const rearBayRegion = new Region(rearBayFrame, [
    rectContour(rearBayFrame, -0.32, -0.26, 0.64, 0.52),
  ]);
  const rearBayFace: Face<symbol> = Object.freeze({
    id: Symbol("rear-bay-face"),
    representation: rearBayFrame,
    domain: "face" as const,
  });

  // Rapier bodies: overhead fixed rail, receiving tray (floor + walls), and swinging carriers.
  const railKey = Symbol("overhead-rail");
  const trayFloorKey = Symbol("tray-floor");
  const trayLeftKey = Symbol("tray-left");
  const trayRightKey = Symbol("tray-right");
  const bodies: Body[] = [
    {
      id: railKey,
      x: 0,
      y: RAIL_Y - TROLLEY_HALF_H - RAIL_HALF_H,
      shape: { kind: "box", halfWidth: 1.9, halfHeight: RAIL_HALF_H },
      friction: 0,
      motion: { kind: "fixed" },
    },
    {
      id: trayFloorKey,
      x: 0,
      y: TRAY_Y,
      shape: { kind: "box", halfWidth: 1.75, halfHeight: 0.06 },
      friction: 0.85,
      restitution: 0.12,
      motion: { kind: "fixed" },
    },
    {
      id: trayLeftKey,
      x: -1.72,
      y: TRAY_Y + 0.24,
      shape: { kind: "box", halfWidth: 0.05, halfHeight: 0.24 },
      motion: { kind: "fixed" },
    },
    {
      id: trayRightKey,
      x: 1.72,
      y: TRAY_Y + 0.24,
      shape: { kind: "box", halfWidth: 0.05, halfHeight: 0.24 },
      motion: { kind: "fixed" },
    },
  ];

  const carrierSpecs = routes.map((spec, index) => {
    const anchorX = slotAnchorX(index, routes.length);
    const bodyKey = Symbol(`carrier:${spec.id}`);
    const pinKey = Symbol(`pin:${spec.id}`);
    const trolleyKey = Symbol(`trolley:${spec.id}`);
    const halfWidth = 0.08;
    bodies.push({
      id: trolleyKey,
      x: anchorX,
      y: RAIL_Y,
      shape: { kind: "box", halfWidth, halfHeight: TROLLEY_HALF_H },
      friction: 0,
      motion: {
        kind: "dynamic",
        density: TROLLEY_MASS / (4 * halfWidth * TROLLEY_HALF_H),
      },
    });
    // Gentle staggered horizontal velocity sets the route tags visibly swinging.
    const swingVx = (index % 2 === 0 ? 1 : -1) * (0.22 + index * 0.03);
    bodies.push({
      id: bodyKey,
      x: anchorX,
      y: HANG_Y,
      shape: { kind: "box", halfWidth: CARD_HALF_W, halfHeight: CARD_HALF_H },
      friction: 0.72,
      restitution: 0.15,
      // Match the centre velocity to a stationary hinge from the first step.
      motion: {
        kind: "dynamic",
        density: 1.4,
        vx: swingVx,
        spin: swingVx / SUSPENSION,
      },
    });
    return { spec, index, trolleyKey, bodyKey, pinKey };
  });

  const [rigidState, rigidActuation] = unwrap(
    world.edit((d) =>
      assembly(d, fork, {
        gravity: { x: 0, y: -9.81 },
        bodies,
      }),
    ),
  );

  // Admitted ledger state in the same world so dispatches and physics commit atomically.
  const initialLedger: BoardLedgerState = Object.freeze({
    dispatched: Object.freeze([]),
    nextSequence: 1,
  });
  const ledgerState: Reference<WorldScope, BoardLedgerState> = unwrap(
    world.install<BoardLedgerState>(
      {
        id: Symbol("departure-ledger"),
        initial: initialLedger,
      },
      (s) =>
        Object.freeze({
          dispatched: Object.freeze([...s.dispatched]),
          nextSequence: s.nextSequence,
        }),
    ),
  );

  // Optional veto constraint for late-refusal testing (never enabled in visitor demo).
  if (options.refuseOnTick) {
    const refuse = options.refuseOnTick;
    unwrap(
      world.connect(
        [
          {
            role: "rigid",
            accepts: (_frame: AssemblyFrame) => !refuse(world.time.tick.value + 1),
          },
        ],
        { rigid: rigidState },
      ),
    );
  }

  // External host effects counter + log.
  const effects: Array<{ readonly name: string; readonly routeId: string }> = [];
  const runHostEffect = (name: string) => {
    const routeId = name.replace(/^dispatch:/, "");
    effects.push({ name, routeId });
    options.onEffect?.(name, routeId);
    return undefined;
  };
  const host = actionHost(world, runHostEffect);

  // Author argument contract (distinct per author variant!).
  const dispatchContract = argumentContract<DispatchArgument>((arg) =>
    Object.freeze({
      routeId: arg.routeId,
      bay: arg.bay,
      markX: arg.markX,
      markY: arg.markY,
    }),
  );

  // Retained ink cache keyed by carrier source identity.
  let cacheReleases = 0;
  let cacheBuilds = 0;
  let cacheReuses = 0;
  const inkCache = retained<symbol, string, { readonly bytes: number; readonly label: string }>(
    () => {
      cacheReleases++;
      return undefined;
    },
  );

  // Refit state for surviving queue placements.
  let currentFit: Refitted<CarrierInkRecord> = emptyFit<CarrierInkRecord>();
  let departedPlacements: ReadonlyArray<{ readonly identity: symbol; readonly routeId: string }> = [];

  // Map from carrier id -> runtime record.
  const carriers = new Map<string, CarrierRuntime<WorldScope>>();
  const carrierOrder: CarrierRuntime<WorldScope>[] = [];

  // Build initial text fit / vector emblem and install live actions atomically.
  let lastActivation: string | undefined;

  // [LAW:single-enforcer] One atomic transition checks accepted ledger state,
  // releases the carrier's rail pin, appends the departure entry, and marks
  // both live admissions unavailable in the same world edit so reentrant
  // activations inside onEffect immediately see available === false.
  function applyDispatchEdit(
    draft: Parameters<LiveAction<WorldScope>["edit"]>[0],
    runtime: CarrierRuntime<WorldScope>,
    bay: string,
    via: string,
    handlerTag: string,
  ): undefined {
    const prev = unwrap(world.read(ledgerState));
    if (prev.dispatched.some((e) => e.routeId === runtime.spec.id)) {
      throw Error(`carrier already dispatched: ${runtime.spec.id}`);
    }
    const frame = unwrap(world.read(rigidState));
    const pin = frame.connection(runtime.pinKey)!;
    draft.set(rigidState, {
      kind: "release and remove",
      id: pin.a.frame.local,
      connection: pin.id,
    });
    draft.withdraw(runtime.drive);
    const entry: DispatchedEntry = Object.freeze({
      sequence: prev.nextSequence,
      routeId: runtime.spec.id,
      key: runtime.spec.key,
      label: runtime.spec.label.trim(),
      destination: runtime.spec.destination,
      bay,
      tick: world.time.tick.value,
      revision: world.revision + 1,
      via,
      handlerTag,
    });
    draft.set(ledgerState, {
      dispatched: [...prev.dispatched, entry],
      nextSequence: prev.nextSequence + 1,
    });
    draft.set(runtime.actionRef, makeLiveCommand(runtime, via, false));
    draft.set(runtime.argRef, makeArgumentCommand(runtime, handlerTag, false));
    return undefined;
  }

  function makeLiveCommand(
    runtime: CarrierRuntime<WorldScope>,
    viaTag = "primary",
    availableOverride?: boolean,
  ): LiveAction<WorldScope> {
    return {
      key: runtime.spec.key,
      name: commandProvider.commandName(runtime.spec),
      available:
        availableOverride ?? (runtime.available && runtime.status === "waiting"),
      effect: commandProvider.effectName(runtime.spec),
      edit: (draft) =>
        applyDispatchEdit(
          draft,
          runtime,
          runtime.spec.bay,
          viaTag,
          runtime.handlerTag,
        ),
    };
  }

  function makeArgumentCommand(
    runtime: CarrierRuntime<WorldScope>,
    handlerTag: string,
    availableOverride?: boolean,
  ): ArgumentAction<WorldScope, DispatchArgument> {
    return {
      contract: dispatchContract,
      name: commandProvider.commandName(runtime.spec),
      available:
        availableOverride ?? (runtime.available && runtime.status === "waiting"),
      effect: commandProvider.effectName(runtime.spec),
      edit: (draft, arg) =>
        applyDispatchEdit(draft, runtime, arg.bay, "pointer", handlerTag),
    };
  }

  function syncCarrierActions(
    runtime: CarrierRuntime<WorldScope>,
    viaTag?: string,
  ) {
    unwrap(
      world.edit((d) => {
        d.set(runtime.actionRef, makeLiveCommand(runtime, viaTag));
        d.set(
          runtime.argRef,
          makeArgumentCommand(runtime, runtime.handlerTag),
        );
        return undefined;
      }),
    );
  }

  function materialStripe() {
    return stripePhase(
      { frame: cardFrame, x: stripeOriginX, y: 0 },
      { unit: "m", value: 0.25 },
    );
  }

  function fitCarrierInk(runtime: CarrierRuntime<WorldScope>): CellLayout | undefined {
    if (variant === "emblem") {
      runtime.emblemRegion = vectorEmblem(cardFrame, runtime.spec.emblem, 0.12);
      return undefined;
    }
    const text = runtime.spec.label;
    return fitCells(
      text,
      makeTextSpans(text, runtime.source),
      {
        columns,
        width: 8,
        height: 16,
        baseline: 12,
        wrap: true,
        cells: clusterCellWidth,
      },
      font,
    );
  }

  // [LAW:single-enforcer] One atomic queue fit publisher owns refit identity
  // preservation, departed tracking, and retained cache pruning across all edits.
  function publishQueueFit() {
    const waiting = carrierOrder.filter((c) => c.status === "waiting");
    const pending = beginRefit(currentFit);
    const items = waiting.map((c, idx) => {
      c.slotIndex = idx;
      return {
        source: c.source,
        destination: {
          x: slotAnchorX(idx, Math.max(1, waiting.length)),
          y: HANG_Y,
        },
        ink: Object.freeze({
          routeId: c.spec.id,
          layout: c.layout,
          emblem: c.emblemRegion,
          revision: c.layoutRevision,
        }),
      };
    });
    const res = finishRefit(pending, pending.request, items, (ink) => ink);
    if (res.kind !== "fitted") return;
    currentFit = res.fit;
    departedPlacements = res.departed.map((p) => ({
      identity: p.identity,
      routeId: p.ink.routeId,
    }));
    inkCache.keep(waiting.map((c) => c.source));
  }

  const startPoseFrame = unwrap(world.read(rigidState));
  function suspend(item: (typeof carrierSpecs)[number]) {
    const bodyId = startPoseFrame.member(item.bodyKey)!;
    const trolley = startPoseFrame.member(item.trolleyKey)!;
    // [LAW:one-source-of-truth] Refitting changes the slot destination. Moving
    // the pin there instantaneously would kick the next tag out of the tray.
    const [drive] = unwrap(world.edit((draft) => {
      draft.set(rigidState, {
        kind: "pin",
        key: item.pinKey,
        a: { frame: { local: trolley }, x: 0, y: 0 },
        b: { frame: { local: bodyId }, x: 0, y: SUSPENSION },
        contacts: false,
      });
      const motor = draft.contribute(
        rigidActuation,
        { source: `slide:${item.spec.id}`, decide: () => "once" },
        (force: number): BodyForce => ({
          target: { id: trolley, accepts: "N" },
          at: { frame: { local: trolley }, x: 0, y: 0 },
          x: { unit: "N", value: force },
          y: { unit: "N", value: 0 },
        }),
        ["support", "target"],
        {
          support: accepted(rigidState, (frame) => frame.get(trolley)!, Object.is),
          target: accepted(ledgerState, ({ dispatched }) => {
            const waiting = carrierSpecs.filter(
              (c) => !dispatched.some((entry) => entry.routeId === c.spec.id),
            );
            return slotAnchorX(waiting.indexOf(item), waiting.length);
          }),
        },
        (support, target) => {
          const dx = target - support.x;
          // Ease in below 0.5 m/s, disengage within 2 mm at rest so the rail sleeps.
          if (Math.abs(dx) < 0.002 && Math.abs(support.vx) < 0.005)
            return skipContribution;
          const speed = Math.max(-0.5, Math.min(0.5, 3 * dx));
          return TROLLEY_MASS * 8 * (speed - support.vx);
        },
        captureLoad,
      );
      return [motor] as const;
    }));
    return drive;
  }

  // Initialize carriers and install their actions.
  for (const item of carrierSpecs) {
    const source = Symbol(`source:${item.spec.id}`);
    const bodyId = startPoseFrame.member(item.bodyKey)!;
    const pose = startPoseFrame.get(bodyId)!;
    const initialCommitted: CommittedCarrierPose = Object.freeze({
      id: item.bodyKey,
      at: { unit: "simulation ms" as const, value: 0 },
      point: { frame: "world" as const, x: pose.x, y: pose.y },
      angle: pose.angle,
    });
    const runtime: CarrierRuntime<WorldScope> = {
      spec: item.spec,
      bodyKey: item.bodyKey,
      pinKey: item.pinKey,
      source,
      face: Object.freeze({
        id: Symbol(`face:${item.spec.id}`),
        representation: cardFrame,
        domain: "face" as const,
      }),
      drive: suspend(item),
      actionRef: undefined as unknown as ActionRef<WorldScope>,
      argRef: undefined as unknown as ArgumentActionRef<WorldScope, DispatchArgument>,
      handlerTag: commandProvider.defaultHandlerTag,
      available: true,
      status: "waiting",
      slotIndex: item.index,
      layout: undefined,
      emblemRegion: undefined,
      layoutRevision: 1,
      committedPrev: undefined,
      committedCurr: initialCommitted,
    };
    runtime.layout = fitCarrierInk(runtime);
    const [actRef, argRef] = unwrap(
      world.edit((d) => [
        installAction(d, makeLiveCommand(runtime)),
        installArgumentAction(d, makeArgumentCommand(runtime, runtime.handlerTag)),
      ] as const),
    );
    runtime.actionRef = actRef;
    runtime.argRef = argRef;
    carriers.set(item.spec.id, runtime);
    carrierOrder.push(runtime);
  }

  // Publish the initial layout.
  publishQueueFit();

  // Focus first waiting route by default.
  let selectedRouteId: string | undefined = carrierOrder[0]?.spec.id;
  let hoveredRouteId: string | undefined;
  if (carrierOrder[0]) host.focus(carrierOrder[0].actionRef);

  // Rear bay action exposed through the perforated backing hole!
  const rearBayContract = argumentContract<string>((label) => label);
  const rearBayActionRef = unwrap(
    world.edit((d) => [
      installArgumentAction(d, {
        contract: rearBayContract,
        name: "Inspect Rear Bay",
        available: true,
        effect: "inspect:rear-bay",
        edit() {
          return undefined;
        },
      }),
    ] as const),
  )[0]!;

  // [LAW:one-type-per-behavior] Uniform camera rig eliminates per-camera branching.
  function createCameraRig<V extends symbol>(
    view: V,
    initialViewport: Viewport,
    initialMapping: DesktopMapping,
  ) {
    let surface = pictureSurface<V, symbol, WorldScope>(view);
    let viewport = initialViewport;
    let mapping = initialMapping;
    return {
      view,
      get viewport() {
        return viewport;
      },
      setConfig(nextViewport: Viewport, nextMapping: DesktopMapping) {
        viewport = nextViewport;
        mapping = nextMapping;
      },
      read(): Picture<V, symbol, WorldScope> | undefined {
        return surface.read();
      },
      capture(camera: PictureCamera, layers: readonly PictureLayer<symbol, WorldScope>[]) {
        const clip = new Region(view, [
          rectContour(view, 0, 0, viewport.width.value, viewport.height.value),
        ]);
        return picture<V, symbol, WorldScope>(view, mapping, clip, camera, layers);
      },
      output() {
        surface.dispose();
        surface = pictureSurface<V, symbol, WorldScope>(view);
        return surface;
      },
      submit(pic: Picture<V, symbol, WorldScope>, autoComplete: boolean) {
        const ticket = surface.submit(pic);
        if (autoComplete) surface.complete(ticket);
        return ticket;
      },
      complete: (ticket: symbol) => surface.complete(ticket),
      discard: (ticket: symbol) => surface.discard(ticket),
      pick: (desktop: { readonly x: number; readonly y: number }) =>
        surface.pick(desktop),
      invalidate: () => surface.invalidate(),
      dispose: () => surface.dispose(),
    };
  }

  const cameras = {
    overview: createCameraRig(
      Symbol("overview-view"),
      options.overviewViewport ?? {
        width: px(760),
        height: px(420),
        focalLength: px(560),
      },
      options.overviewMapping ?? { x: 0, y: 0, scale: 1 },
    ),
    detail: createCameraRig(
      Symbol("detail-view"),
      options.detailViewport ?? {
        width: px(320),
        height: px(240),
        focalLength: px(720),
      },
      options.detailMapping ?? { x: 0, y: 0, scale: 1 },
    ),
  };

  // Pointer gestures (I2) holding material anchors independently across views.
  const pointerGestures = gestures<symbol, { readonly routeId: string; readonly action: PickedAction<typeof worldScope> | undefined }>();
  const activePointers = new Map<
    string,
    { readonly gestureId: GestureId; readonly routeId: string; readonly camera: CameraName }
  >();
  let pickedMark: PickedMark | undefined;

  // [LAW:nothing-unseen] Full interval evidence is opt-in for verification.
  const receipts: IntervalReceipt[] = [];

  function syncDispatchedStatus() {
    const ledger = unwrap(world.read(ledgerState));
    const doneIds = new Set(ledger.dispatched.map((e) => e.routeId));
    let newlyDispatched = false;
    for (const c of carrierOrder) {
      if (doneIds.has(c.spec.id) && c.status === "waiting") {
        c.status = "dispatched";
        c.available = false;
        newlyDispatched = true;
      }
    }
    if (newlyDispatched) {
      publishQueueFit();
      // Move focus/selection to the next waiting carrier if current was dispatched.
      const nextWaiting = carrierOrder.find((c) => c.status === "waiting");
      if (nextWaiting && selectedRouteId && doneIds.has(selectedRouteId)) {
        selectedRouteId = nextWaiting.spec.id;
        host.focus(nextWaiting.actionRef);
      }
    }
  }

  function recordCommittedPositions() {
    const frame = unwrap(world.read(rigidState));
    const simMs = world.time.tick.value * STEP.value;
    for (const c of carrierOrder) {
      const id = frame.member(c.bodyKey);
      if (!id) continue;
      const pose = frame.get(id);
      if (!pose) continue;
      if (c.committedCurr.at.value !== simMs) {
        c.committedPrev = c.committedCurr;
        c.committedCurr = Object.freeze({
          id: c.bodyKey,
          at: { unit: "simulation ms" as const, value: simMs },
          point: { frame: "world" as const, x: pose.x, y: pose.y },
          angle: pose.angle,
        });
      }
    }
  }

  // [LAW:one-source-of-truth] Pixels and picking use the same committed
  // interpolation. No future pose is inferred across a simulation boundary.
  function carrierPose(c: CarrierRuntime<WorldScope>, atMs?: number) {
    const before = c.committedPrev, after = c.committedCurr;
    if (atMs === undefined || !before || before.at.value === after.at.value)
      return { x: after.point.x, y: after.point.y, angle: after.angle };
    const sampled = samplePosition(before, after, { unit: "simulation ms", value: atMs });
    const fraction = (sampled.at.value - before.at.value) / (after.at.value - before.at.value);
    const turn = Math.atan2(Math.sin(after.angle - before.angle), Math.cos(after.angle - before.angle));
    return { x: sampled.point.x, y: sampled.point.y, angle: before.angle + fraction * turn };
  }

  function buildCamera(camera: CameraName, atMs?: number): PictureCamera {
    if (camera === "overview") {
      return { eye: [0, 0.02, 0], viewport: cameras.overview.viewport };
    }
    // Detail camera tracks the selected (or first waiting) carrier closely.
    const target =
      (selectedRouteId ? carriers.get(selectedRouteId) : undefined) ??
      carrierOrder.find((c) => c.status === "waiting") ??
      carrierOrder[0];
    const pose = target ? carrierPose(target, atMs) : undefined;
    return {
      eye: [pose ? pose.x : 0, pose ? pose.y : HANG_Y, 0.9],
      viewport: cameras.detail.viewport,
    };
  }

  function buildLayers(camera: CameraName, atMs?: number): readonly PictureLayer<symbol, typeof worldScope>[] {
    const frame = unwrap(world.read(rigidState));
    const layers: PictureLayer<symbol, typeof worldScope>[] = [];
    for (const c of carrierOrder) {
      const bodyId = frame.member(c.bodyKey);
      if (!bodyId) continue;
      const pose = frame.get(bodyId);
      if (!pose) continue;
      const position = atMs === undefined ? pose : carrierPose(c, atMs);
      // Warm retained cache per visible carrier.
      const revKey = `${c.layoutRevision}/${c.status}/${c.available}/${stripeOriginX}`;
      let created = false;
      inkCache.get(c.source, revKey, () => {
        created = true;
        cacheBuilds++;
        return { bytes: (c.layout?.clusters.length ?? 4) * 32, label: c.spec.label };
      });
      if (!created) cacheReuses++;

      const displayed =
        c.status === "waiting"
          ? displayAction(world, c.argRef, {
              routeId: c.spec.id,
              bay: c.spec.bay,
              markX: pickedMark?.routeId === c.spec.id ? pickedMark.localX : 0,
              markY: pickedMark?.routeId === c.spec.id ? pickedMark.localY : 0,
            })
          : undefined;
      layers.push({
        face: c.face,
        plane: bodyPlane(cardFrame, position.x, position.y, position.angle, CARD_Z),
        region: cardRegion,
        rule: { kind: "surface", action: displayed },
      });
    }
    // Perforated backing blocks hits outside its central hole and lets hits through the hole reach the rear bay!
    layers.push({
      face: backingFace,
      plane: {
        frame: backingFrame,
        origin: [0, BOARD_GEOMETRY.backingOriginY, BACKING_Z],
        u: [1, 0, 0],
        v: [0, 1, 0],
      },
      region: backingRegion,
      rule: { kind: "block" },
    });
    const rearDisplayed = displayAction(world, rearBayActionRef, "rear-bay");
    layers.push({
      face: rearBayFace,
      plane: {
        frame: rearBayFrame,
        origin: [
          0,
          BOARD_GEOMETRY.backingOriginY + BOARD_GEOMETRY.apertureOffsetY,
          REAR_BAY_Z,
        ],
        u: [1, 0, 0],
        v: [0, 1, 0],
      },
      region: rearBayRegion,
      rule: { kind: "surface", action: rearDisplayed },
    });
    void camera;
    return layers;
  }

  function capturePicture(camera: CameraName, atMs?: number) {
    return cameras[camera].capture(buildCamera(camera, atMs), buildLayers(camera, atMs));
  }

  /** Submit and optionally complete a fresh picture for one camera. */
  function submitPicture(camera: CameraName, autoComplete = true): symbol {
    return cameras[camera].submit(capturePicture(camera), autoComplete);
  }

  function completePicture(camera: CameraName, ticket: symbol): boolean {
    return cameras[camera].complete(ticket);
  }

  function invalidatePicture(camera: CameraName): void {
    cameras[camera].invalidate();
  }

  function read(atMs?: number): FoundryScene {
    const frame = unwrap(world.read(rigidState));
    const ledger = unwrap(world.read(ledgerState));
    const matStripe = materialStripe();
    const worldStripe = stripePhase(
      { frame: "world", x: stripeOriginX, y: 0 },
      { unit: "m", value: 0.5 },
    );
    const placementBySource = new Map(
      currentFit.placements.map((p) => [p.source, p.identity]),
    );
    const focusedRef = carrierOrder.find(
      (c) => host.presentation(c.actionRef)?.focused,
    );
    const heldEntry = [...activePointers.values()][0];

    const snapshots: CarrierSnapshot[] = carrierOrder.map((c) => {
      const id = frame.member(c.bodyKey)!;
      const pose = frame.get(id)!;
      const position = atMs === undefined ? pose : carrierPose(c, atMs);
      const pres = host.presentation(c.actionRef);
      const focused = pres?.focused ?? false;
      const selected = selectedRouteId === c.spec.id;
      const heat = selected ? 1 : c.status === "dispatched" ? 0.25 : 0.65;
      const baseLinear = statusRamp(heat);
      // Composite carrier accent tint over board linear ground using V04 compositeInk.
      const composited = compositeInk(
        premultipliedInk(baseLinear, 1),
        [
          {
            ink: straightInk(c.spec.hue, c.status === "dispatched" ? 0.45 : 0.85),
            coverage: 1,
            inside: true,
          },
        ],
      );
      const srgb = srgbEncode.convert(composited.colour);
      return Object.freeze({
        routeId: c.spec.id,
        key: c.spec.key,
        badge: c.spec.badge,
        label: c.spec.label,
        destination: c.spec.destination,
        bay: c.spec.bay,
        emblem: c.spec.emblem,
        status: c.status,
        available: pres?.available ?? false,
        focused,
        selected,
        hovered: hoveredRouteId === c.spec.id,
        bodyLife: String(c.bodyKey.description ?? c.spec.id),
        placementIdentity: placementBySource.get(c.source) ?? c.source,
        slotIndex: c.slotIndex,
        anchorX: position.x - Math.sin(position.angle) * SUSPENSION,
        x: position.x,
        y: position.y,
        angle: position.angle,
        vx: pose.vx,
        vy: pose.vy,
        spin: pose.spin,
        sleeping: pose.sleeping,
        stripeMaterial: matStripe({ frame: cardFrame, x: 0.1, y: 0 }),
        stripeWorld: worldStripe({ frame: "world", x: position.x, y: position.y }),
        colourLinear: composited.colour,
        colourSrgb: Object.freeze({ r: srgb.r, g: srgb.g, b: srgb.b }),
        layout: c.layout,
        emblemRegion: c.emblemRegion,
      });
    });

    const inspected = world.inspect();
    const firstWake = inspected.accepted ? inspected.result.scheduled[0] : undefined;
    return Object.freeze({
      variant,
      tick: world.time.tick.value,
      revision: world.revision,
      backlog: world.time.backlog,
      remainderMs: world.time.remainder.decimal,
      rate: world.time.rate,
      nativeSteps,
      reducedMotion,
      selectedRouteId,
      focusedRouteId: focusedRef?.spec.id,
      heldRouteId: heldEntry?.routeId,
      pickedMark,
      carriers: Object.freeze(snapshots),
      ledger: ledger.dispatched,
      trayCount: ledger.dispatched.length,
      waitingCount: snapshots.filter((c) => c.status === "waiting").length,
      wakeTick: world.time.wake?.tick.value,
      wakeCause: firstWake?.cause,
      lastEffectCount: effects.length,
      lastActivation,
      stripeOriginX,
    });
  }

  // Record initial scene & submit initial completed pictures for both cameras.
  submitPicture("overview", true);
  submitPicture("detail", true);

  function afterAdvance(outcome: ReturnType<typeof world.time.elapse>): FoundryOperation {
    if (outcome.completed > 0) {
      recordCommittedPositions();
      syncDispatchedStatus();
      if (options.recordReceipts) {
        receipts.push({
          tick: world.time.tick.value,
          revision: world.revision,
          sources: outcome.transfers.map((t) => String(t.source)),
        });
      }
    }
    return {
      accepted: outcome.accepted,
      cause: outcome.accepted ? undefined : outcome.cause,
      completed: outcome.completed,
      tick: outcome.tick.value,
      target: outcome.accepted ? undefined : outcome.target,
    };
  }

  function pointerKey(camera: CameraName, pointerId: number) {
    return `${camera}:${pointerId}`;
  }

  function faceToCarrier(faceId: symbol): CarrierRuntime<WorldScope> | undefined {
    return carrierOrder.find((c) => c.face.id === faceId);
  }

  return {
    world,
    rigidState,
    rigidActuation,
    ledgerState,
    font,
    host,
    variant,
    commandProvider,
    read,
    receipts: () => receipts as readonly IntervalReceipt[],
    effects: () => effects as readonly { readonly name: string; readonly routeId: string }[],
    departed: () => departedPlacements,
    fit: () => currentFit,
    cacheStats: () => ({
      builds: cacheBuilds,
      reuses: cacheReuses,
      releases: cacheReleases,
    }),
    get wake() {
      return world.time.wake;
    },
    get rate() {
      return world.time.rate;
    },
    cameraFor: buildCamera,
    capturePicture,
    submitCapturedPicture(camera: CameraName, pic: ReturnType<typeof capturePicture>) {
      return cameras[camera].submit(pic, false);
    },
    replaceOutput(camera: CameraName) { return cameras[camera].output(); },
    pictureOf(camera: CameraName) {
      return cameras[camera].read();
    },
    submitPicture,
    completePicture,
    discardPicture(camera: CameraName, ticket: symbol) {
      return cameras[camera].discard(ticket);
    },
    invalidatePicture,

    resize(
      camera: CameraName,
      viewport: Viewport,
      mapping: DesktopMapping = { x: 0, y: 0, scale: 1 },
      nextColumns?: number,
      publish = true,
    ) {
      cameras[camera].setConfig(viewport, mapping);
      if (nextColumns !== undefined && nextColumns !== columns) {
        columns = nextColumns;
        for (const c of carrierOrder) {
          c.layout = fitCarrierInk(c);
          c.layoutRevision++;
        }
        publishQueueFit();
      }
      if (publish) submitPicture(camera, true);
    },

    setStripeOrigin(x: number) {
      stripeOriginX = x;
    },

    setReducedMotion(next: boolean) {
      reducedMotion = next;
    },

    elapse(time: Elapsed, limit?: number): FoundryOperation {
      const outcome = world.time.elapse(time, limit);
      return afterAdvance(outcome);
    },

    advance(ticks: number): FoundryOperation {
      const outcome = world.time.advance(ticks);
      return afterAdvance(outcome);
    },

    setRate(rate: number, elapsed?: Elapsed): FoundryOperation {
      const outcome = world.time.setRate(rate, elapsed);
      return afterAdvance(outcome);
    },

    /** Pick through the completed surface picture only (zero app-local hit lookup). */
    pick(camera: CameraName, desktop: { readonly x: number; readonly y: number }) {
      return cameras[camera].pick(desktop);
    },

    hover(camera: CameraName, desktop: { readonly x: number; readonly y: number }) {
      const hit = cameras[camera].pick(desktop);
      const route = hit.kind === "surface" ? faceToCarrier(hit.hit.face.id)?.spec.id : undefined;
      if (route === hoveredRouteId) return undefined;
      hoveredRouteId = route;
      return route;
    },

    pointerDown(
      camera: CameraName,
      pointerId: number,
      desktop: { readonly x: number; readonly y: number },
    ) {
      const rig = cameras[camera];
      const hit = rig.pick(desktop);
      if (hit.kind !== "surface") {
        return { kind: hit.kind as "miss" | "blocked" | "tie", routeId: undefined };
      }
      const carrier = faceToCarrier(hit.hit.face.id);
      if (!carrier) {
        // Rear bay hit through perforated backing aperture!
        const res = hit.action ? host.pointer(hit.action) : undefined;
        lastActivation = res?.kind;
        return { kind: "rear-bay" as const, routeId: undefined, activation: res };
      }
      // [LAW:single-enforcer] The displayed face can outlive its live action.
      // A retired tag cannot take selection while keyboard focus stays elsewhere.
      if (carrier.status !== "waiting" || !host.focus(carrier.actionRef))
        return { kind: "blocked" as const, routeId: undefined };
      selectedRouteId = carrier.spec.id;
      const matStripe = materialStripe();
      pickedMark = Object.freeze({
        routeId: carrier.spec.id,
        camera,
        localX: hit.hit.local.x,
        localY: hit.hit.local.y,
        depthM: hit.hit.depth.value,
        stripePhase: matStripe(hit.hit.local),
      });
      const gestureId = pointerGestures.begin(
        rig.view,
        pointerId,
        { face: hit.hit.face, local: hit.hit.local },
        { routeId: carrier.spec.id, action: hit.action },
      );
      if (gestureId) {
        activePointers.set(pointerKey(camera, pointerId), {
          gestureId,
          routeId: carrier.spec.id,
          camera,
        });
      }
      // Subtle mechanical catch impulse when catching a swinging tag.
      const frame = unwrap(world.read(rigidState));
      const bodyId = frame.member(carrier.bodyKey);
      if (bodyId && carrier.status === "waiting") {
        const pose = frame.get(bodyId)!;
        const catchLoad: BodyImpulse = {
          target: { id: bodyId, accepts: "N s" },
          at: { frame: "world", x: pose.x, y: pose.y },
          x: { unit: "N s", value: -pose.vx * 0.15 },
          y: { unit: "N s", value: 0 },
        };
        world.edit((d) =>
          d.submit(rigidActuation, `catch:${carrier.spec.id}`, catchLoad, captureLoad),
        );
      }
      return {
        kind: "surface" as const,
        routeId: carrier.spec.id,
        gestureId,
        anchor: hit.hit,
        action: hit.action,
      };
    },

    pointerUp(
      camera: CameraName,
      pointerId: number,
      activateOnRelease = true,
    ) {
      const key = pointerKey(camera, pointerId);
      const entry = activePointers.get(key);
      if (!entry) return undefined;
      activePointers.delete(key);
      const ended = pointerGestures.end(entry.gestureId, "up");
      if (!ended) return undefined;
      let activation;
      if (activateOnRelease && ended.grip?.action) {
        activation = host.pointer(ended.grip.action);
        lastActivation = activation.kind;
        syncDispatchedStatus();
      }
      return { ended, activation };
    },

    pointerCancel(camera: CameraName, pointerId: number) {
      const key = pointerKey(camera, pointerId);
      const entry = activePointers.get(key);
      if (!entry) return undefined;
      activePointers.delete(key);
      return pointerGestures.end(entry.gestureId, "capture lost");
    },

    selectRoute(routeId: string): boolean {
      const c = carriers.get(routeId);
      if (!c) return false;
      selectedRouteId = c.spec.id;
      host.focus(c.actionRef);
      return true;
    },

    focusOrder(): readonly ActionRef<typeof worldScope>[] {
      return carrierOrder.map((c) => c.actionRef);
    },

    pressKey(key: string) {
      const activation = host.key(key, carrierOrder.map((c) => c.actionRef));
      const focused = carrierOrder.find(
        (c) => host.presentation(c.actionRef)?.focused,
      );
      if (focused) selectedRouteId = focused.spec.id;
      if (activation) {
        lastActivation = activation.kind;
        syncDispatchedStatus();
      }
      return activation;
    },

    dispatchSelected() {
      const target =
        (selectedRouteId ? carriers.get(selectedRouteId) : undefined) ??
        carrierOrder.find((c) => c.status === "waiting");
      if (!target) return undefined;
      const activation = host.command(target.actionRef);
      lastActivation = activation.kind;
      syncDispatchedStatus();
      return activation;
    },

    dispatchAccessible(routeId: string) {
      const target = carriers.get(routeId);
      if (!target) return undefined;
      const activation = host.accessibility(target.actionRef);
      lastActivation = activation.kind;
      syncDispatchedStatus();
      return activation;
    },

    /** Replace the surviving command handler on a live admission (keeps identity!). */
    replaceCommandHandler(routeId: string, nextHandlerTag: string) {
      const c = carriers.get(routeId);
      if (!c) throw Error(`unknown route ${routeId}`);
      c.handlerTag = nextHandlerTag;
      syncCarrierActions(c, nextHandlerTag);
    },

    /** Toggle command availability on a live admission. */
    setAvailability(routeId: string, available: boolean) {
      const c = carriers.get(routeId);
      if (!c) throw Error(`unknown route ${routeId}`);
      c.available = available;
      syncCarrierActions(c);
    },

    /** Retire a route's original admissions and install fresh admissions with the SAME key & wording. */
    recycleAdmission(routeId: string, nextHandlerTag = "recycled-v2") {
      const c = carriers.get(routeId);
      if (!c) throw Error(`unknown route ${routeId}`);
      const oldAction = c.actionRef;
      const oldArg = c.argRef;
      c.handlerTag = nextHandlerTag;
      unwrap(world.withdraw(oldAction));
      unwrap(world.withdraw(oldArg));
      const [newAct, newArg] = unwrap(
        world.edit((d) => [
          installAction(d, makeLiveCommand(c, nextHandlerTag)),
          installArgumentAction(d, makeArgumentCommand(c, nextHandlerTag)),
        ] as const),
      );
      c.actionRef = newAct;
      c.argRef = newArg;
    },

    /** Refit one other row's text without replacing the held carrier's identity. */
    refitRowLabel(routeId: string, newLabel: string) {
      const c = carriers.get(routeId);
      if (!c) throw Error(`unknown route ${routeId}`);
      const prior = currentFit.placements.find((p) => p.source === c.source);
      c.spec = Object.freeze({ ...c.spec, label: newLabel });
      c.layout = fitCarrierInk(c);
      c.layoutRevision++;
      publishQueueFit();
      const identity =
        prior?.identity ??
        currentFit.placements.find((p) => p.source === c.source)?.identity;
      return identity ? livePlacement(currentFit, identity) : undefined;
    },

    /** Admitted physical impulse on a carrier (used for zero-time retry comparison & quiet wake strike). */
    strikeCarrier(routeId: string, impulseX: number, impulseY = 0) {
      const c = carriers.get(routeId);
      if (!c) throw Error(`unknown route ${routeId}`);
      const frame = unwrap(world.read(rigidState));
      const id = frame.member(c.bodyKey);
      if (!id) throw Error(`missing body for ${routeId}`);
      const pose = frame.get(id)!;
      const load: BodyImpulse = {
        target: { id, accepts: "N s" },
        at: { frame: "world", x: pose.x, y: pose.y },
        x: { unit: "N s", value: impulseX },
        y: { unit: "N s", value: impulseY },
      };
      return world.edit((d) =>
        d.submit(rigidActuation, `strike:${routeId}`, load, captureLoad),
      );
    },

    /** Sample committed interpolation for a carrier between its last two accepted poses. */
    sampleCarrierPosition(routeId: string, atMs: number) {
      const c = carriers.get(routeId);
      if (!c) return undefined;
      return samplePosition(c.committedPrev, c.committedCurr, {
        unit: "simulation ms",
        value: atMs,
      });
    },

    /** Compute world velocity of a material point on a carrier at current accepted pose. */
    carrierPointVelocity(routeId: string, offsetX: number, offsetY: number) {
      const c = carriers.get(routeId);
      if (!c) return undefined;
      const frame = unwrap(world.read(rigidState));
      const id = frame.member(c.bodyKey);
      if (!id) return undefined;
      const pose = frame.get(id)!;
      return pointVelocity(pose, {
        frame: "world",
        x: pose.x + offsetX,
        y: pose.y + offsetY,
      });
    },

    /** Compute presentation-only highlight opacity at host age (ms). */
    highlightOpacity(ageMs: number, durationMs = 200) {
      if (reducedMotion) return Object.freeze({ opacity: 0, active: false });
      return fadeAt(
        { unit: "host ms", value: ageMs },
        { unit: "host ms", value: durationMs },
      );
    },

    /** Project a world coordinate through one of the completed camera surfaces. */
    projectWorld(camera: CameraName, worldXYZ: readonly [number, number, number]) {
      const shown = cameras[camera].read();
      const point = shown?.projection.project(worldXYZ);
      if (!shown || !point) return undefined;
      // [LAW:one-source-of-truth] Picking consumes desktop coordinates using the displayed mapping.
      const { x, y, scale } = shown.mapping;
      return { x: x + point.x / scale, y: y + point.y / scale };
    },

    dispose(reverse = false) {
      const steps = [
        () => {
          pointerGestures.removeView(cameras.overview.view);
          pointerGestures.removeView(cameras.detail.view);
          activePointers.clear();
        },
        () => cameras.overview.dispose(),
        () => cameras.detail.dispose(),
        () => inkCache.dispose(),
        () => {
          world.dispose();
        },
      ];
      if (reverse) steps.reverse();
      for (const step of steps) step();
    },
  };
}

export type FoundryBoard = ReturnType<typeof createFoundryBoard>;
