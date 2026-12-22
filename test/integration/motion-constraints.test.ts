import {action,control,events,value} from "../../src/motion/inputs";
import {damper,draggable,follow,impulse,link,pin,pivot,rail,solid,type Impulse} from "../../src/motion/behavior";
import {initialize} from "../../src/motion/rigid";
import {rig,item,box} from "../helpers/motion";

test("an axial damper slows relative travel and cutting it leaves both velocities intact",async()=>{
  const a=item("light"),b=control({label:"heavy",action:action(()=>{})},{mass:.4});
  const r=rig([a,b]),push=events<Impulse>();
  r.positions.set(b,box(390));
  r.view.attach(impulse(a,push));
  const brake=r.view.attach(damper(a,b,{resistance:.36}));
  await initialize();
  r.settle();
  expect(r.pose(a).velocity.x).toBe(0);
  push.emit({x:.2,y:0});
  r.advance(60);
  const u=r.pose(a).velocity.x,v=r.pose(b).velocity.x;
  expect(u-v).toBeCloseTo(Math.exp(-.36*(1/.2+1/.4)*.25),2);
  expect(.2*u+.4*v).toBeCloseTo(.2,5);
  brake.detach();
  r.advance(40);
  expect(r.pose(a).velocity.x).toBeCloseTo(u,6);
  expect(r.pose(b).velocity.x).toBeCloseTo(v,6);
  r.view.dispose();
  expect(()=>damper(a,a,{resistance:1})).toThrow(/distinct/);
  for(const resistance of [-1,0,Number.MIN_VALUE,NaN,Infinity])
    expect(()=>damper(a,b,{resistance})).toThrow(RangeError);
});

test("the line of the damper leaves transverse motion free and off-centre anchors turn the bodies",async()=>{
  const a=item("one"),b=item("two");
  const r=rig([a,b]),push=events<Impulse>();
  r.view.attach(impulse(a,push));
  const arm={x:0,y:.03};
  const brake=r.view.attach(damper(a,b,{anchorA:arm,anchorB:arm,resistance:.6}));
  await initialize();
  push.emit({x:0,y:.1});
  r.turn();
  expect(r.pose(b).velocity.y).toBeCloseTo(0,5);
  push.emit({x:.1,y:0});
  r.advance(12);
  expect(r.pose(a).spin).toBeGreaterThan(.1);
  expect(r.pose(b).spin).toBeLessThan(-.1);
  r.order.set([b]);
  const v=r.pose(b).velocity;
  r.advance(50);
  expect(brake.state.get()).toBe("waiting");
  expect(r.pose(b).velocity).toEqual(v);
  r.view.dispose();
});

test("several dampers on moving endpoints dissipate energy independently of registration order",async()=>{
  const a=item("tow"),b=item("fin"),c=item("vessel");
  async function trial(reverse:boolean){
    const r=rig([a,b,c]),push=events<Impulse>();
    const at={x:.03,y:.026};
    const joints=[
      reverse?damper(b,a,{anchorA:at,resistance:2}):damper(a,b,{anchorB:at,resistance:2}),
      damper(a,b,{resistance:.1}),
      damper(b,c,{anchorA:{x:-.04,y:-.03},resistance:4})
    ];
    r.view.attach(impulse(a,push));
    for(const joint of reverse?joints.reverse():joints)r.view.attach(joint);
    await initialize();
    push.emit({x:.12,y:0});
    let energy=.12**2/(2*.2);
    for(let step=0;step<48;step++){
      r.turn();
      const bodies=[a,b,c].map(r.pose);
      const next=bodies.reduce((s,p)=>s+(p.mass*(p.velocity.x**2+p.velocity.y**2)+p.inertia*p.spin**2)/2,0);
      expect(next).toBeLessThanOrEqual(energy+1e-7);
      energy=next;
    }
    const result=[a,b,c].map(r.pose);
    expect(result[2]!.velocity.x).toBeGreaterThan(.01);
    expect(energy).toBeLessThan(.03);
    r.view.dispose();
    return result;
  }
  expect(await trial(false)).toEqual(await trial(true));
});

