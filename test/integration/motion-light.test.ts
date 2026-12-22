import {action,control,events,value} from "../../src/motion/inputs";
import {surface,light,impulse,liquid,follow,draggable,type Impulse} from "../../src/motion/behavior";
import {AttachmentConflict} from "../../src/motion/view";
import {initialize} from "../../src/motion/rigid";
import {box,h,item,rig} from "../helpers/motion";

const beam={depth:.12,offset:{x:.1,y:-.2},aim:{x:0,y:.3},candela:2.8,color:0xfff0ce};

test("a lamp, a finish and a second source edit a sleeping picture without waking its solver",async()=>{
 const c=item("receiver"),r=rig([c]);
 const optics=value({depth:.02,roughness:.2});
 const paint=r.view.attach(surface(c,optics));
 expect(()=>r.view.attach(surface(c,{}))).toThrow(AttachmentConflict);
 await initialize();
 r.settle();
 const at=r.view.frame.get().seconds;
 const first=value(beam);
 const lamp=r.view.attach(light(c,first));
 const second=r.view.attach(light({x:.3,y:.16},beam));
 first.set({...beam,candela:5});
 optics.set({depth:.1,roughness:.6});
 expect(r.pending).toBe(1);
 r.turn(40);
 expect(r.pending).toBe(0);
 expect(r.accepted!.lights).toHaveLength(2);
 expect(r.accepted!.lights[0]!.candela).toBe(5);
 expect(r.accepted!.lights[1]!.at.x).toBeCloseTo(.4);
 expect(r.accepted!.drawings.get(c)!.finish.depth).toBe(.1);
 second.detach();
 paint.detach();
 r.turn();
 expect(r.accepted!.lights).toHaveLength(1);
 expect(r.accepted!.drawings.get(c)!.finish.depth).toBe(0);
 lamp.detach();
 r.turn();
 expect(r.accepted!.lights).toEqual([]);
 first.set(beam);
 optics.set({depth:.2,roughness:.5});
 expect(r.pending).toBe(0);
 expect(r.view.frame.get().seconds).toBe(at);
 r.view.dispose();
});

test("the body, liquid and live action keep the same history under different lighting",async()=>{
 const command=action(()=>{}),reading=value({label:"Meter 42%",action:command});
 const c=control(reading),push=events<Impulse>(),settings=value(beam);
 const a=rig([c]),b=rig([c]);
 for(const r of [a,b]){
   r.view.attach(follow(c));
   r.view.attach(liquid(c,{fill:.42}));
   r.view.attach(impulse(c,push));
 }
 a.view.attach(light(c,settings));
 await initialize();
 a.settle();b.settle();
 push.emit({x:.085,y:0});
 for(let i=0;i<12;i++){
   if(i===4){
     for(const r of [a,b])r.positions.set(c,box(125));
     reading.set({label:"Meter 42% · flowing",action:command});
   }
   const offset={x:.02*i,y:-.2};
   settings.set({...beam,candela:i+1,offset});
   a.turn(4*h);b.turn(4*h);
   const current=a.pose(c);
   expect(current).toEqual(b.pose(c));
   expect(current.liquid!.breadth).toBeCloseTo(.004);
   expect(a.accepted!.lights[0]!.at.x).toBeCloseTo(current.center.x+offset.x,6);
   expect(a.accepted!.drawings.get(c)!.content.action).toBe(command);
 }
 expect(Math.abs(a.pose(c).velocity.x)).toBeGreaterThan(.01);
 a.view.dispose();b.view.dispose();
});

test("a light follows a visible admission, stays dark during retirement and recovers from a failed copy at rest",async()=>{
 const c=item("source"),r=rig([]),settings=value(beam);
 const attached=r.view.attach(light(c,settings));
 r.view.attach(surface(c,{albedo:0xcccccc}));
 await initialize();
 r.settle();
 expect(attached.state.get()).toBe("waiting");
 r.order.set([c]);r.settle();
 const last=r.accepted;
 expect(last!.lights).toHaveLength(1);
 r.fail(true);
 settings.set({...beam,candela:1});
 r.turn();r.turn();
 expect(r.accepted).toBe(last);
 expect(r.pending).toBe(0);
 expect(r.view.status.get().state).toBe("stale");
 r.fail(false);
 settings.set({...beam,candela:3});
 r.turn();
 expect(r.accepted!.lights[0]!.candela).toBe(3);
 r.order.set([]);
 expect(r.accepted!.lights).toEqual([]);
 expect(r.accepted!.drawings.get(c)!.finish.albedo).toBe(0xcccccc);
 expect(attached.state.get()).toBe("waiting");
 r.order.set([c]);
 expect(r.accepted!.lights[0]!.candela).toBe(3);
 r.view.dispose();
 expect(r.pending).toBe(0);
});

