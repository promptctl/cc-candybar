import {box,rig,item,h} from "../helpers/motion";
import {airDrag,flow,pin,impulse,particles,solid,type Impulse} from "../../src/motion/behavior";
import {medium} from "../../src/motion/air";
import type {Grain,Launch,ParticleSample} from "../../src/motion/particles";
import {events,value} from "../../src/motion/inputs";
import {initialize} from "../../src/motion/rigid";

const zero={x:0,y:0}, origin={x:.49,y:.229};
const fiber={mass:.00000057,area:.000123,coefficient:1.2};
const grit={mass:.000023,area:.000009,coefficient:.85};
function shot(material:Grain=fiber,velocity={x:1.25,y:-1.12},offset=zero,hue=150):Launch{
  return {material,ink:{length:.015,width:.004,hue},velocity,offset};
}

function inspect(sample:ParticleSample){
  let mass=0,kinetic=0,px=0,py=0;
  const points:{x:number;y:number;vx:number;vy:number;hue:number}[]=[];
  sample.visit((x,y,vx,vy,{mass:m},{hue})=>{
    mass+=m;px+=m*vx;py+=m*vy;
    kinetic+=.5*m*(vx**2+vy**2);
    points.push({x,y,vx,vy,hue});
  });
  // [LAW:verifiable-goals] Recover active mass, momentum and energy from
  // individual trajectories. A net impulse of zero can still cost work.
  const {launched,departed,gravityImpulse,airImpulse,solidImpulse,work}=sample;
  expect(points.length).toBe(sample.count);
  expect(sample.count+departed.count).toBe(launched.count);
  expect(mass+departed.mass).toBeCloseTo(launched.mass,11);
  expect(px+departed.momentum.x+solidImpulse.x).toBeCloseTo(launched.momentum.x+airImpulse.x,11);
  expect(py+departed.momentum.y+solidImpulse.y).toBeCloseTo(launched.momentum.y+airImpulse.y+gravityImpulse,11);
  expect(kinetic+departed.kinetic).toBeCloseTo(launched.kinetic+work.gravity+work.air+work.contact,11);
  return points;
}

test("one occurrence snapshots both materials and only physical properties decide which mark drifts",async()=>{
  async function pair(first:Grain,second:Grain,chunk:number){
    const r=rig([]),air=medium(),bursts=events<readonly Launch[]>();
    r.view.attach(particles(origin,{air,bursts}));
    await initialize();
    const read=()=>r.view.frame.get().air(air)!;
    const speed={x:1.2,y:-.9};
    expect(()=>bursts.emit([shot(),shot({...grit,mass:0})])).toThrow(RangeError);
    bursts.emit([shot(first,speed),shot(second,speed,zero,33)]);
    speed.x=200;
    r.host.invalidate();
    const atLaunch=read();
    expect(atLaunch.particles.launched.count).toBe(2);
    r.host.invalidate();
    r.fail(true);
    r.advance(4);
    expect(read().particles.launched.count).toBe(2);
    r.fail(false);
    for(let i=4;i<28;i+=chunk)r.turn(chunk*h);
    const sample=read();
    const pair=inspect(sample.particles);
    expect(sample.delivered.x).toBeCloseTo(sample.particles.airImpulse.x,11);
    expect(sample.delivered.y).toBeCloseTo(sample.particles.airImpulse.y,11);
    expect(inspect(atLaunch.particles).map(p=>p.vx)).toEqual([1.2,1.2]);
    r.view.dispose();
    return pair;
  }
  const normal=await pair(fiber,grit,4);
  const swapped=await pair(grit,fiber,8);
  expect(normal[0]!.vx).toBeLessThan(normal[1]!.vx-.5);
  expect(normal.map(p=>p.hue)).toEqual(swapped.map(p=>p.hue));
  for(const axis of ["x","y","vx","vy"] as const){
    expect(normal[0]![axis]).toBeCloseTo(swapped[1]![axis],10);
    expect(normal[1]![axis]).toBeCloseTo(swapped[0]![axis],10);
  }
  const heavier=await pair(fiber,{...fiber,mass:fiber.mass*5},4);
  const smaller=await pair(fiber,{...fiber,area:fiber.area/5},4);
  for(const result of [heavier,smaller])expect(result[1]!.vx).toBeGreaterThan(result[0]!.vx+.1);
});