test("the link transmits drive reversal until cut, while the rail keeps resisting transverse impulses",async()=>{
  const drive=item("drive"),sample=item("sample"),tag=item("QC");
  async function run(cut:boolean,reverse:boolean){
    const r=rig([drive,sample,tag]);
    const pushes=events<Impulse>();
    r.view.attach(follow(drive,{frequency:1}));
    r.view.attach(impulse(sample,pushes));
    const roles=[rail(sample,{axis:"x"}),link(drive,sample)];
    const attached=(reverse?roles.slice().reverse():roles).map(recipe=>r.view.attach(recipe));
    const tow=attached[reverse?0:1]!;
    await initialize();
    r.positions.set(drive,box(180));
    r.host.invalidate();
    r.advance(48);
    const from=r.pose(sample);
    expect(from.velocity.x).toBeGreaterThan(.15);
    if(cut)tow.detach();
    r.positions.set(tag,box(600,80));
    r.positions.set(drive,box(0));
    r.host.invalidate();
    r.turn(0);
    expect(r.pose(sample)).toEqual(from);
    pushes.emit({x:0,y:.12});
    r.advance(96);
    const result=r.pose(sample);
    expect(result.center.y).toBeCloseTo(from.center.y,4);
    expect(result.velocity.y).toBeCloseTo(0,4);
    if(cut)expect(result.velocity.x).toBeCloseTo(from.velocity.x,4);
    r.view.dispose();
    expect(r.pending).toBe(0);
    return result.velocity.x;
  }
  const linked=await run(false,false);
  expect(linked).toBeLessThan(0);
  expect(await run(false,true)).toBeCloseTo(linked,5);
  expect(await run(true,false)).toBeGreaterThan(0);
});

test("an off-axis grip still turns a moving pivot after refit, and cutting it releases a spinning free body",async()=>{
  const a=item("vane"),b=item("tag"),r=rig([a,b]);
  const offset=value({x:0,y:0});
  const joint=r.view.attach(pivot(a,{offset,anchor:{x:-.05,y:0}}));
  r.view.attach(draggable(a));
  await initialize();
  r.settle();
  const center=r.pose(a).center;
  const grip=r.host.grab(a,{x:.08,y:0},{x:center.x+.08,y:center.y+.1})!;
  r.advance(6);
  r.positions.set(b,box(90,66));
  r.host.invalidate();
  offset.set({x:.04,y:0});
  r.advance(5);
  const before=r.pose(a);
  expect(Math.abs(before.spin)).toBeGreaterThan(.05);
  expect(before.angle).toBeGreaterThan(0);
  grip.release();
  joint.detach();
  r.turn(0);
  expect(r.pose(a)).toEqual(before);
  r.advance(4);
  expect(r.pose(a).velocity.x).toBeCloseTo(before.velocity.x,5);
  expect(r.pose(a).velocity.y).toBeCloseTo(before.velocity.y,5);
  expect(r.pose(a).spin).toBeCloseTo(before.spin,5);
  r.view.dispose();
});

test("attachment captures an already-turned body without realignment and survives endpoint return",async()=>{
  const a=item("a"),b=item("b"),r=rig([a,b]);
  r.view.attach(draggable(b));
  await initialize();
  const grip=r.host.grab(b,{x:.1,y:0},{x:r.pose(b).center.x+.1,y:.15})!;
  r.advance(25);
  grip.release();
  const delta=r.pose(b).angle-r.pose(a).angle;
  expect(Math.abs(delta)).toBeGreaterThan(.1);
  const joint=r.view.attach(link(b,a));
  r.advance(5);
  expect(r.pose(b).angle-r.pose(a).angle).toBeCloseTo(delta,3);
  r.order.set([b]);
  expect(joint.state.get()).toBe("waiting");
  r.advance(8);
  r.order.set([a,b]);
  expect(joint.state.get()).toBe("active");
  joint.detach();
  r.advance(5);
  expect(joint.state.get()).toBe("detached");
  r.view.dispose();
});

test.each(["pin","x","y"] as const)("a %s support captures the body's angle while preserving the world axes",async mode=>{
  const a=item("label");
  const r=rig([a]),pushes=events<Impulse>();
  r.view.attach(draggable(a));
  r.view.attach(impulse(a,pushes));
  await initialize();
  const origin=r.pose(a).center;
  const grip=r.host.grab(a,{x:.09,y:0},{x:origin.x+.075,y:origin.y+.1})!;
  r.advance(28);
  grip.release();
  const before=r.pose(a);
  expect(Math.abs(before.angle)).toBeGreaterThan(.25);
  r.view.attach(mode==="pin"?pin(a):rail(a,{axis:mode}));
  r.advance(36);
  const from=r.pose(a);
  expect(from.angle).toBeCloseTo(before.angle,3);
  pushes.emit({x:.05,y:-.05});
  r.advance(24);
  const after=r.pose(a);
  expect(after.angle).toBeCloseTo(before.angle,3);
  for(const axis of ["x","y"] as const){
    if(axis===mode)expect(after.velocity[axis]-from.velocity[axis]).toBeCloseTo(axis==="x"?.25:-.25,4);
    else expect(after.center[axis]).toBeCloseTo(origin[axis],4);
  }
  r.view.dispose();
});

