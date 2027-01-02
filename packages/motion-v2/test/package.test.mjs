import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import test from "node:test";
import { verifyBrowserExamples } from "./browser-probes.mjs";

// [LAW:behavior-not-structure] Only the archive travels to the consumer.
function install(cwd, packageDir) {
  const archive = execFileSync(
    "npm",
    ["pack", "--silent", "--pack-destination", cwd, packageDir],
    {
      encoding: "utf8",
    },
  )
    .trim()
    .split("\n")
    .at(-1);
  assert.ok(archive);
  execFileSync(
    "npm",
    [
      "install",
      "--offline",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "./" + archive,
    ],
    { cwd },
  );
  const tree = JSON.parse(
    execFileSync("npm", ["query", "*", "--offline"], { cwd, encoding: "utf8" }),
  );
  assert.ok(!tree.some(({ name }) => name === "@promptctl/motion"));
  return tree;
}

function examplesFrom(pkg, cwd) {
  const directory = join(cwd, "example");
  cpSync(join(pkg, "example"), directory, { recursive: true });
  const files = readdirSync(directory)
    .filter((file) => file.endsWith(".ts"))
    .map((file) => `example/${file}`);
  const readme = readFileSync(join(pkg, "README.md"), "utf8");
  for (const [path] of readme.matchAll(/\bexample\/[\w.-]+\.ts\b/g))
    assert.ok(files.includes(path), `Missing documented example ${path}`);

  // Keep the README snippets outside the directory containing shipped sources.
  const examples = [...readme.matchAll(/```ts\n([\s\S]+?)\n```/g)];
  assert.ok(examples.length);
  examples.forEach(([, code], index) => {
    const file = `example-${index}.ts`;
    writeFileSync(join(cwd, file), code + "\n");
    files.push(file);
  });
  return files;
}

