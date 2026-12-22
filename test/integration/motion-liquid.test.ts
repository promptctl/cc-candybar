import {observable,runInAction} from "mobx";
import {fromMobx} from "../../src/motion/mobx";
import {control,action,events,value} from "../../src/motion/inputs";
import {damper,liquid,impulse,rail,solid,pin,pivot,follow,draggable,type Impulse} from "../../src/motion/behavior";
import {AttachmentConflict} from "../../src/motion/view";
import type {Pose} from "../../src/motion/host";
import {initialize} from "../../src/motion/rigid";
import {rig,box,item,h} from "../helpers/motion";

const dt=h/1000;
const dry=(mass:number)=>control({label:"carriage",action:action(()=>{})},{mass});

// [LAW:verifiable-goals] Reconstruct the liquid centroid using only the
// sampled depths. No velocity or impulse reported by the solver.
function centroid(p:Pose) {
  const {depths:d,length}=p.liquid!;
  const total=d.reduce((s,x)=>s+x,0);
  return total===0 ? 0 : length*d.reduce((s,x,i)=>s+x*((i+.5)/d.length-.5),0)/total;
}

// Independent kinetic + hydrostatic energy relative to the level state.
// Wall half cells have zero relative speed.
function budget(p:Pose){
  const {mass:m,velocities:u,height,fill,depths:d}=p.liquid!;
  const n=d.length,v=p.velocity.x;
  const momentum=p.mass*v+m*u.reduce((s,x)=>s+x,0)/n;
  const head=height*fill;
  const potential=head?9.81*m*d.reduce((s,x)=>s+(x-head)**2,0)/(2*head*n):0;
  const energy=p.mass*v*v/2+m*u.reduce((s,x)=>s+x*(x+2*v),0)/(2*n)+potential;
  return {energy,momentum};
}

test("a passive damper exchanges momentum with a filled tank without powering it",async()=>{
  const wet=dry(.16),tow=dry(.2);
  const r=rig([wet,tow]),push=events<Impulse>();
  r.view.attach(liquid(wet,{fill:.42}));
  for(const body of [wet,tow])r.view.attach(rail(body,{axis:"x"}));
  r.view.attach(damper(tow,wet,{resistance:.75}));
  r.view.attach(impulse(tow,push));
  await initialize();
  r.settle();
  const kick=.08,initial=kick**2/(2*tow.mass);
  push.emit({x:kick,y:0});
  let peak=0,error=0;
  for(let i=0;i<120;i++){
    r.turn();
    const {energy,momentum}=budget(r.pose(wet)),v=r.pose(tow).velocity.x;
    peak=Math.max(peak,energy+tow.mass*v*v/2);
    error=Math.max(error,Math.abs(momentum+tow.mass*v-kick));
  }
  expect(peak).toBeLessThan(initial);
  expect(error).toBeLessThan(1e-5);
  expect(r.pose(wet).velocity.x).toBeGreaterThan(.1);
  r.view.dispose();
});

test("on a free rail a measured moving centroid balances the shell, unlike equal rigid ballast",async()=>{
  const fill=.42,water=.06*fill,loaded=.16+water;
  const empty=dry(.16),wet=dry(.16),rigid=dry(loaded);
  const r=rig([empty,wet,rigid]),push=events<Impulse>();
  for(const c of [empty,wet,rigid]){
    r.view.attach(rail(c,{axis:"x"}));
    r.view.attach(impulse(c,push));
  }
  r.view.attach(liquid(wet,{fill}));
  r.view.attach(liquid(empty,{fill:0}));
  await initialize();
  r.settle();
  const kick=.065;
  push.emit({x:kick,y:0});r.turn(0);
  let prev=r.pose(wet),priorFlow=0;
  const initial=budget(prev).energy;
  let maxError=0,maxEnergy=0,shellError=0,maxShift=0,minSpeed=Infinity,volumeError=0;
  for(let i=0;i<320;i++){
    r.turn();
    const now=r.pose(wet);
    const flow=water*(centroid(now)-centroid(prev))/dt;
    const travel=(now.center.x-prev.center.x)/dt;
    const {depths,height}=now.liquid!;
    volumeError=Math.max(volumeError,Math.abs(depths.reduce((s,d)=>s+d,0)/(height*depths.length)-fill));
    // The current Rapier translation precedes the flow correction.
    // The instantaneous push precedes the first measurable centroid pair.
    if(i>0)shellError=Math.max(shellError,Math.abs(loaded*travel+priorFlow-kick));
    maxError=Math.max(maxError,Math.abs(loaded*now.velocity.x+flow-kick));
    maxShift=Math.max(maxShift,Math.abs(centroid(now)));
    minSpeed=Math.min(minSpeed,now.velocity.x);
    maxEnergy=Math.max(maxEnergy,budget(now).energy);
    priorFlow=flow;
    prev=now;
  }
  expect(maxShift).toBeGreaterThan(.02);
  expect(minSpeed).toBeLessThan(kick/loaded-.003);
  expect(Math.abs(prev.velocity.x-kick/loaded)).toBeLessThan(.002);
  expect(r.pose(empty).velocity.x).toBeCloseTo(kick/.16,6);
  expect(r.pose(rigid).velocity.x).toBeCloseTo(kick/loaded,6);
  expect(volumeError).toBeLessThan(1e-11);
  expect(maxEnergy).toBeLessThanOrEqual(initial+1e-8);
  expect(maxError).toBeLessThan(1e-6);
  expect(shellError).toBeLessThan(2e-5);
  r.view.dispose();
});