test("a stop accepts momentum only on contact, transmitting it to the pin or recoiling when free",async()=>{
  const a=item("launch"),b=item("receive"),extra=item("spare");
  async function trial(mode:"pinned"|"removed"|"withdrawn"|"free"|"near"|"alternate"){
    const receiver=mode==="alternate"?extra:b;
    const r=rig([a,receiver]);
    const pushes=events<Impulse>();
    const offset=value({x:0,y:0});
    r.positions.set(receiver,box(230,mode==="near"?41:0));
    const brake=r.view.attach(pin(receiver,{offset}));
    r.view.attach(rail(a,{axis:"x"}));
    r.view.attach(solid(a));r.view.attach(solid(receiver));
    r.view.attach(impulse(a,pushes));
    await initialize();
    r.settle();
    if(mode==="free")brake.detach();
    if(mode==="removed")r.order.set([a]);
    pushes.emit({x:.2,y:0});
    r.advance(8);
    if(mode==="withdrawn")offset.set({x:0,y:-.15});
    r.advance(68);
    const start=r.pose(a), end=r.pose(receiver);
    r.view.dispose();
    return {lost:.2-start.mass*start.velocity.x, contact:start.normalImpulse.x, end};
  }
  const pinned=await trial("pinned");
  expect(pinned.lost).toBeGreaterThan(.18);
  expect(pinned.contact).toBeCloseTo(-pinned.lost,3);
  const support=pinned.end.normalImpulse.x-pinned.end.mass*pinned.end.velocity.x;
  expect(support).toBeCloseTo(pinned.lost,3);
  const free=await trial("free");
  expect(free.end.velocity.x).toBeGreaterThan(0);
  expect(free.end.mass*free.end.velocity.x).toBeCloseTo(free.lost,4);
  expect(free.end.normalImpulse.x).toBeCloseTo(free.lost,4);
  expect(free.end.normalTotal).toBeCloseTo(free.lost,4);
  expect((await trial("alternate")).lost).toBeCloseTo(pinned.lost,4);
  for(const clear of ["near","withdrawn","removed"] as const){
    const t=await trial(clear);
    expect(t.lost).toBeCloseTo(0,5);
    expect(t.contact).toBe(0);
  }
});

test("a hit before an attachment stays before it even when the paint comes later",async()=>{
  const a=item("shuttle"),b=item("stop"),drive=item("drive");
  const r=rig([a,b,drive]);
  const pushes=events<Impulse>();
  r.view.attach(impulse(a,pushes));
  r.view.attach(solid(a));
  r.view.attach(solid(b));
  r.view.attach(pin(b));
  await initialize();
  r.settle();
  const painted=r.view.frame.get().seconds;
  pushes.emit({x:.2,y:0});
  r.elapse(75);
  const tow=r.view.attach(link(drive,a));
  expect(r.view.frame.get().seconds).toBe(painted);
  r.turn(0);
  const contact=r.pose(a).lastContact!;
  expect(contact).toBeGreaterThan(painted);
  expect(contact).toBeLessThanOrEqual(tow.requestedAt);
  expect(tow.requestedAt).toBeCloseTo(painted+.075,8);
  r.view.dispose();
});

test("invalid supports fail at their input boundary and release installed and waiting relationships",async()=>{
  const a=item("a"),b=item("b");
  expect(()=>rail(a,{axis:"x",resistance:-1})).toThrow(RangeError);
  expect(()=>pivot(b,{anchor:{x:0,y:NaN}})).toThrow(RangeError);
  expect(()=>link(a,a)).toThrow();
  const r=rig([a,b]),offset=value({x:0,y:0});
  const pinning=r.view.attach(pin(a,{offset}));
  await initialize();
  r.advance(1);
  const tow=r.view.attach(link(a,b));
  offset.set({x:0,y:Infinity});
  expect(r.view.status.get()).toEqual({state:"failed",cause:expect.any(RangeError)});
  expect([pinning,tow].map(h=>h.state.get())).toEqual(["detached","detached"]);
  expect(r.pending).toBe(0);
});