test("a changing vane redirects existing fibers and loaded air feeds back on a separate, noncontact plate",async()=>{
  async function run(count:number,move=false){
    const plate=item("plate"),air=medium(),r=rig([plate]),bursts=events<readonly Launch[]>();
    const offset=value(zero);
    r.positions.set(plate,{x:265,y:31,width:100,height:35});
    r.view.attach(particles(origin,{air,bursts}));
    r.view.attach(airDrag(plate,air));
    r.view.attach(pin(plate,{offset}));
    r.view.attach(flow(air,{x:.49,y:.23},{force:{x:.048,y:-.096}}));
    await initialize();
    const read=()=>r.view.frame.get().air(air)!;
    r.advance(130);
    if(count)bursts.emit(Array.from({length:count},(_,i)=>shot(fiber,{x:.68+.86*i/count,y:-1.12},{x:(i/count-.5)*.08,y:0})));
    let received=0;
    for(let i=0;i<72;i++){
      if(i===24 && move)offset.set({x:.06,y:.06});
      const before=read();
      r.advance(1);
      received+=r.pose(plate).airLoad.force.y/240;
      expect(read().delivered.y-before.delivered.y).toBeCloseTo(r.pose(plate).airLoad.force.y/240+read().particles.airImpulse.y-before.particles.airImpulse.y,10);
    }
    const field=read(),points=inspect(field.particles);
    expect(field.input.y).toBeCloseTo(-.096*202/240,10);
    expect(field.momentum.y+field.exported.y+field.delivered.y).toBeCloseTo(field.input.y,10);
    expect(field.particles.collected).toBe(0);
    r.view.dispose();
    return {received,field,points};
  }
  const empty=await run(0),loaded=await run(200);
  expect(Math.abs(loaded.field.particles.airImpulse.y)).toBeGreaterThan(.0001);
  expect(Math.abs(loaded.received-empty.received)).toBeGreaterThan(1e-6);
  expect(Math.abs(loaded.field.sourceWork-empty.field.sourceWork)).toBeGreaterThan(.00001);
  const steady=await run(2),moving=await run(2,true);
  expect(moving.points[0]!.x).toBeGreaterThan(steady.points[0]!.x+.005);
});

test("a launched population survives removal of its moving source and cannot replay after reattachment",async()=>{
  const nozzle=item("nozzle"),r=rig([nozzle]),air=medium();
  const bursts=events<readonly Launch[]>(),push=events<Impulse>();
  r.positions.set(nozzle,box(70,42));
  r.view.attach(impulse(nozzle,push));
  const inlet=r.view.attach(particles(nozzle,{air,bursts}));
  await initialize();
  push.emit({x:.1,y:0});
  r.elapse(h*3);
  bursts.emit([shot(grit,zero)]);
  bursts.emit([shot(grit,zero)]);
  r.host.invalidate();
  const initial=r.view.frame.get().air(air)!.particles;
  const points=inspect(initial);
  expect(points).toHaveLength(2);
  expect(points[0]!.x).toBeCloseTo(r.pose(nozzle).center.x,6);
  expect(points[0]!.x).toBeGreaterThan(140/480+.005);
  expect(points[0]!.vx).toBeCloseTo(.5,6);
  r.order.set([]);
  expect(bursts.emit([shot()])).toBe(0);
  r.advance(8);
  expect(r.view.frame.get().air(air)!.particles.count).toBe(2);
  r.order.set([nozzle]);
  expect(inlet.state.get()).toBe("active");
  expect(r.view.frame.get().air(air)!.particles.launched.count).toBe(2);
  expect(r.pose(nozzle).velocity.x).toBeCloseTo(.5,6);
  inlet.detach();
  r.order.set([]);
  r.settle(4);
  expect(r.view.frame.get().air(air)).toBeUndefined();
  expect(bursts.emit([shot()])).toBe(0);
  r.view.dispose();
});

