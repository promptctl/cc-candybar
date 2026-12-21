import {observable,runInAction} from "mobx";
import {fromMobx} from "../../src/motion/mobx";
import {control, action, events, value, type Control} from "../../src/motion/inputs";
import {mount} from "../../src/motion/view";
import {slot, type Box} from "../../src/motion/geometry";
import {draggable, follow, impulse, solid, type Impulse} from "../../src/motion/behavior";
import type {Interaction, LayoutHost, Picture} from "../../src/motion/host";
import {stepSeconds} from "../../src/motion/time";
import {initialize} from "../../src/motion/rigid";

const item = (label:string)=>control({label,action:action(()=>{})},{mass:0.2});
const box=(x:number,y=0):Box=>({x,y,width:140,height:38});
const h=1000*stepSeconds;

// [LAW:effects-at-boundaries] The host commits real boxes and confirms
// presentation independently. The clock only moves on a dated input or turn.
function rig(initial:readonly Control[]){
  const order=value(initial);
  const positions=new Map<Control,Box|undefined>();
  let time=0,id=0,accepted:Picture|undefined,failed=false,draws=0;
  const jobs=new Map<number,()=>void>();
  const document=Object.assign(new EventTarget(),{visibilityState:"visible" as "visible"|"hidden"});
  let validUntil=Infinity;
  const timers=new Map<number,number>();
  const post=(fn:()=>void)=>{ jobs.set(++id,fn); return id; };
  const cancel=(job:number)=>{ jobs.delete(job);timers.delete(job); };
  let ui:Interaction;
  const host:LayoutHost={
    clock:{
      document, performance:{now:()=>time},
      requestAnimationFrame:post, setTimeout:(run,ms)=>{
        const job=post(run);
        timers.set(job,time+ms);
        return job;
      }, cancelAnimationFrame:cancel,clearTimeout:cancel
    },
    connect(input) {
      ui=input;
      return {
        fit(entries){
          const slots=new Map(entries.map(({control:c},i)=>{
            const target=positions.has(c)?positions.get(c):box(i*155);
            return [c,target?slot([{...target,text:c.content.get().label}]):undefined] as const;
          }));
          return {slots,validUntil,owns:()=>false};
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
    for (const [job,tick] of [...jobs])if((timers.get(job)??0)<=time){
      cancel(job);
      tick();
    }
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
    get nextTimer(){return [...timers.values()][0];},
    document,
    deadline(seconds:number){validUntil=seconds;},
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
  const counts=runInAction(()=>{
    const a=e.emit(push),b=e.emit(push);
    listener.detach();
    return [a,b,e.emit(push)];
  });
  expect(counts).toEqual([2,2,1]);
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
  expect(r.pose(c).presence).toBe("hidden");
  expect(handle.state.get()).toBe("active");
  r.positions.delete(c);r.host.invalidate();
  r.order.set([]);
  expect(handle.state.get()).toBe("waiting");
  expect(r.pose(c).presence).toBe("exiting");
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
  const reading=r.view.frame.get();
  r.fail(true);r.host.invalidate();
  const rejected=r.draws;
  expect(r.view.status.get().state).toBe("stale");
  expect(r.accepted).toBe(picture);
  expect(r.view.frame.get()).toBe(reading);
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

test("an observer can change membership on activation or readiness and read a complete frame",async()=>{
  const c=item("sample");
  const r=rig([c]);
  let onActivation:boolean|undefined, onReady:boolean|undefined;
  const spring=r.view.attach(follow(c));
  spring.state.subscribe(()=>{
    if(spring.state.get()==="active") onActivation=r.pose(c)?.presence==="visible";
  });
  r.view.status.subscribe(()=>{
    if(r.view.status.get().state==="current"){
      onReady=r.pose(c)?.presence==="visible";
      r.order.set([]);
    }
  });
  await initialize();
  expect(onActivation).toBe(true);
  expect(onReady).toBe(true);
  expect(spring.state.get()).toBe("waiting");
  expect(r.accepted!.drawings.get(c)!.pose.presence).toBe("exiting");
  expect(r.pose(c).presence).toBe("exiting");
  r.view.dispose();
});

test("a failing selector revokes the display and can recover to the same value including on a first fit",async()=>{
  const reading=observable({bad:true});
  const valid={label:"A17",action:action(()=>{})};
  const cause=Error("No reading");
  const c=control(fromMobx(()=>{
    if(reading.bad) throw cause;
    return valid;
  }));
  const r=rig([c]);
  await initialize();
  expect(r.view.status.get()).toMatchObject({state:"stale",cause});
  r.turn();
  runInAction(()=>{reading.bad=false;});
  expect(r.view.status.get().state).toBe("current");
  const known=r.accepted;
  runInAction(()=>{reading.bad=true;});
  expect(r.view.status.get()).toMatchObject({state:"stale",cause});
  expect(r.accepted).toBe(known);
  runInAction(()=>{reading.bad=false;});
  expect(r.view.status.get().state).toBe("current");
  expect(r.accepted!.drawings.get(c)?.content).toBe(valid);
  r.view.dispose();
});

test("the same deadline survives a visibility change and a cancelled timer never repaints",async()=>{
  const c=item("A17"),r=rig([c]);
  r.deadline(1);
  await initialize();
  r.turn(90);r.turn(90);
  expect(r.nextTimer).toBe(1000);
  const before=r.draws;
  r.elapse(120);
  r.document.visibilityState="hidden";
  r.document.dispatchEvent(new Event("visibilitychange"));
  expect(r.nextTimer).toBe(1000);
  r.turn(699);
  expect(r.draws).toBe(before);
  r.deadline(Infinity);
  r.turn(1);
  expect(r.draws).toBe(before+1);
  expect(r.pending).toBe(0);
  r.view.dispose();
  r.document.dispatchEvent(new Event("visibilitychange"));
  expect(r.pending).toBe(0);
});

test("a hidden solid keeps its motion but loses contact until its spans return",async()=>{
  const a=item("driver"),b=item("receiver");
  async function transfer(restore:boolean) {
    const r=rig([a,b]),e=events<Impulse>();
    r.view.attach(solid(a));r.view.attach(solid(b));
    r.view.attach(impulse(a,e));
    const coast=r.view.attach(impulse(b,e));
    await initialize();
    e.emit({x:0.02,y:0});coast.detach();r.turn();
    r.positions.set(b,undefined);r.host.invalidate();
    if(restore){r.positions.delete(b);r.host.invalidate();}
    e.emit({x:.3,y:0});r.turn(12*h);
    const speed=r.pose(b).velocity.x;
    r.view.dispose();
    return speed;
  }
  expect(await transfer(false)).toBeCloseTo(.1,5);
  expect(await transfer(true)).toBeGreaterThan(.2);
});

test("failure to activate a relationship closes the whole failed world with the original cause",async()=>{
  const c=item("A17"),r=rig([c]);
  const drive=r.view.attach(follow(c));
  await initialize();
  const cause=Error("Input unavailable");
  const failing=r.view.attach(impulse(c,{subscribe(){throw cause;}}));
  expect(r.view.status.get()).toEqual({state:"failed",cause});
  expect(r.pending).toBe(0);
  expect(drive.state.get()).toBe("detached");
  expect(failing.state.get()).toBe("detached");
  expect(r.view.frame.get().awake).toBe(false);
  const shown=r.draws;
  r.order.set([]);
  r.host.invalidate();
  expect(r.draws).toBe(shown);
  r.view.dispose();
});

test("a failed paint keeps observers on the last presented sample until the moving world recovers",async()=>{
  const c=item("A17"),other=item("QC"),r=rig([c,other]);
  r.view.attach(follow(c));
  await initialize();
  r.settle();
  const accepted=r.view.frame.get();
  r.fail(true);
  r.order.set([other,c]);
  r.turn(50);
  expect(r.view.frame.get()).toBe(accepted);
  expect(r.view.status.get().state).toBe("stale");
  r.fail(false);
  r.host.invalidate();
  expect(r.view.status.get().state).toBe("current");
  expect(r.pose(c).center.x).toBeGreaterThan(accepted.pose(c)!.center.x);
  expect(r.accepted!.drawings.get(c)!.pose.center).toEqual(r.pose(c).center);
  r.view.dispose();
});