test.each([.01,.42,.69,.95,.999,1])("passive stop cannot power a light shell at fill %p",async fill=>{
  const vessel=dry(.06*1.28/.72),stop=item("stop"),push=events<Impulse>();
  const r=rig([vessel,stop]);
  r.positions.set(stop,box(170));
  r.view.attach(rail(vessel,{axis:"x"}));r.view.attach(solid(vessel));
  r.view.attach(solid(stop));r.view.attach(pin(stop));
  r.view.attach(impulse(vessel,push));
  await initialize();
  // Add a uniformly co-moving liquid to the already travelling shell.
  push.emit({x:.03,y:0});
  r.view.attach(liquid(vessel,{fill}));r.turn(0);
  const start=budget(r.pose(vessel)).energy;
  let peak=0;
  for(let i=0;i<220;i++){
    r.turn();
    const p=r.pose(vessel);
    if(p.lastContact!==undefined)peak=Math.max(peak,budget(p).energy);
  }
  expect(peak).toBeGreaterThan(0);
  expect(peak).toBeLessThan(start);
  r.view.dispose();
});

test("a jolt followed immediately by a fill only accelerates the water already aboard",async()=>{
  const c=item("free"),push=events<Impulse>(),fill=value(.25),r=rig([c]);
  r.view.attach(liquid(c,{fill}));r.view.attach(impulse(c,push));
  await initialize();
  r.view.batch(()=>{
    push.emit({x:.048,y:0});
    fill.set(.75);
  });
  r.turn(0);
  const before=r.pose(c);
  const v=.048/(.2+.015/before.liquid!.depths.length);
  expect(before.velocity.x).toBeCloseTo(v,6);
  expect(budget(before).momentum).toBeCloseTo(.048+.03*v,6);
  r.advance(32);
  for(const next of [.31,.8,1,.4,0,.21]){
    const a=r.pose(c);
    fill.set(next);r.turn(0);
    const b=r.pose(c);
    expect(b.center).toEqual(a.center);
    expect(b.mass).toBeCloseTo(.2+next*.06,6);
    expect(budget(b).momentum-budget(a).momentum).toBeCloseTo(.06*(next-a.liquid!.fill)*a.velocity.x,6);
    if(!next||next===1)expect(b.liquid!.velocities.every(u=>u===0)).toBe(true);
  }
  r.view.dispose();
});

test("detaching a sloshing tank removes the payload through the moving port",async()=>{
  const c=item("loaded"),r=rig([c]),push=events<Impulse>();
  r.view.attach(impulse(c,push));
  const load=r.view.attach(liquid(c,{fill:.72}));
  await initialize();
  push.emit({x:.035,y:0});r.advance(12);
  const p=r.pose(c);
  expect(Math.abs(centroid(p))).toBeGreaterThan(.002);
  load.detach();r.turn(0);
  const released=r.pose(c);
  expect(released.liquid).toBeUndefined();
  expect(released.velocity.x).not.toBeCloseTo(p.velocity.x,4);
  expect(released.velocity.x*released.mass+p.velocity.x*p.liquid!.mass).toBeCloseTo(.035,6);
  r.view.dispose();
});

test("a property reservation spans waiting and exit, but lives only in its own view",async()=>{
  const c=item("pending");
  const a=rig([]),b=rig([c]),fill=value(.4);
  const load=liquid(c,{fill}),first=a.view.attach(load);
  const other=b.view.attach(load);
  expect(()=>a.view.attach(liquid(c,{fill:.8}))).toThrow(AttachmentConflict);
  await initialize();
  expect(first.state.get()).toBe("waiting");
  expect(other.state.get()).toBe("active");
  a.order.set([c]);
  expect(a.pose(c).mass).toBeCloseTo(.224,6);
  a.order.set([]);
  expect(()=>a.view.attach(load)).toThrow(expect.objectContaining({control:c,property:expect.any(Symbol)}));
  first.detach();
  a.order.set([c]);
  expect(a.pose(c).liquid).toBeUndefined();
  expect(a.pose(c).mass).toBeCloseTo(.2,6);
  a.view.attach(liquid(c,{fill:.6}));a.turn(0);
  expect(a.pose(c).liquid!.fill).toBe(.6);
  expect(b.pose(c).liquid!.fill).toBe(.4);
  a.view.dispose();b.view.dispose();
});

