import {box,rig,item,h} from "../helpers/motion";
import {airDrag,flow,pin,pivot,impulse,type Impulse} from "../../src/motion/behavior";
import {medium} from "../../src/motion/air";
import type {AirSample} from "../../src/motion/air-grid";
import {events,value} from "../../src/motion/inputs";
import {initialize} from "../../src/motion/rigid";
import {perimeter} from "../../src/motion/exposure";
import {slot} from "../../src/motion/geometry";

const nozzle={x:.49,y:.23};
const probe={x:.57,y:.115};
const jet={x:.06,y:-.075};

function balance(sample:AirSample,initialMass:number){
  // [LAW:behavior-not-structure] Reconstruct momentum from local velocities
  // and densities, independently of the solver's running totals.
  let x=0,y=0,mass=0;
  sample.visit((i,j,u,v)=>{
    const rho=sample.at({x:i,y:j})!.density;
    const kg=rho*sample.depth*sample.spacing**2;
    mass+=kg;
    x+=kg*u;
    y+=kg*v;
    expect(kg).toBeGreaterThan(0);
  });
  expect(mass+sample.exportedMass).toBeCloseTo(initialMass,10);
  expect(x+sample.delivered.x+sample.exported.x).toBeCloseTo(sample.input.x,10);
  expect(y+sample.delivered.y+sample.exported.y).toBeCloseTo(sample.input.y,10);
}

test("a held plate takes a load, a pivot turns and removing the plate restores downstream velocity",async()=>{
  async function run(mode:"pivot"|"pin"|"absent"){
    const a=item("plate"),r=rig(mode==="absent"?[]:[a]),air=medium();
    const read=()=>r.view.frame.get().air(air)!;
    r.positions.set(a,{x:185,y:64,width:100,height:38});
    const fan=r.view.attach(flow(air,nozzle,{force:jet}));
    if(mode!=="absent"){
      r.view.attach(mode==="pin"?pin(a):pivot(a,{anchor:{x:-.055,y:0},resistance:.004}));
      r.view.attach(airDrag(a,air));
    }
    await initialize();
    const start=read().mass;
    r.advance(1);
    expect(read().at(nozzle)!.velocity.x).toBeGreaterThan(0);
    expect(read().at(probe)!.velocity).toEqual({x:0,y:0});
    r.advance(239);
    const sample=read(),plate=r.pose(a);
    balance(sample,start);
    expect(sample.input.x).toBeCloseTo(jet.x,10);
    expect(sample.input.y).toBeCloseTo(jet.y,10);
    expect(sample.exported.x).toBeGreaterThan(.03);
    const speed=sample.at(probe)!.velocity.x;
    fan.detach();
    r.advance(3);
    expect(read().at(probe)!.velocity.x).toBeGreaterThan(.05);
    r.settle(4);
    if(mode==="absent")expect(read()).toBeUndefined();
    else expect(Math.abs(read().at(probe)!.velocity.x)).toBeLessThan(.001);
    expect(sample.at(probe)!.velocity.x).toBe(speed);
    r.view.dispose();
    return {speed,plate};
  }
  const held=await run("pin"),free=await run("pivot"),gone=await run("absent");
  expect(held.plate.angle).toBeCloseTo(0,5);
  expect(held.plate.airLoad!.force.y).toBeLessThan(-.005);
  expect(free.plate.angle).toBeLessThan(-.12);
  expect(free.speed).toBeGreaterThan(held.speed+.003);
  expect(gone.speed).toBeGreaterThan(free.speed+.03);
});

test("an unpowered plate leaves moving air behind, even after it leaves the view",async()=>{
  const a=item("box"),r=rig([a]),air=medium(),push=events<Impulse>();
  const read=()=>r.view.frame.get().air(air)!;
  r.positions.set(a,box(64,60));
  r.view.attach(airDrag(a,air));
  r.view.attach(impulse(a,push));
  await initialize();
  const start=read().mass,trail={x:.46,y:.16};
  push.emit({x:.3,y:0});
  let received=0;
  for(let i=0;i<50;i++){r.advance(1);received+=r.pose(a).airLoad.force.x/240;}
  const carried=read();
  expect(received).toBeCloseTo(carried.delivered.x,10);
  expect(carried.momentum.x).toBeGreaterThan(0);
  expect(r.pose(a).center.x-70/480).toBeGreaterThan(trail.x-.05);
  expect(r.pose(a).velocity.x*r.pose(a).mass-carried.delivered.x).toBeCloseTo(.3,5);
  expect(carried.delivered.x).toBeLessThan(-.001);
  balance(carried,start);
  r.order.set([]);
  r.advance(4);
  expect(read().at(trail)!.velocity.x).toBeGreaterThan(.02);
  expect(read().delivered).toEqual(carried.delivered);
  r.settle(4);
  expect(read()).toBeUndefined();
  r.view.dispose();
});

