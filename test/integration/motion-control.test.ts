import {runInAction} from "mobx";
import {control, action, events, value, type Control} from "../../src/motion/inputs";
import {mount} from "../../src/motion/view";
import {slot, type Box} from "../../src/motion/geometry";
import {draggable, follow, impulse, solid, type Impulse} from "../../src/motion/behavior";
import type {Interaction, LayoutHost, Picture} from "../../src/motion/host";
import {initialize} from "../../src/motion/rigid";

const item = (label:string)=>control({label,action:action(()=>{})},{mass:0.2});
const box=(x:number,y=0):Box=>({x,y,width:140,height:38});
const h=1000/240;

// [LAW:effects-at-boundaries] The host commits real boxes and confirms
// presentation independently. The clock only moves on a dated input or turn.
function rig(initial:readonly Control[]){
  const order=value(initial);
  const positions=new Map<Control,Box|undefined>();
  let time=0,id=0,accepted:Picture|undefined,failed=false,draws=0;
  const jobs=new Map<number,()=>void>();
  const post=(fn:()=>void)=>{ jobs.set(++id,fn); return id; };
  const cancel=(job:number)=>{ jobs.delete(job); };
  let ui:Interaction;
  const host:LayoutHost={
    clock:{
      document:{visibilityState:"visible"}, performance:{now:()=>time},
      requestAnimationFrame:post, setTimeout:post, cancelAnimationFrame:cancel,clearTimeout:cancel
    },
    connect(input) {
      ui=input;
      return {
        fit(entries){
          const slots=new Map(entries.map(({control:c},i)=>{
            const target=positions.has(c)?positions.get(c):box(i*155);
            return [c,target?slot([target],[]):undefined] as const;
          }));
          return {slots,validUntil:Infinity,owns:()=>false};
        },
        present(picture){
          draws++;
          if(failed) throw Error("No display");
          accepted=picture;
        },
        cancel(){},dispose(){}
      };
    }
  };
  const view=mount(host,order);
  function turn(elapsed=h) {
    time+=elapsed;
    const due=Array.from(jobs.values());
    jobs.clear();
    for(const tick of due) tick();
  }
  function settle(){
    // Bound one physical run in simulation time.
    for(let i=0;i<120 && jobs.size;i++)turn(1000/60);
    expect(jobs.size).toBe(0);
  }
  return {view,order,positions,turn,settle,
    pose:(c:Control)=>view.frame.get().pose(c)!,
    get accepted(){return accepted;},
    get pending(){return jobs.size;},
    get draws(){return draws;},
    get host(){return ui;},
    elapse(ms:number){time+=ms;},
    fail(value:boolean){failed=value;}
  };
}

test("two equal occurrences cross a transaction and a detach once per active listener",async()=>{
  const c=item("sample"),e=events<Impulse>();
  const a=rig([c]),b=rig([c]);
  const listener=a.view.attach(impulse(c,e));
  b.view.attach(impulse(c,e));
  await initialize();
  expect(listener.state.get()).toBe("active");
  const push={x:0.06,y:0};
  runInAction(()=>{e.emit(push);e.emit(push);listener.detach();e.emit(push);});
  push.x=0;
  a.turn();b.turn();
  expect(a.pose(c).velocity.x).toBeCloseTo(0.6,5);
  expect(b.pose(c).velocity.x).toBeCloseTo(0.9,5);
  const prior=a.view.frame.get();
  const off=a.view.frame.subscribe(()=>{a.view.frame.get();});
  expect(a.view.frame.get()).toBe(prior);
  a.turn();off();
  expect(a.pose(c).velocity.x).toBeCloseTo(0.6,5);
  expect(listener.state.get()).toBe("detached");
  a.view.dispose();b.view.dispose();
});

test("the same dated push after three intervals and a refit have the same result across paint cadences",async()=>{
  const c=item("sample"),other=item("other");
  async function run(paints:number[]){
    const r=rig([c,other]),e=events<Impulse>();
    r.view.attach(impulse(c,e));
    await initialize();
    const start=r.pose(c).center.x;
    r.elapse(3*h);e.emit({x:0.03,y:0});r.turn(h);
    expect(r.pose(c).center.x-start).toBeCloseTo(0.15*h/1000,6);
    r.view.attach(follow(c));
    r.order.set([other,c]);
    for(const ms of paints)r.turn(ms);
    const result=r.pose(c);
    r.view.dispose();
    return result;
  }
  const single=await run([8*h]), split=await run([h/2,3*h,4.5*h]);
  expect(single.center.x).toBeGreaterThan(0.16);
  expect(single.center.x).toBeCloseTo(split.center.x,6);
  expect(single.velocity.x).toBeCloseTo(split.velocity.x,6);
});