test("a rejected input preserves the last accepted lamp, action, active grip and moving water",async()=>{
 const send=action(()=>{}),inspect=action(()=>{}),label=value({label:"A17",action:send});
 const c=control(label),r=rig([c]),settings=value(beam),coating=value({roughness:.4});
 const amount=value(.42);
 r.view.attach(liquid(c,{fill:amount}));
 r.view.attach(draggable(c));
 r.view.attach(surface(c,coating));
 r.view.attach(light(c,settings));
 await initialize(); r.settle();
 const from=r.pose(c).center;
 const hand=r.host.grab(c,{x:0,y:0},from)!;
 settings.set({...beam,candela:-1});
 r.turn();
 expect(r.view.status.get()).toMatchObject({state:"current",rejected:[{kind:"light",cause:expect.any(RangeError)}]});
 expect(r.accepted!.lights[0]!.candela).toBe(beam.candela);
 coating.set({roughness:NaN});
 label.set({label:"A17 · 64%",action:inspect});
 amount.set(.64);
 hand.move({...from,x:from.x+.08});
 r.advance(16);
 expect(r.view.status.get()).toMatchObject({state:"current",rejected:[{kind:"surface"},{kind:"light"}]});
 expect(r.pose(c).center.x).toBeGreaterThan(from.x+.01);
 expect(r.pose(c).liquid!.fill).toBe(.64);
 expect(r.accepted!.drawings.get(c)!.content.action).toBe(inspect);
 expect(r.accepted!.drawings.get(c)!.finish.roughness).toBe(.4);
 settings.set(beam);
 coating.set({roughness:.5});
 r.turn();
 expect(r.view.status.get()).toMatchObject({state:"current",rejected:[]});
 expect(r.accepted!.drawings.get(c)!.finish.roughness).toBe(.5);
 hand.release();
 r.view.dispose();
});

test("an attached spotlight turns both its emitting point and its aim with the carrier",async()=>{
 const c=item("carrier"),r=rig([c]);
 r.view.attach(draggable(c));
 r.view.attach(light(c,beam));
 await initialize(); r.settle();
 const from=r.pose(c).center;
 const hand=r.host.grab(c,{x:.08,y:0},{x:from.x+.08,y:from.y})!;
 hand.move({x:from.x+.08,y:from.y-.09});
 r.advance(16);
 const {center,angle}=r.pose(c);
 expect(Math.abs(angle)).toBeGreaterThan(.02);
 const {at,aim}=r.accepted!.lights[0]!;
 expect(at.x-center.x).toBeCloseTo(.1*Math.cos(angle)+.2*Math.sin(angle),7);
 expect(at.y-center.y).toBeCloseTo(.1*Math.sin(angle)-.2*Math.cos(angle),7);
 expect(aim.x).toBeCloseTo(-.3*Math.sin(angle),7);
 expect(aim.y).toBeCloseTo(.3*Math.cos(angle),7);
 hand.release();
 r.view.dispose();
});

test("a throwing selector can recover from its first reading and report a later rejection at rest",async()=>{
 const c=item("test"),r=rig([c]),input=value(-1);
 const cause=Error("unknown lamp");
 const lamp=r.view.attach(light(c,{get:()=>{
    if (input.get()<0)throw cause;
    return beam;
 },subscribe:input.subscribe}));
 await initialize();r.settle();
 expect(r.view.status.get()).toMatchObject({state:"current",rejected:[{kind:"light",cause}]});
 expect(r.accepted!.lights).toHaveLength(0);
 const time=r.view.frame.get().seconds;
 input.set(1);r.turn();
 expect(r.accepted!.lights).toHaveLength(1);
 expect(r.view.status.get()).toMatchObject({state:"current",rejected:[]});
 input.set(-1);r.turn();
 expect(r.accepted!.lights).toHaveLength(1);
 expect(r.view.status.get()).toMatchObject({state:"current",rejected:[{kind:"light",cause}]});
 lamp.detach();r.turn();
 expect(r.view.status.get()).toMatchObject({state:"current",rejected:[]});
 expect(r.view.frame.get().seconds).toBe(time);
 expect(r.pending).toBe(0);
 r.view.dispose();
});

test("a hidden carrier keeps its body while withdrawing its light and its visible surface",async()=>{
 const c=item("carrier"),r=rig([c]);
 const handle=r.view.attach(light(c,beam));
 await initialize();r.settle();
 r.positions.set(c,undefined);
 r.host.invalidate();
 expect(r.pose(c).presence).toBe("hidden");
 expect(r.accepted!.lights).toEqual([]);
 expect(r.accepted!.drawings.has(c)).toBe(false);
 expect(handle.state.get()).toBe("active");
 r.positions.set(c,box(0));
 r.host.invalidate();
 expect(r.accepted!.lights).toHaveLength(1);
 r.view.dispose();
});

test("invalid optical properties are rejected before installation",()=>{
 expect(()=>surface(item("jar"),{roughness:NaN})).toThrow(RangeError);
 expect(()=>light({x:0,y:0},{...beam,candela:-1})).toThrow(RangeError);
});