test("two local sources obey dated input and preserve field state through resize and a rejected presentation",async()=>{
  const air=medium(),thrust=value(jet),r=rig([]);
  const other={x:.82,y:.16};
  r.view.attach(flow(air,nozzle,{force:thrust}));
  const side=r.view.attach(flow(air,other,{force:{x:-.07,y:0}}));
  await initialize();
  const read=()=>r.view.frame.get().air(air)!;
  const start=read().mass;
  r.advance(10);
  const old=read();
  expect(old.at(other)!.velocity.x).toBeLessThan(0);
  const local=old.at(nozzle)!.velocity.x;
  r.elapse(8*h);
  thrust.set({x:0,y:0});
  side.detach();
  r.fail(true);
  r.advance(8);
  expect(read()).toBe(old);
  r.fail(false);
  r.host.invalidate();
  expect(read().input.x).toBeCloseTo(18*(jet.x-.07)/240,11);
  expect(read().input.y).toBeCloseTo(18*jet.y/240,11);
  const flowAt=read().at(nozzle);
  r.resize({x:.66,y:.36});
  expect(read().at(nozzle)).toMatchObject({velocity:flowAt!.velocity});
  expect(read().at(other)).toBeUndefined();
  expect(old.at(nozzle)!.velocity.x).toBe(local);
  balance(read(),start);
  r.resize({x:0,y:.36});
  r.advance(3);
  r.resize({x:1.2,y:.36});
  balance(read(),start);
  r.settle();
  thrust.set(jet);
  expect(r.pending).toBe(1);
  r.advance(6);
  expect(read().at(nozzle)!.velocity.x).toBeGreaterThan(0);
  r.view.dispose();
  thrust.set({x:0,y:0});
  expect(r.pending).toBe(0);
});

test("opening a measured zero-width field admits ambient gas through its boundary",async()=>{
  const air=medium(),r=rig([]);
  r.resize({x:0,y:.36});
  r.view.attach(flow(air,nozzle,{force:jet}));
  await initialize();
  const read=()=>r.view.frame.get().air(air)!;
  expect(read().mass).toBe(0);
  r.resize({x:1.2,y:.36});
  expect(read().mass).toBeGreaterThan(0);
  balance(read(),0);
  r.view.dispose();
});

test("simultaneous overlapping loads are independent of registration and paint cadence",async()=>{
  const air=medium(),a=item("blade"),b=item("cargo");
  async function run(reverse:boolean,chunk:number){
    const r=rig([a,b]),push=events<Impulse>();
    r.positions.set(a,box(125,44));r.positions.set(b,box(132,45));
    const recipes=[airDrag(a,air),airDrag(b,air),flow(air,nozzle,{force:jet}),
      flow(air,probe,{force:{x:-.03,y:0}}),impulse(a,push),pivot(b,{anchor:{x:-.09,y:0}})];
    for(const recipe of reverse?recipes.reverse():recipes)r.view.attach(recipe);
    await initialize();
    const mass=r.view.frame.get().air(air)!.mass;
    push.emit({x:1.6,y:.42});
    for(let n=0;n<48;n+=chunk)r.turn(chunk*h);
    const final=r.view.frame.get().air(air)!;
    balance(final,mass);
    expect(Math.abs(r.pose(b).angle)).toBeGreaterThan(1e-5);
    const result=[final.momentum,r.pose(a),r.pose(b)];
    r.view.dispose();
    return result;
  }
  const reference=await run(false,4);
  expect(await run(true,4)).toEqual(reference);
  expect(await run(false,8)).toEqual(reference);
});

test("hidden non-solid participants withdraw and wake on reappearance",async()=>{
  const a=item("fan"),r=rig([a]),air=medium();
  r.view.attach(flow(air,a));
  await initialize();
  r.advance(12);
  r.positions.set(a,undefined);
  r.host.invalidate();
  r.settle(4);
  const carried=r.view.frame.get().air(air)!.input;
  expect(r.view.frame.get().air(air)!.outsideSources).toBe(1);
  r.positions.set(a,box(0));
  r.host.invalidate();
  expect(r.pending).toBe(1);
  r.advance(12);
  expect(r.view.frame.get().air(air)!.input.x).toBeGreaterThan(carried.x);
  expect(r.view.frame.get().air(air)!.outsideSources).toBe(0);
  r.view.dispose();
});

test("only the outside of adjacent shapes exchanges with the air",()=>{
  const outline=slot([{...box(0),text:"a"},{...box(140),text:"b"}])!;
  const exposed=perimeter(outline,.04);
  expect(exposed.reduce((sum,s)=>sum+s.length,0)).toBeCloseTo(2*(280+38)/480,9);
});
