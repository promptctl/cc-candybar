import { observable, runInAction } from "mobx";
import {
  action, control, draggable, events, follow, impulse, link, mount, pin,
  pivot, rail, solid, value, type Attachment, type Control, type Impulse, type LayoutHost
} from "@promptctl/motion";
import { fromMobx } from "@promptctl/motion/mobx";

type Travel="home"|"linked"|"released";
type Receiver="pinned"|"raised"|"free";

// [LAW:no-shared-mutable-globals] One command reaches both views. Each
// mount holds its own joints, support positions and contact measurements.
export function station() {
  const defaults={fill:42, travel:"home" as Travel, receiver:"pinned" as Receiver, position:-38};
  const sample=observable({...defaults});
  const last=value("A17 ready for transfer");
  const pushes=events<Impulse>();
  const travel=fromMobx(()=>sample.travel);
  const receiver=fromMobx(()=>sample.receiver);
  const free=fromMobx(()=>sample.receiver==="free");
  const offset=fromMobx(()=>({x:sample.position/1000,y:sample.receiver==="raised"?-.15:0}));
  const send=action(()=>route("linked"));
  const inspect=action(()=>{
    route("home");
    last.set("A17 inspected at "+sample.fill+"%");
  });
  const shuttle=control(fromMobx(()=>{
    const home=sample.travel==="home";
    return {
      label:"A17 · "+String(sample.fill).padStart(2,"0")+"% · "+(home?"Send   ":"Inspect"),
      className:"sample",action:home?send:inspect
    };
  }));
  const drive=control({label:"Drive",className:"inlet",action:action(()=>route("home"))});
  const stop=control({label:"Stop",className:"bay",action:action(()=>{
    if(row.get().includes(shuttle))route("linked");
    else last.set("Restore A17 before sending");
  })});
  const vane=control({label:"   Vane ▷",className:"vane",action:action(()=>last.set("Drag an end of the vane to rotate it"))},{mass:.065});
  const tag=control({label:"QC\nBatch 07",className:"tag",action:action(()=>last.set("Batch 07 · A17 selected"))});
  const homeRow=[drive,shuttle,vane,stop];
  const row=value<readonly Control[]>(homeRow);

  function route(to:Travel){
    const previous=sample.travel;
    if(previous===to)return;
    runInAction(()=>{sample.travel=to;});
    if(to==="released"){
      last.set("Tow cut · sample free along the rail");
      return;
    }
    const extra=row.get().includes(tag)?[tag]:[];
    const order=to==="linked"?[vane,drive,shuttle,stop]:homeRow;
    row.set([...extra,...order.filter(c=>c!==shuttle||row.get().includes(shuttle))]);
    last.set(to==="linked"?"A17 transfer requested":"Returning to intake");
  }

  function open(host: LayoutHost) {
    const view=mount(host,row);
    view.attach(follow(drive,{frequency:.8}));
    view.attach(follow(tag));
    view.attach(rail(shuttle,{axis:"x",resistance:.24}));
    view.attach(solid(shuttle));
    view.attach(solid(stop));
    view.attach(pivot(vane,{offset:{x:0,y:-.148},anchor:{x:-.055,y:.006},resistance:.012}));
    view.attach(draggable(vane));
    view.attach(draggable(shuttle));
    view.attach(impulse(shuttle,pushes));
    const baseline=value(0);
    let pull:Attachment|undefined, brake:Attachment|undefined;

    // [LAW:composability] Cut only the link. The rail, contact surface
    // and gripped point remain active throughout the transfer.
    function connect(){
      pull?.detach();
      switch(travel.get()){
        case "linked":
          baseline.set(view.frame.get().seconds);
          pull=view.attach(link(drive,shuttle));
          break;
        case "home":pull=view.attach(follow(shuttle));break;
        case "released":pull=undefined;break;
      }
    }
    function support(){
      brake?.detach();
      brake=view.attach(free.get()?rail(stop,{axis:"x",resistance:.55}):pin(stop,{offset}));
    }
    connect();
    support();
    const disconnect=travel.subscribe(connect),unpin=free.subscribe(support);
    function release(){disconnect();unpin();}
    view.status.subscribe(()=>{if(view.status.get().state==="failed")release();});
    return {...view,baseline,dispose(){release();view.dispose();}};
  }

  return {
    open,last,row,shuttle,tag,travel,receiver,
    filled:fromMobx(()=>sample.fill),position:fromMobx(()=>sample.position),
    fill(percent:number){runInAction(()=>{sample.fill=percent;});},
    moveStop(mm:number){runInAction(()=>{sample.position=mm;});},
    setStop(kind:Receiver){runInAction(()=>{sample.receiver=kind;});},
    insert(){row.set(row.get().includes(tag)?row.get().filter(c=>c!==tag):[tag,...row.get()]);},
    toggle(){
      if(row.get().includes(shuttle))row.set(row.get().filter(c=>c!==shuttle));
      else{
        const peers=[...row.get()];
        peers.splice(peers.indexOf(drive)+1,0,shuttle);
        row.set(peers);
      }
    },
    reset(){
      runInAction(()=>{Object.assign(sample,defaults);});
      row.set(homeRow);
      last.set("A17 ready for transfer");
    },
    transfer(){route(sample.travel==="home"?"linked":"home");},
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