test("first crossing collects even a fast grain, gives the solid recoil and respects a nearer open edge",async()=>{
  async function fire(edge:number){
    const plate=item("collector"),r=rig([plate]),air=medium(),bursts=events<readonly Launch[]>();
    r.positions.set(plate,{x:115.2,y:40,width:.3,height:80});
    r.resize({x:edge,y:.36});
    r.view.attach(solid(plate));
    r.view.attach(particles({x:.235,y:.14},{air,bursts}));
    await initialize();
    const stock={...grit,mass:.0008,coefficient:0};
    bursts.emit([shot(stock,{x:3,y:0})]);
    r.advance(1);
    const sample=r.view.frame.get().air(air)!.particles;
    expect(inspect(sample)).toHaveLength(0);
    const pose=r.pose(plate);
    expect(pose.velocity.x*pose.mass).toBeCloseTo(sample.solidImpulse.x,7);
    expect(pose.lastContact).toBeUndefined();
    r.view.dispose();
    return {pose,sample};
  }
  const caught=await fire(.25),lost=await fire(.238);
  expect(caught.sample.collected).toBe(1);
  expect(caught.pose.velocity.x).toBeGreaterThan(.01);
  expect(caught.pose.spin).toBeGreaterThan(.01);
  expect(caught.sample.work.contact).toBeLessThan(0);
  expect(lost.sample.collected).toBe(0);
  expect(lost.pose.velocity.x).toBe(0);
  expect(lost.sample.gravityImpulse).toBeCloseTo(.0008*9.81*.003/3,11);
  expect(caught.sample.gravityImpulse).toBeCloseTo(.0008*9.81*.005/3,8);
});

test("the exact edge crops within a cell, and repeated short bursts return to rest without growth",async()=>{
  const air=medium(),bursts=events<readonly Launch[]>(),r=rig([]);
  r.resize({x:.519,y:.36});
  const read=()=>r.view.frame.get().air(air)!.particles;
  r.view.attach(particles({x:.51,y:.15},{air,bursts}));
  await initialize();
  bursts.emit([shot(grit,{x:1,y:0}),shot(grit,{x:-1,y:0})]);
  r.resize({x:.505,y:.36});
  expect(inspect(read())).toHaveLength(0);
  expect(read().launched.momentum.x).toBe(0);
  expect(read().departed.kinetic).toBeCloseTo(grit.mass,10);
  bursts.emit([shot()]);
  r.host.invalidate();
  expect(read().departed.count).toBe(3);
  expect(read().lastOutside).toBe(1);
  r.resize({x:1.2,y:.36});
  const batch=Array.from({length:72},()=>shot(grit));
  for(let i=1;i<=3;i++){
    bursts.emit(batch);
    expect(r.pending).toBe(1);
    r.advance(2);
    expect(inspect(read())).toHaveLength(72);
    expect(read().lastOutside).toBe(0);
    r.settle(4);
    expect(read().count).toBe(0);
    expect(read().departed.count).toBe(3+72*i);
    inspect(read());
  }
  r.view.dispose();
  expect(bursts.emit(batch)).toBe(0);
  expect(r.pending).toBe(0);
});

test("a command group dates fan and burst together despite an intervening clock tick",async()=>{
  const air=medium(),r=rig([]),bursts=events<readonly Launch[]>();
  r.view.attach(particles(origin,{air,bursts}));
  await initialize();
  r.settle();
  r.view.batch(()=>{
    r.view.attach(flow(air,origin,{force:{x:.012,y:0}}));
    r.elapse(4*h);
    r.view.batch(()=>bursts.emit([shot(grit,zero)]));
  });
  r.host.invalidate();
  const field=r.view.frame.get().air(air)!;
  expect(field.input.x).toBeCloseTo(.012*4/240,11);
  expect(field.particles.gravityImpulse).toBeCloseTo(grit.mass*9.81*4/240,11);
  r.view.dispose();
});

test("gas, gravity and tracer only exchange until the first exit",async()=>{
  const air=medium(),r=rig([]),bursts=events<readonly Launch[]>();
  r.resize({x:origin.x+.002,y:.36});
  r.view.attach(particles(origin,{air,bursts}));
  await initialize();
  bursts.emit([shot(grit,{x:2,y:0})]);
  r.advance(1);
  const field=r.view.frame.get().air(air)!,sample=field.particles;
  expect(inspect(sample)).toHaveLength(0);
  const drag=.5*1.2*grit.coefficient*grit.area*4;
  expect(sample.airImpulse.x).toBeCloseTo(-drag*.001,12);
  expect(field.momentum.x).toBeCloseTo(drag*.001,12);
  expect(field.sourceWork).toBe(0);
  r.view.dispose();
});
