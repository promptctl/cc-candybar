import {
  RasterUpload,
  Region,
  argumentContract,
  createWorld,
  displayAction,
  displayDevice,
  installArgumentAction,
  picture,
  pictureSurface,
  rasterPicture,
  rasterSurface,
  type DisplayReport,
  type Quantity,
} from "@promptctl/candymotion";
import { result } from "./result.js";

function check(value: unknown, description: string): asserts value {
  if (!value) throw Error(description);
}
function gate() {
  let finish!: () => void;
  const until = new Promise<void>((resolve) => {
    finish = resolve;
  });
  return { until, finish };
}
const worldId = Symbol("retained board");
const view = Symbol("raster display"),
  cameraView = Symbol("peer projection");
const inkFrame: symbol = Symbol("ink coordinates");
const bounds = <F extends symbol>(frame: F) =>
  new Region(frame, [
    [
      { frame, x: 0, y: 0 },
      { frame, x: 1, y: 0 },
      { frame, x: 1, y: 1 },
      { frame, x: 0, y: 1 },
    ],
  ]);
const world = createWorld(worldId);
const offset = result(world.install({ id: Symbol("mapping"), initial: 0 }));
const selected = result(
  world.install({ id: Symbol("last command"), initial: -1 }),
);
const [send] = result(
  world.edit(
    (d) =>
      [
        installArgumentAction(d, {
          contract: argumentContract((x: number) => x),
          name: "Select board mark",
          available: true,
          effect: "selection",
          edit(draft, x) {
            draft.set(selected, x);
          },
        }),
      ] as const,
  ),
);
let effects = 0;
const effect = (): undefined => {
  effects++;
};
const id = Symbol("retained layer");
const releases: string[] = [];
let opens = 0;
const cleanupFailures: unknown[] = [];
const shared = displayDevice(
  ({ defer, lose }) => {
    const generation = ++opens;
    const upload = new RasterUpload({
      x: 0,
      y: 0,
      width: 1,
      height: 1,
      pixels: new Uint8Array([181]),
    });
    defer(() => {
      upload.dispose();
      releases.push("device " + generation);
    });
    return { generation, upload, lose };
  },
  (error) => {
    cleanupFailures.push(error);
  },
);

type Native = {
  generation: number;
  upload: RasterUpload;
  lose: (cause: unknown) => void;
};
const openRaster = () =>
  shared.open(
    () => rasterSurface<typeof view, typeof worldId>(view),
    (device, { defer }) => {
      defer(() => {
        releases.push("raster " + device.generation);
      });
      return device;
    },
  );
let onProjectedDisposal = () => {};
const openProjected = () =>
  shared.open(
    () => {
      const tracker = pictureSurface<typeof cameraView, symbol, typeof worldId>(
        cameraView,
      );
      return {
        ...tracker,
        dispose() {
          tracker.dispose();
          onProjectedDisposal();
        },
      };
    },
    (device, { defer }) => {
      defer(() => {
        releases.push("projection " + device.generation);
      });
      return device;
    },
  );
const [b, a] = await Promise.all([openProjected(), openRaster()]);
const frame = (device: Native, x: number, basis?: ReturnType<typeof a.read>) =>
  rasterPicture(
    view,
    { x, y: 0, scale: 1 },
    { width: 1, height: 1 },
    [
      {
        ink: device.upload,
        destination: { x: 0, y: 0 },
        targets: [
          {
            id,
            region: bounds(inkFrame),
            rule: { kind: "surface", action: displayAction(world, send, x) },
          },
        ],
        blend: "over",
      },
    ],
    basis,
  );
const px = (value: number): Quantity<"px"> => ({ unit: "px", value });
const peerPicture = () =>
  picture<typeof cameraView, symbol, typeof worldId>(
    cameraView,
    { x: 0, y: 0, scale: 1 },
    bounds(cameraView),
    {
      eye: [0, 0, 0],
      viewport: { width: px(1), height: px(1), focalLength: px(1) },
    },
    [],
  );
const submitted = <P>(picture: P) => ({
  picture,
  submit(report: DisplayReport) {
    check(report.displayed(), "actual backend display report refused");
    return { lastUse: undefined };
  },
});
check(
  await a.present((device) =>
    submitted(frame(device, result(world.read(offset)))),
  ),
  "first raster presentation",
);
check(await b.present(() => submitted(peerPicture())), "projected peer");
check(
  opens === 1 && a.read()?.pixels()[0] === 181,
  "real raster did not share the device",
);
const oldHit = a.pick({ x: 0.5, y: 0.5 });
check(oldHit.kind === "surface" && oldHit.action, "initial raster hit");
const heldRasterAction = oldHit.action;
let during: ReturnType<typeof heldRasterAction.activate> | undefined;
let pickedDuring: ReturnType<typeof a.pick> | undefined;
onProjectedDisposal = () => {
  during = heldRasterAction.activate(world, effect);
  pickedDuring = a.pick({ x: 0.5, y: 0.5 });
};

const entered = gate(),
  lastUse = gate();
let oldReport!: DisplayReport;
let oldNative!: Native;
const pending = a.present((device) => {
  oldNative = device;
  const raster = frame(device, 60, a.read());
  check(
    raster.batches === 0 && raster.pixels()[0] === 181,
    "retained upload did new backing paint",
  );
  return {
    picture: raster,
    submit(report) {
      oldReport = report;
      entered.finish();
      return { lastUse: lastUse.until };
    },
  };
});
await entered.until;
const failure = Error("device lost");
oldNative.lose(failure);
const loss = await b.ended;
check(
  loss.kind === "device" && loss.cause === failure && b.read() === undefined,
  "peer did not observe device loss",
);
check(
  during?.kind === "invalidated" && pickedDuring?.kind === "miss",
  "a projected tracker's cleanup delivered a raster press after shared loss",
);
check(
  oldHit.action.activate(world, effect).kind === "invalidated" && effects === 0,
  "old raster press revived",
);
check(
  oldNative.upload.live && !releases.includes("device 1"),
  "pending raster use released early",
);

result(world.set(offset, 12));
const recovered = await openRaster();
check(
  await recovered.present((device) =>
    submitted(frame(device, result(world.read(offset)))),
  ),
  "latest raster never displayed",
);
check(
  recovered.read()?.mapping.x === 12 && recovered.read()?.pixels()[0] === 181,
  "latest accepted raster mismatch",
);
check(
  !oldReport.displayed(),
  "stale display report overwrote recovered mapping",
);
lastUse.finish();
check(
  (await pending) === false && !oldNative.upload.live,
  "old upload survived its final use",
);
check(
  recovered.pick({ x: 0.5, y: 0.5 }).kind === "miss" &&
    recovered.pick({ x: 60.5, y: 0.5 }).kind === "miss",
  "old or pending mark was restored",
);
const newHit = recovered.pick({ x: 12.5, y: 0.5 });
check(
  newHit.kind === "surface" &&
    newHit.action?.activate(world, effect).kind === "completed",
  "latest raster hit refused",
);
check(
  result(world.read(selected)) === 12 && Number(effects) === 1,
  "replacement hit was not delivered once",
);
recovered.dispose();
check(
  releases.join() === "projection 1,raster 1,device 1,raster 2,device 2",
  "release count or last-use order",
);
check(cleanupFailures.length === 0, "unexpected cleanup failure");
result(world.dispose());