test("reflow, clipping and a short exit retain a moving payload, retirement starts fresh",async()=>{
  const c=item("label"),r=rig([c]),fill=value(.4),push=events<Impulse>();
  const owner=r.view.attach(liquid(c,{fill}));
  r.view.attach(impulse(c,push));
  await initialize();
  push.emit({x:.032,y:0});r.advance(14);
  const first=r.pose(c);
  expect(centroid(first)).toBeLessThan(-.002);
  r.positions.set(c,undefined);r.host.invalidate();
  r.positions.set(c,{...box(140),width:220});r.host.invalidate();
  expect(r.pose(c).velocity).toEqual(first.velocity);
  expect(r.pose(c).mass).toBeCloseTo(first.mass,6);
  expect(r.pose(c).liquid).toEqual(first.liquid);
  r.order.set([]);r.advance(4);
  const exiting=r.pose(c);
  expect(exiting.liquid).toBeDefined();
  r.order.set([c]);
  expect(r.pose(c).liquid).toEqual(exiting.liquid);
  expect(owner.state.get()).toBe("active");
  r.order.set([]);r.advance(60);fill.set(.6);r.order.set([c]);
  expect(r.pose(c).liquid!.fill).toBe(.6);
  expect(centroid(r.pose(c))).toBeCloseTo(0);
  owner.detach();r.turn(0);
  expect(r.pose(c).liquid).toBeUndefined();
  r.view.dispose();
});

test("an unrelated spring carriage can be caught during slosh and sleep after a refit",async()=>{
  const c=item("buffer"),r=rig([c]),fill=value(.5);
  r.view.attach(follow(c));r.view.attach(draggable(c));r.view.attach(liquid(c,{fill}));
  await initialize();
  r.settle();
  r.positions.set(c,box(97));r.host.invalidate();r.advance(28);
  const mid=r.pose(c);
  expect(Math.abs(centroid(mid))).toBeGreaterThan(.01);
  const grip=r.host.grab(c,{x:0,y:0},{x:mid.center.x-.04,y:mid.center.y})!;
  r.advance(6);fill.set(.31);r.advance(10);grip.release();
  expect(Math.abs(centroid(r.pose(c)))).toBeGreaterThan(.001);
  r.settle(6);
  expect(r.pose(c).liquid!.fill).toBe(.31);
  fill.set(.75);
  expect(r.pending).toBe(1);
  r.settle();
  r.view.dispose();
});

test("turning a loaded pivot past the shallow range leaves its neighbor responsive",async()=>{
  const c=item("turning tank"),neighbor=item("neighbor"),r=rig([c,neighbor]);
  const pushes=events<Impulse>();
  r.view.attach(pivot(c,{anchor:{x:-.05,y:0}}));
  r.view.attach(draggable(c));
  r.view.attach(liquid(c,{fill:.44}));
  r.view.attach(impulse(neighbor,pushes));
  await initialize();
  r.settle();
  const {x,y}=r.pose(c).center;
  const grip=r.host.grab(c,{x:.08,y:0},{x:x+.03,y:y+.12})!;
  r.advance(18);
  expect(r.view.status.get().state).toBe("current");
  expect(r.pose(c).angle).toBeGreaterThan(.16);
  grip.release();
  pushes.emit({x:.05,y:0});
  r.advance(10);
  const water=r.pose(c).liquid!;
  expect(water.depths.reduce((a,b)=>a+b,0)/(water.depths.length*water.height)).toBeCloseTo(.44,10);
  expect(r.pose(neighbor).velocity.x).toBeGreaterThan(.2);
  r.view.dispose();
});

test("one MobX edit publishes a consistent gauge and label, even when layout observes it first",async()=>{
  const state=observable({amount:.2}),inspect=action(()=>{});
  const c=control(fromMobx(()=>({label:String(state.amount),action:inspect}))),r=rig([c]);
  await initialize();
  r.view.attach(liquid(c,{fill:fromMobx(()=>state.amount)}));
  r.turn(0);
  const pairs:string[]=[];
  r.view.frame.subscribe(()=>{
    const shown=r.accepted!.drawings.get(c)!;
    pairs.push(shown.content.label+"/"+shown.pose.liquid!.fill);
  });
  runInAction(()=>{state.amount=.79;});
  expect(pairs).toEqual(["0.79/0.79"]);
  r.view.dispose();
});

test("a bad amount fails visibly and releases the world while retaining the last accepted sample",async()=>{
  const c=item("tank"),r=rig([c]),fill=value(.36);
  expect(()=>liquid(c,{fill:1.1})).toThrow(RangeError);
  const owner=r.view.attach(liquid(c,{fill}));
  await initialize();
  const accepted=r.pose(c);
  fill.set(NaN);
  expect(r.view.status.get()).toMatchObject({state:"failed",cause:expect.any(RangeError)});
  expect(r.pose(c)).toEqual(accepted);
  expect(owner.state.get()).toBe("detached");
  expect(r.pending).toBe(0);
});