test("the first slot activates, clipping retains motion, return preserves a body until the bounded exit ends",async()=>{
  const c=item("sample"),e=events<Impulse>();
  const r=rig([c]);
  r.positions.set(c,undefined);
  const handle=r.view.attach(impulse(c,e));
  await initialize();
  expect(handle.state.get()).toBe("waiting");
  e.emit({x:0.1,y:0});
  r.positions.delete(c);r.host.invalidate();
  expect(r.pose(c).velocity.x).toBe(0);
  e.emit({x:0.1,y:0});r.turn(h);
  r.positions.set(c,undefined);r.host.invalidate();
  expect(r.pose(c).visible).toBe(false);
  expect(handle.state.get()).toBe("active");
  r.positions.delete(c);r.host.invalidate();
  r.order.set([]);
  expect(handle.state.get()).toBe("waiting");
  expect(r.pose(c).exiting).toBe(true);
  e.emit({x:1,y:0});r.turn(80);
  r.order.set([c]);
  expect(r.pose(c).velocity.x).toBeCloseTo(.5);
  r.order.set([]);r.turn(100);r.order.set([]);r.turn(90);
  expect(r.pose(c)).toBeUndefined();
  r.order.set([c]);
  expect(r.pose(c).velocity.x).toBe(0);
  r.view.dispose();
});

test("the corner grip turns while following, preserves spin on release and returns to the refitted support",async()=>{
  const c=item("sample"),r=rig([c]);
  r.view.attach(draggable(c));r.view.attach(follow(c));
  await initialize();
  const grip=r.host.grab(c,{x:.09,y:0},{x:.24,y:.15})!;
  r.turn(h*4);
  const spin=r.pose(c).spin;
  expect(spin).toBeGreaterThan(0);
  r.positions.set(c,box(145));r.host.invalidate();
  grip.release();r.turn(0);
  expect(r.pose(c).spin).toBeCloseTo(spin,5);
  r.settle();
  expect(r.pose(c).center.x*480).toBeCloseTo(215,0);
  expect(r.pose(c).angle).toBeCloseTo(0,2);
  r.host.invalidate();
  expect(r.pending).toBe(0);
  r.elapse(9000);
  r.positions.set(c,box(0));r.host.invalidate();
  expect(r.pending).toBe(1);
  expect(r.pose(c).center.x*480).toBeCloseTo(215,0);
  r.view.dispose();
  expect(r.pending).toBe(0);
});

test("only explicit solids transfer momentum at UI scale, including after a packed swap",async()=>{
  const left=item("left"),right=item("right");
  async function trial(offset:number,contact:boolean,missing=false){
    const r=rig([left,right]);
    r.view.attach(follow(left));r.view.attach(follow(right));
    await initialize();
    r.order.set([right,left]);r.settle();
    expect(r.pose(left).center.x).toBeCloseTo(225/480,3);
    r.positions.set(left,box(155,offset));r.host.invalidate();r.settle();
    if(contact){r.view.attach(solid(left));if(!missing)r.view.attach(solid(right));}
    const e=events<Impulse>();
    r.view.attach(impulse(right,e));
    e.emit({x:0.3,y:0});
    r.turn(12*h);
    const response=r.pose(left).velocity.x;
    r.view.dispose();
    return response;
  }
  expect(await trial(0,true)).toBeGreaterThan(.1);
  expect(await trial(41,true)).toBeCloseTo(0,2);
  expect(await trial(0,false)).toBeCloseTo(0,2);
  expect(await trial(0,true,true)).toBeCloseTo(0,2);
});

test("a failed presentation retains accepted geometry and attempts one recovery while still",async()=>{
  const c=item("sample"),r=rig([c]);
  await initialize();r.settle();
  const picture=r.accepted;
  r.fail(true);r.host.invalidate();
  const rejected=r.draws;
  expect(r.view.status.get().state).toBe("stale");
  expect(r.accepted).toBe(picture);
  r.turn();
  expect(r.draws).toBe(rejected+1);
  expect(r.pending).toBe(0);
  r.fail(false);r.host.invalidate();
  expect(r.view.status.get().state).toBe("current");
  const restored=r.accepted;
  r.order.set([c,c]);
  expect(r.view.status.get().state).toBe("stale");
  expect(r.accepted).toBe(restored);
  r.view.dispose();
  expect(r.pending).toBe(0);
});

test("disposal during startup and pending work ends subscriptions and frames",async()=>{
  const c=item("sample"),r=rig([c]);
  const handle=r.view.attach(follow(c));
  r.view.dispose();r.view.dispose();
  await initialize();
  expect(r.draws).toBe(0);
  expect(handle.state.get()).toBe("detached");
  expect(r.view.status.get().state).toBe("disposed");
  const e=events<Impulse>();
  const second=rig([c]);
  const link=second.view.attach(impulse(c,e));
  await initialize();
  let ending=0;
  link.state.subscribe(()=>ending++);
  e.emit({x:1,y:0});
  second.view.dispose();
  expect(ending).toBe(1);
  expect(second.pending).toBe(0);
  expect(()=>e.emit({x:NaN,y:0})).not.toThrow();
});