test("a clean consumer can load the package and use its public types", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "candymotion-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, "package.json"), '{"type":"module"}');
  const core = install(cwd, ".");
  assert.ok(!core.some(({ name }) => name === "@promptctl/rapier2d-compat"));
  // [LAW:one-way-deps] Only the independent application selects a solver.
  const fork = new URL(
    "../",
    import.meta.resolve("@promptctl/rapier2d-compat"),
  );
  const tree = install(cwd, fileURLToPath(fork));
  const release = tree.find(
    ({ name }) => name === "@promptctl/rapier2d-compat",
  );
  assert.equal(
    release?.version,
    JSON.parse(readFileSync("package.json", "utf8")).devDependencies[
      "@promptctl/rapier2d-compat"
    ],
  );
  const pkg = join(cwd, "node_modules/@promptctl/candymotion");
  const files = examplesFrom(pkg, cwd);
  // An extension may resolve its own copy while sharing the host's live references.
  const extension = join(cwd, "extension");
  cpSync(pkg, join(extension, "node_modules/@promptctl/candymotion"), {
    recursive: true,
  });
  writeFileSync(
    join(extension, "api.ts"),
    `export {
  whole, portion, accepted, acceleratedFlight, ballistic, flight, emitter,
  interactingFlight, interact, separation, cohesion, discFlights, discs, setDiscContact,
  wind, velocityField, linearDrag, captureGrainAcceleration,
  createWorld, createTimedWorld, actionHost, installAction,
  displayCommand, picture, pictureSurface, Region,
} from "@promptctl/candymotion";`,
  );
  // A downstream library must be able to publish its world’s inferred type.
  writeFileSync(
    join(cwd, "consumer.ts"),
    `import { createWorld, createTimedWorld } from "@promptctl/candymotion";
export const world = createWorld(Symbol("stage"));
export const timed = createTimedWorld(Symbol("timed"), {unit:"simulation ms",value:10});
import {whole,portion,accepted,acceleratedFlight,ballistic} from "./extension/api.js";
import {result} from "./example/result.js";
const x=result(world.install({id:Symbol(),initial:3}));
const box=()=>result(world.install({id:Symbol(),initial:{n:0}}, v=>({...v})));
const a=box(), b=box();
result(world.edit(d=>{
  d.derive(whole(a,(left,right)=>left.n===right.n),(n:number)=>({n:n*2}),[0],[accepted(x)],v=>v);
  d.derive(portion(b,{start:0,end:1,read:(v:{n:number})=>v.n,replace:(_,n:number)=>({n})}),(n:number)=>n+1,[0],[accepted(x)],v=>v);
}));
result(world.calculate());
if(result(world.read(a)).n!==6 || result(world.read(b)).n!==4) throw Error("cross-package output");
import {captureGrainAcceleration} from "@promptctl/candymotion";
const zero={unit:"m/s²",value:0} as const;
const gravity=ballistic({frame:"world",x:zero,y:zero});
const grains=createTimedWorld(Symbol("grain trial"),{unit:"simulation ms",value:10});
const [flight,,drive]=result(grains.edit(d=>acceleratedFlight(d,Symbol(),gravity)));
result(grains.set(flight,{kind:"emit",grains:[{
  number:1,at:{frame:"world",x:0,y:0},velocity:{frame:"world",xPerSecond:0,yPerSecond:0}
}]}));
const grain=result(grains.read(flight)).member(1)!;
result(grains.edit(d=>d.submit(drive,"remote field",{
  id:grain,value:{frame:"world",x:{...zero,value:1},y:zero}
},captureGrainAcceleration)));
result(grains.time.advance(1));
if(result(grains.read(flight)).velocity(grain)?.xPerSecond!==.01)
  throw Error("cross-package receiving view");
result(grains.dispose());
import {emitter as homeEmitter,flight as homeFlight} from "@promptctl/candymotion";
import {emitter as remoteEmitter,flight as remoteFlight} from "./extension/api.js";
function controlledCopy(make:typeof homeFlight, bind:typeof homeEmitter) {
  const w=createTimedWorld(Symbol(),{unit:"simulation ms",value:10});
  const pair=result(w.edit(d=>make(d,Symbol(),gravity)));
  const producer=result(bind(w,pair,{lifetime:"manual",limit:1}));
  const at={frame:"world",x:0,y:0} as const;
  const still={frame:"world",xPerSecond:0,yPerSecond:0} as const;
  result(producer.emit(at,2,still));
  result(producer.setLimit(2));
  result(w.time.advance(1));
  const receipt=result(producer.read());
  if(receipt.live!==2 || receipt.served!==2n || receipt.unserved!==0n)
    throw Error("cross-package producer limit");
  result(w.set(pair[0],{kind:"retire",id:result(w.read(pair[0])).member(0)!}));
  if(result(producer.read()).live!==1) throw Error("cross-package producer retirement");
  result(w.dispose());
}
controlledCopy(homeFlight,remoteEmitter);
controlledCopy(remoteFlight,homeEmitter);
import {interactingFlight as homeInteraction,interact as homeLink,separation} from "@promptctl/candymotion";
import {interactingFlight as remoteInteraction,interact as remoteLink} from "./extension/api.js";
function jointCopy(make:typeof homeInteraction, link:typeof homeLink) {
  const w=createTimedWorld(Symbol(),{unit:"simulation ms",value:100});
  const mass={unit:"kg",value:1} as const;
  const a=result(w.edit(d=>make(d,Symbol(),gravity,{mass})));
  const b=result(w.edit(d=>make(d,Symbol(),gravity,{mass})));
  const rule=separation({unit:"m",value:.75},{unit:"N s",value:.6});
  result(w.edit(d=>{link(d,a,b,rule)}));
  for (const [f,n,x] of [[a,0,0],[b,1,.5]] as const)
    result(w.set(f[0],{kind:"emit",grains:[{number:n,at:{frame:"world",x,y:0},velocity:{frame:"world",xPerSecond:0,yPerSecond:0}}]}));
  const step=w.time.advance(1);result(step);
  if(step.transfers.length!==1 || result(w.read(a[0])).velocity(result(w.read(a[0])).member(0)!)?.xPerSecond!==-.6)
    throw Error("cross-package joint interaction");
  result(w.dispose());
}
jointCopy(homeInteraction,remoteLink);
jointCopy(remoteInteraction,homeLink);
import {cohesion as homeCohesion} from "@promptctl/candymotion";
import {cohesion as remoteCohesion} from "./extension/api.js";
function springCopy(make:typeof homeInteraction, link:typeof homeLink,
  spring:typeof homeCohesion, install:typeof homeCohesion) {
  const w=createTimedWorld(Symbol(),{unit:"simulation ms",value:125});
  const mass={unit:"kg",value:1} as const;
  const a=result(w.edit(d=>make(d,Symbol(),gravity,{mass})));
  const b=result(w.edit(d=>make(d,Symbol(),gravity,{mass})));
  const launch=(number:number,x:number)=>({number,at:{frame:"world",x,y:0},
    velocity:{frame:"world",xPerSecond:0,yPerSecond:0}} as const);
  result(w.set(a[0],{kind:"emit",grains:[launch(0,0)]}));
  result(w.set(b[0],{kind:"emit",grains:[launch(1,1.5)]}));
  const [connection]=result(w.edit(d=>[link(d,a,b,spring())] as const));
  const step=w.time.advance(1);result(step);
  const frameA=result(w.read(a[0]));
  if(step.transfers.length!==1 || frameA.velocity(frameA.member(0)!)?.xPerSecond!==.25)
    throw Error("cross-package spring link");
  result(w.withdraw(connection));
  const local=result(w.edit(d=>make(d,Symbol(),gravity,{mass})));
  const installed=result(install(w,local));
  result(w.set(local[0],{kind:"emit",grains:[launch(0,0),launch(1,1.5)]}));
  result(w.time.advance(1));
  const frame=result(w.read(local[0]));
  if(frame.velocity(frame.member(0)!)?.xPerSecond!==.25) throw Error("cross-package local spring");
  result(installed.stop());result(w.dispose());
}
springCopy(homeInteraction,remoteLink,homeCohesion,remoteCohesion);
springCopy(remoteInteraction,homeLink,remoteCohesion,homeCohesion);
`,
  );
  writeFileSync(
    join(cwd, "action-copies.ts"),
    `import type { Edit, LiveAction } from "@promptctl/candymotion";
import * as home from "@promptctl/candymotion";
import * as extension from "./extension/api.js";
import { result } from "./example/result.js";
if (home.createWorld === extension.createWorld) throw Error("expected independent packages");
for (const [hostAPI, author] of [[home, extension], [extension, home]] as const) {
  const scope = Symbol("remote command");
  const world = hostAPI.createWorld(scope);
  const { installAction: install, actionHost: makeHost } = author;
  const stock = result(world.install({ id: Symbol(), initial: 7 }));
  // A spread does not issue a reference, even when it copies a live one.
  const copied = { ...stock } as never;
  const revisionBeforeCopy = world.revision;
  for (const invalid of [copied, null as never, undefined as never]) {
    for (const attempt of [
      world.read(invalid),
      world.replace(invalid, { id: Symbol(), initial: 8 }),
      world.withdraw(invalid),
    ]) {
      if (attempt.accepted || attempt.cause !== "inactive reference" || attempt.target !== invalid)
        throw Error("an unissued reference must remain inactive");
    }
  }
  if (world.revision !== revisionBeforeCopy || result(world.read(stock)) !== 7)
    throw Error("a copied reference changed the world");
  const reason = Error("out of stock");
  class Deliver {
    readonly key = "parcel";
    readonly name = "Send parcel";
    readonly available = true;
    readonly effect = "notify";
    readonly #remaining = 6;
    edit(d: Edit<typeof scope>): undefined {
      d.set(stock, this.#remaining);
      throw reason;
    }
  }
  const [ref] = result(world.edit(d => [install(d, new Deliver())] as const));
  const host = makeHost(world, () => { throw Error("unexpected effect"); });
  const revision = world.revision;
  host.key("Tab", [ref]);
  const pressed = host.key("Enter", [ref]);
  if (pressed?.kind !== "refused" || pressed.outcome.cause !== "provider refused" ||
      pressed.outcome.error !== reason || host.presentation(ref)?.status !== pressed ||
      result(world.read(stock)) !== 7 || world.revision !== revision)
    throw Error("remote command did not return its refusal and roll back");

  const malformed = { ...new Deliver(), edit: new Deliver().edit, available: "false" };
  // @ts-expect-error Raw callers cannot activate with a malformed availability flag.
  const refused = world.edit(d => [install(d, malformed)]);
  if (refused.accepted || refused.cause !== "provider refused" || world.revision !== revision)
    throw Error("malformed remote action was not refused at admission");
  const [disabled] = result(world.edit(d => [d.install<LiveAction<typeof scope>>({
    id: Symbol(), initial: malformed as unknown as LiveAction<typeof scope>,
  }, value => value)] as const));
  if (host.focus(disabled) || host.accessibility(disabled).kind !== "unavailable" ||
      host.presentation(disabled)?.available !== false)
    throw Error("disabled action appeared available");

  const [dispatch] = result(world.edit(d => [install(d, {
    key: "approved", name: "Send", available: true, effect: undefined,
    edit(next) { next.set(stock, 6); },
  })] as const));
  const view = Symbol("view"), face = Symbol("face");
  const square = <F extends symbol>(frame: F, x: number, y: number, side: number) =>
    new hostAPI.Region(frame, [[
      {frame,x,y}, {frame,x:x+side,y}, {frame,x:x+side,y:y+side}, {frame,x,y:y+side},
    ]]);
  const px = (value: number) => ({unit:"px" as const,value});
  const displayed = author.displayCommand(world, dispatch)!;
  const capture = hostAPI.picture<typeof view, typeof face, typeof scope>(
    view, {x:0,y:0,scale:1}, square(view,0,0,20),
    {eye:[0,0,0], viewport:{width:px(20),height:px(20),focalLength:px(10)}},
    [{
      face: {id:Symbol(), representation:face, domain:"face"},
      region: square(face,-1,-1,2),
      plane: {frame:face,origin:[0,0,4],u:[1,0,0],v:[0,1,0]},
      rule: {kind:"surface",action:displayed},
    }],
  );
  const surface = author.pictureSurface<typeof view, typeof face, typeof scope>(view);
  const pointerHost = hostAPI.actionHost(world, () => undefined);
  // @ts-expect-error A submitted command has no displayed input authority.
  if (pointerHost.pointer(displayed).kind !== "invalidated")
    throw Error("a drawing-only command reached pointer delivery");
  surface.complete(surface.submit(capture));
  const hit = surface.pick({x:10,y:10});
  const processed = hit.kind === "surface" && hit.action ? pointerHost.pointer(hit.action) : undefined;
  if (processed?.kind !== "completed" ||
      pointerHost.presentation(dispatch)?.status !== processed ||
      result(world.read(stock)) !== 6) throw Error("remote picture lost the issued command");
  surface.dispose();
  result(world.dispose());
}
`,
  );
  writeFileSync(
    join(cwd, "disc-copies.ts"),
    `import * as home from "@promptctl/candymotion";
import * as remote from "./extension/api.js";
import {result} from "./example/result.js";
for (const [host, author] of [[home, remote], [remote, home]] as const) {
  const w=host.createTimedWorld(Symbol(), {unit:"simulation ms",value:100});
  const zero={unit:"m/s²",value:0} as const;
  const law=author.ballistic({frame:"world",x:zero,y:zero});
  const kg={unit:"kg",value:1} as const;
  const policy={radius:{unit:"m",value:.125},restitution:1} as const;
  const pair=result(author.discFlights(w,{scope:Symbol(),law,mass:kg},{scope:Symbol(),law,mass:kg},policy));
  const source=result(author.emitter(w,pair.second,{lifetime:"manual",limit:1}));
  result(w.set(pair.first[0],{kind:"emit",grains:[{number:1,at:{frame:"world",x:0,y:0},velocity:{frame:"world",xPerSecond:4,yPerSecond:0}}]}));
result(source.emit({frame:"world",x:.75,y:0},1,{frame:"world",xPerSecond:0,yPerSecond:0}));
  result(w.time.advance(1));
if(result(source.read()).served!==1n) throw Error("cross-copy disc birth");
  const step=w.time.advance(1); result(step);
  if(step.transfers.filter(t=>t.kind==="solved" && t.source==="disc impact").length!==1)
    throw Error("cross-copy paired contact");
  result(pair.set(undefined)); result(pair.set(policy));
  result(w.dispose());
}
`,
  );
  files.push("consumer.ts", "action-copies.ts", "disc-copies.ts");
  const solvers = files.filter((file) => /^example\/rapier(?:-|\.)/.test(file));
  const browser = [
    "example/assignment-view.ts",
    "example/combine-view.ts",
    "example/footprint-view.ts",
    "example/glasswing-view.ts",
    "example/lantern-crossing-view.ts",
    "example/lantern-path-view.ts",
    "example/lantern-pitch-view.ts",
    "example/lantern-rail-view.ts",
    "example/magnetic-field-view.ts",
    "example/nearest-view.ts",
    "example/ray-view.ts",
    "example/terminal-browser.ts",
    "example/proof-browser.ts",
    "example/raster-font.ts",
    "example/action-keyboard.ts",
    "example/measured-board-host.ts",
    "example/measured-board.ts",
  ];
  run(
    cwd,
    files.filter((file) => !solvers.includes(file) && !browser.includes(file)),
    "ES2022",
  );
  execFileSync(process.execPath, ["example/impact-stock.js"], {
    cwd,
    stdio: "inherit",
  });
  execFileSync(
    process.execPath,
    [
      fileURLToPath(new URL("./disc-cost.mjs", import.meta.url)),
      pkg,
      join(cwd, "disc-cost"),
    ],
    { cwd, stdio: "inherit" },
  );
  execFileSync(
    process.execPath,
    [
      fileURLToPath(new URL("./cut-cost.mjs", import.meta.url)),
      pkg,
      join(cwd, "cut-cost"),
    ],
    { cwd, stdio: "inherit" },
  );
  run(
    cwd,
    browser.filter(
      (file) =>
        file !== "example/terminal-browser.ts" &&
        !file.startsWith("example/measured-board"),
    ),
    "ES2022,DOM",
  );
  run(cwd, ["example/terminal-browser.ts"], "ES2022,DOM,DOM.Iterable");
  // The installed application imports the solver and has a private build.
  // Public consumer declarations above remain checked independently.
  run(
    cwd,
    ["example/measured-board.ts", "example/measured-board-host.ts"],
    "ES2022,ESNext.Disposable,DOM",
    false,
  );

  // The probe instruments JS collections in its own process.
  cpSync("test/visits.mjs", join(cwd, "visits.mjs"));
  cpSync("test/wind-copies.mjs", join(cwd, "wind-copies.mjs"));
  cpSync(
    "test/fracture-emitter-copies.mjs",
    join(cwd, "fracture-emitter-copies.mjs"),
  );
  execFileSync(process.execPath, ["--input-type=module"], {
    cwd,
    input: `import "./example/action-life.js";
import "./example/impact-wind.js";
import "./example/grain-path.js";
import { verifyWindCopies } from "./wind-copies.mjs";
import "./example/recycled-queue.js";
import "./example/presented-ink.js";
import { runRetainedBoard, runPrintedPlates } from "./example/retained-board.js";
import { verifyMeasuredBoard } from "./example/measured-board.js";
import { loadRapier } from "@promptctl/candymotion/rapier";
console.log(JSON.stringify({ retainedBoard: runRetainedBoard(), printedPlates: runPrintedPlates(), measuredBoard: verifyMeasuredBoard(await loadRapier()) }));
import "./example/terminal-cells.js";
import "./example/refit.js";
import "./example/displayed-input.js";
import * as motion from "@promptctl/candymotion";
import * as extension from "./extension/api.js";
verifyWindCopies(motion, extension);
import * as otherMotion from "./extension/node_modules/@promptctl/candymotion/dist/index.js";
import * as nativeMotion from "@promptctl/candymotion/rapier";
import * as otherNative from "./extension/node_modules/@promptctl/candymotion/dist/rapier.js";
import { verifyFractureCopies } from "./fracture-emitter-copies.mjs";
await verifyFractureCopies([motion, otherMotion], [nativeMotion, otherNative]);
import * as pressure from "./example/solar-pressure.js";
import * as mechanics from "./example/solar-mechanics.js";
import assert from "node:assert/strict";
import {runInNewContext} from "node:vm";
import { sunlight } from "./example/sunshine.js";
import { verifyVisits } from "./visits.mjs";
// The burst inbox is an implementation detail; authors use emitter().
assert.ok(!("flightBursts" in motion) && !("captureBurst" in motion));
// A burst view resolves through the copy that issued the flight's inbox.
for (const [host, author] of [[motion, extension], [extension, motion]]) {
  const take = o => { assert.ok(o.accepted, o.cause); return o.result; };
  const w = host.createTimedWorld(Symbol(), { unit: "simulation ms", value: 100 });
  const zero = { unit: "m/s²", value: 0 };
  const installed = take(w.edit(d => host.flight(d, Symbol(), host.ballistic({ frame: "world", x: zero, y: zero }))));
  const sparks = take(author.emitter(w, installed));
  take(sparks.emit({ frame: "world", x: 4, y: 1 }, 2));
  take(w.time.advance(1));
  const frame = take(w.read(installed[0]));
  assert.ok(frame.member(0) && frame.member(1));
  assert.deepEqual(frame.get(frame.member(0)), { frame: "world", x: 4, y: 1 });
  take(w.dispose());
}
verifyVisits(motion, pressure, mechanics, sunlight);
const source = {id: Symbol(), field: {
  sample: () => runInNewContext('Promise.reject(new Error("late field rejection"))'),
}};
assert.throws(() => motion.sampleField(
  motion.additiveField("m/s²",[source]),
  {frame:"world",x:0,y:0},
  {unit:"simulation tick",value:0},
), /expected a world vector/);
const a = motion.regionId();
const b = motion.regionId();
const [bond] = motion.bonded([a, b], [{ key: Symbol(), a, b }]).bonds;
const history = motion.damageHistory(bond.id);
const tap = motion.damageTap(bond.id, { unit: "N", value: 6 });
assert.throws(() => motion.proposeDamage(history, tap,
  () => runInNewContext('Promise.reject(new Error("late damage law"))')),
  /expected finite cumulative damage/);
assert.equal(motion.proposeDamage(history, tap, () => ({damage: .6, opens: false})).damage, .6);
let called = false;
assert.throws(() => motion.proposeDamage(history, {...tap, load: {unit: "N s", value: 6}}, () => {
  called = true;
  return {damage: .6, opens: false};
}), /finite value in N/);
assert.equal(called, false);
const origin = {frame:"world",x:0,y:0};
const localFrame = Symbol("local axes");
const localSource = motion.placedVectorField(
  {frame:localFrame,origin,angle:0}, "T",
  () => runInNewContext('Promise.reject(new Error("late local rejection"))'),
);
assert.throws(() => motion.sampleField(localSource, origin, {
  unit:"simulation tick",value:0,
}), /expected a vector in this field frame/);
`,
  });

  // The fork coalesces instantiation itself but decodes bytes on every init.
  execFileSync(process.execPath, ["--expose-gc", "--input-type=module"], {
    cwd,
    stdio: ["pipe", "inherit", "inherit"],
    input: `
import assert from "node:assert/strict";
const fail = Error("cannot instantiate");
const allocations = [], attempts = [];
globalThis.Uint8Array = new Proxy(Uint8Array, {
  construct(ctor, args) {
    if (typeof args[0] === "number") allocations.push(args[0]);
    return Reflect.construct(ctor, args);
  }
});
const instantiate = WebAssembly.instantiate;
WebAssembly.instantiate = (...args) => {
  attempts.push(args[0].byteLength);
  return attempts.length === 1 ? Promise.reject(fail) : instantiate(...args);
};
const count = () => [attempts.length, allocations.filter(n => n === attempts[0]).length];
const {loadRapier: ready,boxes} = await import("@promptctl/candymotion/rapier");
assert.deepEqual(count(), [0, 0]);
const pair = () => [ready(), ready()];
const rejected = await Promise.allSettled(pair());
for (const outcome of rejected) assert.equal(outcome.reason, fail);
assert.deepEqual(count(), [1, 1]);
const [first, second] = await Promise.all(pair());
assert.equal(first, second);
assert.equal(await ready(), first);
const a = new first.World({x:0, y:0}), b = new second.World({x:0, y:0});
a.free();
try { b.step(); } finally { b.free(); }
assert.deepEqual(count(), [2, 2]);

// Neither live allocation should retain the draft or its source descriptions.
const {createTimedWorld,emitter}=await import("@promptctl/candymotion");
const world=createTimedWorld(Symbol(),{unit:"simulation ms",value:10});
function location(n) {return {read:()=>n, retire(){}, prepare(){throw Error()}}}
function assemble(){
  const raw={x:3};
  const scene={gravity:{x:0,y:0},bodies:[{id:Symbol(),x:0,y:0,
    halfWidth:1,halfHeight:1,motion:{kind:"dynamic",density:1}}]};
  const a=world.admit(()=>location(raw.x));
  const b=world.edit(d=>boxes(d,first,scene));
  assert.ok(a.accepted && b.accepted);
  return [new WeakRef(raw),new WeakRef(scene)];
}
const inputs=assemble();
await new Promise(setImmediate);
global.gc();
assert.deepEqual(inputs.map(ref=>ref.deref()), [undefined,undefined]);
assert.ok(world.time.advance(1).accepted);
assert.ok(world.dispose().accepted);

// A retained stream control must release its world and authored inputs after
// disposal or stop, including after replacing the stream's rate.
function streamRefs(keep, stop) {
  const w=createTimedWorld(Symbol(),{unit:"simulation ms",value:10});
  const scene={view:{},at:{frame:"world",x:1,y:2}};
  const rate={unit:"1/s",value:2,owner:scene};
  const take=o=>{assert.ok(o.accepted,o.cause);return o.result};
  const sparks=take(emitter(w));
  const stream=take(sparks.stream(scene.at,rate));
  take(stream.setRate({unit:"1/s",value:3,owner:scene}));
  if(stop)take(stream.stop());
  take(w.dispose());
  return {
    refs:[w,scene,scene.at,scene.view,rate].map(value=>new WeakRef(value)),
    retained:keep==="stream"?stream:keep==="method"?stream.setRate:sparks.grains.state,
  };
}
const streams=[streamRefs("stream",false),streamRefs("method",false),
  streamRefs("stream",true),streamRefs("method",true),streamRefs("state",false)];
await new Promise(setImmediate);
global.gc();
for (const {refs,retained} of streams) {
  assert.ok(retained);
  assert.deepEqual(refs.map(ref=>ref.deref()),[undefined,undefined,undefined,undefined,undefined]);
}

// A pending fracture spray owns its captured pattern and assembly capability,
// but does not retain the installation facade or authored pattern objects.
const {Region,dividePlate}=await import("@promptctl/candymotion");
const {assembly,onCarrier,separating,captureLoad,sprayOnBreak}=await import("@promptctl/candymotion/rapier");
function fractureRefs(broken) {
  const take=o=>{assert.ok(o.accepted,o.cause);return o.result};
  const w=createTimedWorld(Symbol(),{unit:"simulation ms",value:10});
  const stock=Symbol(), tile=Symbol(), at=(x,y)=>({frame:stock,x,y});
  const sheet=new Region(stock,[[at(0,0),at(4,0),at(4,2),at(0,2)]]);
  const [parts,loads]=take(w.edit(d=>assembly(d,first,{
    gravity:{x:0,y:0},bodies:[{id:tile,x:2,y:1,
      shape:{kind:"plate",region:sheet,metresPerUnit:1},motion:{kind:"dynamic",density:1}}]
  })));
  const id=take(w.read(parts)).member(tile);
  const sparks=take(emitter(w));
  const facade={edit:w.edit,read:w.read,inspect:w.inspect};
  const view={}, pattern={aim:"world",speed:{unit:"m/s",value:2,view},directions:[[0,1]],view};
  take(sprayOnBreak(facade,sparks.grains,parts,id,2,pattern));
  if(broken) {
    const split=onCarrier(id,dividePlate(sheet,at(1,0),at(1,2)));
    take(w.edit(d=>d.submit(loads,"cut",separating(split),captureLoad)));
    take(w.time.advance(1));
  }
  return {w,refs:[facade,view,pattern,pattern.speed,pattern.directions,pattern.directions[0]].map(v=>new WeakRef(v))};
}
const fractures=[fractureRefs(false),fractureRefs(true)];
await new Promise(setImmediate);
global.gc();
for(const {w,refs} of fractures) {
  assert.deepEqual(refs.map(ref=>ref.deref()),Array(6).fill(undefined));
  assert.ok(w.time.advance(1).accepted);
  assert.ok(w.dispose().accepted);
}

// Retaining a flight reading must not retain the installation's later index.
const {ballistic,cohesion,interact,interactingFlight,captureGrainAcceleration,PackedGrains}=await import("@promptctl/candymotion");
function flightRefs(stop) {
  const w=createTimedWorld(Symbol(),{unit:"simulation ms",value:125});
  const take=o=>{assert.ok(o.accepted,o.cause);return o.result};
  const acceleration=x=>({frame:"world",x:{unit:"m/s²",value:x},y:{unit:"m/s²",value:0}});
  const f=take(w.edit(d=>interactingFlight(d,Symbol(),ballistic(acceleration(0)),{mass:{unit:"kg",value:1}})));
  const spring=take(cohesion(w,f));
  take(w.set(f[0],{kind:"emit",grains:[0,1].map((number)=>({number,
    at:{frame:"world",x:number*1.5,y:0},velocity:{frame:"world",xPerSecond:0,yPerSecond:0}}))}));
  const start=take(w.read(f[0]));
  const id=start.member(0);
  take(w.edit(d=>d.submit(f[2],"drive",{id,value:acceleration(2)},captureGrainAcceleration)));
  take(w.time.advance(1));
  const middle=new WeakRef(take(w.read(f[0])));
  take(w.time.advance(1));
  if(stop)take(spring.stop());
  take(w.dispose());
  return {start,middle};
}
const flights=[flightRefs(false),flightRefs(true)];
await new Promise(setImmediate);
global.gc();
for(const {start,middle} of flights) {
  assert.ok(start.get(start.member(0)));
  assert.equal(middle.deref(),undefined);
}

// A collected intermediate view cannot turn a small edit into a full spring
// replay. Reusing a number still changes the issued life at that location.
function balancedEdit(keep, edit) {
  const w=createTimedWorld(Symbol(),{unit:"simulation ms",value:125});
  const take=o=>{assert.ok(o.accepted,o.cause);return o.result};
  const law=ballistic({frame:"world",x:{unit:"m/s²",value:0},y:{unit:"m/s²",value:0}});
  const make=()=>take(w.edit(d=>interactingFlight(d,Symbol(),law,{mass:{unit:"kg",value:1}})));
  const a=make(), b=make(), held=[];
  const launch=(number,x,y)=>({number,at:{frame:"world",x,y},velocity:{frame:"world",xPerSecond:0,yPerSecond:0}});
  for(const [f,x] of [[a,0],[b,1]])
    take(w.set(f[0],{kind:"emit",grains:Array.from({length:54},(_,i)=>launch(i,x,5*i))}));
  for(const spacing of [0.5,1.5])
    take(w.edit(d=>{interact(d,a,b,cohesion({spacing:{unit:"m",value:spacing},damping:{unit:"N s/m",value:1}}))}));
  take(w.time.advance(1));
  const hold=()=>{if(keep)held.push(take(w.read(a[0])))};
  if(edit==="reuse") {
    const id=take(w.read(a[0])).member(1);
    take(w.set(a[0],{kind:"retire",id}));hold();
    take(w.set(a[0],{kind:"emit",grains:[launch(1,0,5)]}));
  } else {
    for(let i=0;i<(edit==="twice"?2:1);i++) {
      take(w.set(a[0],{kind:"emit",grains:[launch(100+i,100+i,0)]}));hold();
      const id=take(w.read(a[0])).member(100+i);
      take(w.set(a[0],{kind:"retire",id}));
    }
  }
  return {w,held};
}
const edits=[false,true].flatMap(keep=>["once","twice","reuse"].map(edit=>({edit,...balancedEdit(keep,edit)})));
await new Promise(setImmediate);
global.gc();
for(const {w,held,edit} of edits) {
  const tick=w.time.advance(1);assert.ok(tick.accepted,tick.cause);
  assert.equal(tick.transfers.filter(t=>t.source==="grain interaction").length,edit==="reuse"?2:0);
  assert.ok(Array.isArray(held));assert.ok(w.dispose().accepted);
}

// Removing one link must release its peer reading while the other link lives.
function withdrawnPeer() {
  const w=createTimedWorld(Symbol(),{unit:"simulation ms",value:100});
  const take=o=>{assert.ok(o.accepted,o.cause);return o.result};
  const law=ballistic({frame:"world",x:{unit:"m/s²",value:0},y:{unit:"m/s²",value:0}});
  const make=()=>take(w.edit(d=>interactingFlight(d,Symbol(),law,{mass:{unit:"kg",value:1}})));
  const a=make(),b=make(),c=make();
  for(const [f,number] of [[a,0],[b,1],[c,2]])take(w.set(f[0],{kind:"emit",grains:[{
    number,at:{frame:"world",x:number*.75,y:0},velocity:{frame:"world",xPerSecond:0,yPerSecond:0}}]}));
  take(w.edit(d=>[interact(d,a,b,cohesion())]));
  const [bc]=take(w.edit(d=>[interact(d,b,c,cohesion())]));
  take(w.time.advance(1));
  take(w.withdraw(bc));
  const old=new WeakRef(take(w.read(c[0])));
  take(w.set(c[0],{kind:"emit",grains:[{number:3,at:{frame:"world",x:100,y:0},
    velocity:{frame:"world",xPerSecond:0,yPerSecond:0}}]}));
  return {w,old,c};
}
const peer=withdrawnPeer();
await new Promise(setImmediate);
global.gc();
assert.equal(peer.old.deref(),undefined);
assert.ok(peer.w.read(peer.c[0]).accepted);
assert.ok(peer.w.dispose().accepted);

// A failed final route must also release the routes prepared before it.
function refusedPeers() {
  const w=createTimedWorld(Symbol(),{unit:"simulation ms",value:100});
  const take=o=>{assert.ok(o.accepted,o.cause);return o.result};
  const law=ballistic({frame:"world",x:{unit:"m/s²",value:0},y:{unit:"m/s²",value:0}});
  const gate={closed:false};
  class Rows {
    constructor(rows=new PackedGrains()){this.rows=rows}
    copy(){return new Rows(this.rows.copy())}
    get(...args){if(gate.closed)throw Error("provider refused");return this.rows.get(...args)}
    visit(...args){if(gate.closed)throw Error("provider refused");return this.rows.visit(...args)}
    put(...args){return this.rows.put(...args)}
    remove(...args){return this.rows.remove(...args)}
  }
  const make=rows=>take(w.edit(d=>interactingFlight(d,Symbol(),law,{mass:{unit:"kg",value:1}},rows)));
  const a=make(),b=make(),c=make(new Rows()),d=make();
  const emit=(f,number,x)=>take(w.set(f[0],{kind:"emit",grains:[{number,at:{frame:"world",x,y:0},
    velocity:{frame:"world",xPerSecond:0,yPerSecond:0}}]}));
  emit(a,0,0);emit(b,1,1);emit(c,2,2);emit(d,3,3);
  const link=(x,y)=>take(w.edit(edit=>[interact(edit,x,y,cohesion({reach:{unit:"m",value:1.5}}))]))[0];
  link(b,a);const bc=link(b,c),bd=link(b,d);
  gate.closed=true;
  const refused=w.time.elapse({unit:"host ms",value:111});
  assert.equal(refused.accepted,false);
  gate.closed=false;
  take(w.withdraw(bc));take(w.withdraw(bd));
  const old=[c,d].map(f=>new WeakRef(take(w.read(f[0]))));
  for(const [f,number] of [[c,2],[d,3]]) {
    const id=take(w.read(f[0])).member(number);
    take(w.set(f[0],{kind:"retire",id}));emit(f,number,20);
  }
  return {w,old};
}
const failed=refusedPeers();
await new Promise(setImmediate);
global.gc();
assert.deepEqual(failed.old.map(ref=>ref.deref()),[undefined,undefined]);
assert.ok(failed.w.dispose().accepted);
`,
  });
  // The extension and the owning world have different JS constructors.
  execFileSync(process.execPath, ["--input-type=module"], {
    cwd: extension,
    input: `
import assert from "node:assert/strict";
import {timed} from "../consumer.js";
import {assembly,loadRapier} from "@promptctl/candymotion/rapier";
const R=await loadRapier(), damage=new WebAssembly.RuntimeError("snapshot");
let trap=false;
class World extends R.World{
  takeSnapshot(){
    const data=super.takeSnapshot();
    if(trap)throw damage;
    return data;
  }
}
const id=Symbol("support");
const [state]=timed.edit(d=>assembly(d,{...R,World},{gravity:{x:0,y:0},bodies:[
  {id,x:0,y:0,shape:{kind:"box",halfWidth:2,halfHeight:.5},motion:{kind:"fixed"}}
]})).result;
assert.ok(timed.time.advance(1).accepted);
trap=true;
const result=timed.set(state,{kind:"remove",id:timed.read(state).result.member(id)});
assert.equal(result.cause,"numerical fault");
assert.equal(result.target,state);
assert.equal(result.error,damage);
assert.equal(timed.time.advance(1).accepted,false);
assert.ok(timed.dispose().accepted);
`,
  });
  run(cwd, solvers, "ES2022,ESNext.Disposable,DOM");
  execFileSync(process.execPath, ["example/rapier-fracture-sites.js"], {
    cwd,
    stdio: "inherit",
  });
  execFileSync(process.execPath, ["example/rapier-fracture-spray.js"], {
    cwd,
    stdio: "inherit",
  });
  verifyBrowserExamples(cwd, (message) => t.diagnostic(message));
  execFileSync(process.execPath, ["--input-type=module"], {
    cwd,
    input: `
import assert from "node:assert/strict";
import { ballistic, createTimedWorld, Region, skipContribution, stockedFlight } from "@promptctl/candymotion";
import { assemblyWithReception, loadRapier, offerStockToGrains } from "@promptctl/candymotion/rapier";
import "./example/rapier-gesture.js";
import "./example/rapier-impact-profile.js";
import "./example/rapier-impact-selection.js";
import "./example/rapier-impact-motion.js";
import "./example/rapier-impact-joints.js";
import "./example/rapier-impact-latch.js";
import "./example/rapier-impact-retirement.js";
import "./example/rapier-impact-response.js";
import { grainScene } from "./example/rapier-lantern-grains.js";
import { breakOnImpact as extendBreak, offerStockToGrains as extendStock } from "./extension/node_modules/@promptctl/candymotion/dist/rapier.js";
import { captureStockBirth } from "./extension/node_modules/@promptctl/candymotion/dist/index.js";

assert.notEqual(offerStockToGrains, extendStock);
// A receiving view belongs to its issuing package copy. The extension must
// still pair it with the original assembly's published frame.
{
  const world = createTimedWorld(Symbol(), { unit: "simulation ms", value: 10 });
  const stock = Symbol(), panel = Symbol();
  const at = (x, y) => ({ frame: stock, x, y });
  const region = new Region(stock, [[at(0, 0), at(4, 0), at(4, 2), at(0, 2)]]);
  const native = await loadRapier();
  const made = world.edit(d => assemblyWithReception(d, native, {
    gravity: { x: 0, y: 0 }, bodies: [{ id: panel, x: 2, y: 1,
      shape: { kind: "plate", region, metresPerUnit: 1 }, motion: { kind: "dynamic", density: 1, vy: -2 } },
      { id: Symbol(), x: 2, y: -0.25, shape: { kind: "box", halfWidth: 0.125, halfHeight: 0.25 }, motion: { kind: "fixed" } }],
  }));
  assert.ok(made.accepted);
  const [state, port] = made.result;
  const frame = world.read(state);
  assert.ok(frame.accepted);
  const installed = extendBreak(world, state, port, frame.result.member(panel), region, { unit: "N s", value: 1 });
  assert.ok(installed.accepted);
  assert.ok(world.time.elapse({ unit: "host ms", value: 23 }).accepted);
  const plan = world.evaluate(installed.result.plan);
  assert.ok(plan.accepted && plan.result);
  const after = world.read(state);
  assert.ok(after.accepted && !after.result.get(frame.result.member(panel)));
  for (const part of plan.result.split.division.parts)
    assert.ok(after.result.member(plan.result.split.key(part.id)));
  assert.ok(world.edit(d => installed.result.withdraw(d)).accepted);
  assert.ok(world.dispose().accepted);
}
const scene = grainScene(await loadRapier());
const { world, credits: credit, donor, departure } = scene;
const layout = { numbers: [101, 102], axis: [1, 0] };
const accepted = scene.read();
const source = { accepted: scene.native(), id: donor, departure };
const second = world.edit(d => stockedFlight(d, Symbol(), ballistic({
  frame: "world", x: { unit: "m/s²", value: 0 }, y: { unit: "m/s²", value: 0 },
}), undefined, { unit: "kg", value: 1 }));
assert.equal(second.accepted, true);
const revision = world.revision;
const mismatched = extendStock(world, source, { accepted, credit: second.result[3] }, layout, () => undefined);
assert.equal(mismatched.accepted, false);
assert.equal(mismatched.cause, "incompatible endpoint");
assert.equal(world.revision, revision);
assert.equal(scene.native().get(donor), source.accepted.get(donor));

const bound = extendStock(world, source, { accepted, credit }, layout, (d, offer) => {
  for (const side of [0, 1]) d.contribute(credit, {
    source: "extension stock birth", decide: () => "once",
  }, value => value, ["offer"], { offer: offer(side) }, (birth, interval) =>
    birth?.interval === interval ? birth : skipContribution, captureStockBirth);
});
assert.equal(bound.accepted, true);
const moved = world.time.advance(1);
assert.equal(moved.accepted, true);
assert.equal(moved.transfers.length, 3);
assert.equal(scene.native().canReceive(donor), false);
const receipt = world.read(bound.result.record).result;
assert.equal(receipt.shares.length, 2);
assert.equal(receipt.shares[0].id, scene.read().member(101));
assert.equal(receipt.shares[1].id, scene.read().member(102));
assert.equal(world.dispose().accepted, true);
`,
  });
  // Exercise the shipped controls with a deterministic failure of the native step.
  execFileSync(process.execPath, ["--input-type=module"], {
    cwd,
    input: `
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadRapier } from "@promptctl/candymotion/rapier";

const page = readFileSync(new URL("./example/glasswing/approach.html", import.meta.url), "utf8");
const controls = new Map();
for (const [, id] of page.matchAll(/id="([^"]+)"/g)) {
  controls.set(id, {
    disabled: true,
    hidden: false,
    attributes: new Map(),
    setAttribute(name, value) { this.attributes.set(name, value); },
  });
}
let closeView;
globalThis.document = {
  querySelector(selector) { return controls.get(selector.slice(1)); },
  defaultView: { addEventListener(name, handler) { if (name === "pagehide") closeView = handler; } },
};
const element = (id) => controls.get(id);
function click(id) {
  const control = element(id);
  assert.equal(control.disabled, false, id);
  control.onclick();
}
function picture() {
  return {
    tick: element("tick").value,
    revision: Number(element("revision").value),
    area: element("area").value,
    deliveries: element("deliveries").value,
    pose: element("wing").attributes.get("transform"),
    right: element("right-shutter").attributes.get("visibility"),
  };
}

const { World } = await loadRapier();
const nativeStep = World.prototype.step;
let failStep = false;
World.prototype.step = function (...args) {
  if (failStep) throw new WebAssembly.RuntimeError("controlled numerical fault");
  return nativeStep.apply(this, args);
};
try {
  await import("./example/rapier-approach-view.js");
  await new Promise(setImmediate);
  assert.equal(element("loading").hidden, true);
  const initial = picture();
  click("open-left");
  click("open-right");
  assert.match(element("status").textContent, /Opening refused/);
  const held = picture();
  assert.deepEqual([held.area, held.right, held.deliveries], ["0.5", "visible", "0"]);

  failStep = true;
  click("retry");
  assert.match(element("status").textContent, /numerical fault/);
  const after = picture();
  assert.ok(after.revision > held.revision);
  assert.deepEqual(after, { ...held, revision: after.revision, right: "hidden" });
  for (const id of ["open-left", "open-right", "open-other", "kick-peer", "retry"])
    assert.equal(element(id).disabled, true, id);
  click("repaint");
  assert.deepEqual(picture(), after);
  assert.match(element("status").textContent, /numerical fault/);

  failStep = false;
  click("restart");
  assert.deepEqual(picture(), initial);
  assert.equal(element("open-left").disabled, false);
} finally {
  World.prototype.step = nativeStep;
  closeView?.({ persisted: false });
}
`,
  });
  // The isolated consumer uses the checkout's test bundler. The installed
  // library and its runtime dependencies still come from the archive.
  const bundler = fileURLToPath(
    new URL(".", import.meta.resolve("esbuild/package.json")),
  );
  symlinkSync(bundler, join(cwd, "node_modules", "esbuild"), "junction");
  mkdirSync(join(cwd, "test"));
  cpSync("test/browser-result.mjs", join(cwd, "test/browser-result.mjs"));
  const env = { ...process.env };
  // Each installed study is a new runner with executable source and evidence.
  delete env.NODE_TEST_CONTEXT;
  const installed = [
    {
      folder: "installed-study",
      files: ["headless.test.mjs"],
      evidenceFiles: ["summary.json"],
    },
    {
      folder: "installed-lantern",
      files: ["mechanical.test.mjs", "headless.test.mjs"],
      evidenceFiles: ["press-comparisons.json"],
    },
    {
      folder: "installed-glasswing",
      files: ["headless.test.mjs", "live.test.mjs"],
      evidenceFiles: ["glasswing-comparisons.json", "glasswing-live.json"],
    },
    {
      folder: "installed-surfaces",
      files: ["foundry.test.mjs", "browser.test.mjs", "playground.test.mjs"],
      evidenceFiles: ["foundry-verification.json"],
    },
    {
      folder: "installed-impact-lab",
      files: ["headless.test.mjs", "cost.test.mjs", "browser.test.mjs"],
      evidenceFiles: ["impact-comparisons.json"],
    },
  ];
  for (const { folder, files, evidenceFiles } of installed) {
    const study = join(cwd, "example", folder);
    if (folder === "installed-impact-lab")
      cpSync("test/spatial-loader.mjs", join(study, "spatial-loader.mjs"));
    const evidence = join(study, "evidence");
    for (const generated of [
      evidence,
      join(study, "build"),
      join(study, "view/app"),
    ])
      assert.equal(
        existsSync(generated),
        false,
        "the archive contains generated study files",
      );
    execFileSync("tsc", ["--project", "tsconfig.json"], {
      cwd: study,
      stdio: "inherit",
    });
    execFileSync(process.execPath, ["--test", ...files], {
      cwd: study,
      env,
      stdio: "inherit",
    });
    for (const file of evidenceFiles) {
      assert.ok(
        existsSync(join(evidence, file)),
        `missing installed evidence ${folder}/${file}`,
      );
    }
  }
});

function run(cwd, files, lib, declaration = true) {
  execFileSync(
    "tsc",
    [
      "--strict",
      ...(declaration ? ["--declaration"] : []),
      "--module",
      "NodeNext",
      "--target",
      "ES2022",
      "--lib",
      lib,
      ...files,
    ],
    { cwd, stdio: "inherit" },
  );
  for (const file of files)
    execFileSync(
      process.execPath,
      [
        ...([
          "example/rapier-mounted-spray.ts",
          "example/grain-budget.ts",
        ].includes(file)
          ? ["--expose-gc"]
          : []),
        file.replace(/\.ts$/, ".js"),
      ],
      {
        cwd,
        stdio: "inherit",
      },
    );
}
