import { observable, runInAction } from "mobx";
import {
  airDrag, damper, flow, medium, action, control, draggable, events, follow, impulse, link, mount, pin,
  surface, light, particles, liquid, pivot, rail, solid, value, type Launch, type Attachment, type Source, type Control, type Impulse, type LayoutHost
} from "@promptctl/motion";
import { fromMobx } from "@promptctl/motion/mobx";
import {tracers,pairsPerRelease} from "./tracers.js";

type Travel="absent"|"home"|"linked"|"released";
type Fin="pivot"|"held"|"bypass";
const supports=["pinned","raised","free","removed"] as const;
type Receiver=typeof supports[number];

// [LAW:no-shared-mutable-globals] One command reaches both views. Each
// mount holds its own joints, support positions and contact measurements.
export function station() {
  const air=medium();
  const defaults={carried:false,reach:60,driveDamper:false,sampleDamper:false,lamp:960,second:false,fan:0, side:false, fin:"pivot" as Fin, fill:42, tagged:false, travel:"home" as Travel, receiver:"pinned" as Receiver, position:-110};
  const sample=observable({...defaults});
  const last=value("A17 ready for transfer");
  const pushes=events<Impulse>();
  const outlets=new Set<ReturnType<typeof events<readonly Launch[]>>>();
  const carried=fromMobx(()=>sample.carried);
  const lamp=fromMobx(()=>sample.carried?sample.reach:sample.lamp);
  const second=fromMobx(()=>sample.second);
  const filled=fromMobx(()=>sample.fill);
  const level=fromMobx(()=>filled.get()/100);
  const travel=fromMobx(()=>sample.travel);
  const fin=fromMobx(()=>sample.fin);
  const lift=fromMobx(()=>({x:.0005*sample.fan,y:-.001*sample.fan}));
  const side=fromMobx(()=>({x:sample.side?-.09:0,y:sample.side?.012:0}));
  const receiver=fromMobx(()=>sample.receiver);
  const free=fromMobx(()=>sample.receiver==="free");
  const offset=fromMobx(()=>({x:sample.position/1000,y:sample.receiver==="raised"?-.15:0}));
  const send=action(()=>{if(sample.travel==="home")route("linked");});
  const inspect=action(()=>{
    route("home");
    last.set("A17 reading · "+sample.fill+"%");
  });
  const shuttle=control(fromMobx(()=>{
    const home=sample.travel==="home";
    return {
      label:"A17 · "+String(sample.fill).padStart(3,"\u2007")+"% · "+(home?"Send   ":"Inspect"),
      className:"sample",action:home?send:inspect
    };
  }));
  const drive=control({label:"Drive",className:"inlet",action:action(()=>{
    route("home");
  })});
  const report=action(()=>last.set("Stop · "+sample.receiver));
  const stop=control(fromMobx(()=>({label:"Stop",className:"bay",action:sample.travel==="home"?send:report})));
  const explain=action(()=>last.set("Vane · "+sample.fin));
  const vane=control(fromMobx(()=>({label:"   Vane ▷",className:sample.fin==="bypass"?"vane bypass":"vane",action:explain})),{mass:.065});
  function vaneDamper(key:"driveDamper"|"sampleDamper",label:string,body:Control,anchorB:{x:number,y:number},resistance:number){
    return {
      label,behavior:damper(body,vane,{anchorB,resistance}),
      enabled:fromMobx(()=>sample[key]),
      toggle(){runInAction(()=>{sample[key]=!sample[key];});}
    };
  }
  const dampers=[
    vaneDamper("driveDamper","Drive",drive,{x:.064,y:.014},.24),
    vaneDamper("sampleDamper","A17",shuttle,{x:.024,y:-.018},.35)
  ] as const;
  const tag=control({label:"QC\nBatch 07",className:"tag",action:action(()=>last.set("Batch 07 · A17 selected"))});
  // [LAW:one-source-of-truth] An absent shuttle cannot be under tow.
  // Membership, operation and the attachment all read the same command.
  const homeRow=[drive,shuttle,vane,stop];
  const awayRow=[vane,drive,shuttle,stop];
  const emptyRow=[drive,vane,stop];
  const removed=fromMobx(()=>sample.receiver==="removed");
  const row=fromMobx<readonly Control[]>(()=>{
    const order=sample.travel==="home"?homeRow:sample.travel==="absent"?emptyRow:awayRow;
    const members=removed.get()?order.filter(c=>c!==stop):order;
    return sample.tagged?[tag,...members]:members;
  });

  function route(to:Travel){
    if(sample.travel===to)return;
    runInAction(()=>{sample.travel=to;});
    last.set({
      home:"Returning to intake", absent:"A17 removed",
      released:"Tow cut · sample free along the rail", linked:"A17 transfer requested"
    }[to]);
  }

  function open(host: LayoutHost,replay?:readonly Launch[]) {
    const view=mount(host,row);
    // [LAW:composability] Each mode owns just its attachments. Change
    // the set at one instant, keeping all other relationships in flight.
    const subscriptions:(()=>void)[]=[];
    function select<T>(input:Source<T>,attach:(choice:T)=>Attachment[]){
      let current=attach(input.get());
      subscriptions.push(input.subscribe(()=>view.batch(()=>{
        for(const handle of current) handle.detach();
        current=attach(input.get());
      })));
    }
    // [LAW:composability] Every face participates in the same beam.
    // The lamps can move while the physical station stays at rest.
    view.attach(surface(drive,{albedo:0x90adaf,ink:0x04191d}));
    view.attach(surface(tag,{albedo:0xb0bdfa,ink:0x151933}));
    view.attach(surface(shuttle,{albedo:0xffb84c,ink:0x071317,roughness:.37}));
    view.attach(surface(stop,{albedo:0x62d5c5,ink:0x031f1f}));
    view.attach(surface(vane,fromMobx(()=>({
      albedo:sample.fin==="bypass"?0x658081:0x769ac7,ink:0x03121c,
      depth:.06,roughness:.54,castsShadow:sample.fin!=="bypass"
    }))));
    select(carried,rides=>[view.attach(light(rides?stop:{x:0,y:-.05},fromMobx(()=>({
      offset:rides?{x:sample.reach/1000,y:-.18}:{x:sample.lamp/1000,y:0},
      depth:.12,aim:{x:0,y:rides ? .18 : .30},color:0xffedd1,candela:2.9
    }))))]);
    view.attach(light({x:.20,y:.31},fromMobx(()=>({
      offset:{x:0,y:0},depth:.18,aim:{x:.46,y:-.06},color:0x87cfff,candela:sample.second ? .85 : 0
    }))));
    view.attach(follow(drive,{frequency:.8}));
    view.attach(follow(tag));
    view.attach(rail(shuttle,{axis:"x",resistance:.24}));
    view.attach(solid(shuttle));
    view.attach(liquid(shuttle,{fill:level}));
    view.attach(solid(stop));
    view.attach(airDrag(stop,air));
    for(const {enabled,behavior} of dampers)
      select(enabled,on=>on?[view.attach(behavior)]:[]);
    const outlet=events<readonly Launch[]>();
    outlets.add(outlet);
    view.attach(particles(drive,{air,bursts:outlet}));
    function start(){
      select(free,released=>[view.attach(released
        ?rail(stop,{axis:"x",resistance:.55})
        :pin(stop,{offset}))]);
      view.attach(flow(air,drive,{offset:{x:.47,y:-.073},force:lift}));
      view.attach(flow(air,stop,{offset:{x:-.10,y:-.088},force:side}));
      if(replay)outlet.emit(replay);
    }
    if(replay||free.get()){
      // [LAW:no-ambient-temporal-coupling] A rail cannot place the
      // receiver along its free axis. Start both trials on the same pin
      // and release it before any continuous source keeps the view awake.
      const setup=view.attach(pin(stop,{offset}));
      const stopWaiting=view.frame.subscribe(()=>{
        if(view.status.get().state!=="current"||view.frame.get().awake)return;
        stopWaiting();
        view.batch(()=>{
          setup.detach();
          start();
        });
      });
    }else start();
    view.attach(airDrag(shuttle,air));
    const height={x:0,y:-.148};
    select(fin,mode=>{
      const blade=mode==="pivot"?[
        view.attach(pivot(vane,{offset:height,anchor:{x:-.055,y:.006},resistance:.006})),
        view.attach(draggable(vane))
      ]:[view.attach(pin(vane,{offset:height}))];
      if(mode!=="bypass")blade.push(view.attach(airDrag(vane,air)));
      return blade;
    });
    view.attach(draggable(shuttle));
    view.attach(impulse(shuttle,pushes));
    const baseline=value(0);

    // [LAW:composability] The rail, contact, damper and any grip survive a cut.
    select(travel,mode=>{
      if(mode==="home")return [view.attach(follow(shuttle))];
      if(mode!=="linked")return [];
      const tow=view.attach(link(drive,shuttle));
      baseline.set(tow.requestedAt);
      return [tow];
    });
    // Status ends and releases its listeners on either terminal state.
    view.status.subscribe(()=>{
      const state=view.status.get().state;
      if(state==="failed"||state==="disposed"){
        for(const unsubscribe of subscriptions)unsubscribe();
        outlets.delete(outlet);
      }
    });
    return {...view,baseline};
  }

  return {
    lamp,second,carried,dampers,stop,supports,
    moveLamp(mm:number){runInAction(()=>{if(sample.carried)sample.reach=mm;else sample.lamp=mm;});},
    mountLamp(onCarriage:boolean){runInAction(()=>{sample.carried=onCarriage;});},
    toggleSecond(){runInAction(()=>{sample.second=!sample.second;});},
    open,last,row,shuttle,tag,travel,receiver,air,vane,fin,
    release(pairs:number,swap:boolean){
      const launch=tracers(pairs,swap);
      let received=0;
      for(const outlet of outlets)received+=outlet.emit(launch);
      last.set(received?pairs+" pairs requested per view":"No active nozzle");
    },
    replay(swap:boolean){
      route("home");
      last.set("Replay · fans and tracers start together after the supports settle");
      return tracers(pairsPerRelease,swap);
    },
    mainFan:fromMobx(()=>sample.fan),sideFan:fromMobx(()=>sample.side),
    setFan(force:number){runInAction(()=>{sample.fan=force;});},
    crossflow(){runInAction(()=>{sample.side=!sample.side;});},
    setVane(mode:Fin){runInAction(()=>{sample.fin=mode;});},
    filled,position:fromMobx(()=>sample.position),
    fill(percent:number){runInAction(()=>{sample.fill=percent;});},
    moveStop(mm:number){runInAction(()=>{sample.position=mm;});},
    setStop(kind:Receiver){runInAction(()=>{sample.receiver=kind;});},
    insert(){runInAction(()=>{sample.tagged=!sample.tagged;});},
    toggle(){route(sample.travel==="absent"?"home":"absent");},
    reset(){
      runInAction(()=>{Object.assign(sample,defaults);});
      last.set("A17 ready for transfer");
    },
    transfer(){if(sample.travel!=="absent")route(sample.travel==="home"?"linked":"home");},
    cut(){if(sample.travel==="linked")route("released");},
    strike(){
      const push={x:0.06,y:0};
      const count=runInAction(()=>pushes.emit(push)+pushes.emit(push));
      last.set(count?"Two 0.06 N·s impulses · "+count+" deliveries":"No active sample received the pushes");
    }
  };
}
export type Station=ReturnType<typeof station>;
export type StationView=ReturnType<Station["open"]>;
