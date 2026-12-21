import { observable, runInAction } from "mobx";
import { action, control, draggable, events, follow, impulse, mount, value, type Control, type Impulse, type LayoutHost } from "@promptctl/motion";
import { fromMobx } from "@promptctl/motion/mobx";

// [LAW:no-shared-mutable-globals] The station has one application state.
// Each call to open supplies its own physical environment.
export function station() {
  const sample = observable({ fill: 42, sent: false });
  const last = value("A17 ready for transfer");
  const pushes = events<Impulse>();
  const send = action(() => route(true));
  const inspect = action(() => {
    last.set("A17 inspected at " + sample.fill + "%");
    route(false);
  });
  const returnHome = action(() => route(false));
  const shuttle = control(fromMobx(() => ({
    label: "A17 · " + String(sample.fill).padStart(2,"0") + "% · " + (sample.sent ? "Inspect" : "Send"),
    className:"sample", action: sample.sent ? inspect : send,
  })));
  const inlet = control({label:"Intake",className:"inlet",action:returnHome});
  const bay = control({label:"Inspection",className:"bay",action:send});
  const tag = control({label:"QC\nBatch 07",className:"tag",action:action(()=>last.set("Batch 07 · A17 selected"))});
  const row = value<readonly Control[]>([inlet,shuttle,bay]);

  function route(sent:boolean) {
    runInAction(()=>{ sample.sent=sent; });
    const extra = row.get().includes(tag) ? [tag]:[];
    row.set(sent?[inlet,...extra,bay,shuttle]:[inlet,...extra,shuttle,bay]);
    if(sent) last.set("A17 sent to inspection");
  }

  function open(host: LayoutHost) {
    const view=mount(host,row);
    for(const item of [inlet,shuttle,bay,tag]) view.attach(follow(item));
    view.attach(draggable(shuttle));
    view.attach(impulse(shuttle,pushes));
    return view;
  }

  return {
    open, last, row, shuttle, tag,
    filled:fromMobx(()=>sample.fill),
    fill(percent:number){runInAction(()=>{ sample.fill=percent; });},
    insert(){
      row.set(row.get().includes(tag)?row.get().filter(c=>c!==tag):[inlet,tag,...row.get().slice(1)]);
    },
    toggle(){
      if(row.get().includes(shuttle)) row.set(row.get().filter(c=>c!==shuttle));
      else route(sample.sent);
    },
    transfer(){route(!sample.sent);},
    strike(){
      const push={x:0.06,y:0};
      const count=runInAction(()=>pushes.emit(push)+pushes.emit(push));
      last.set(count ? "Two 0.06 N·s impulses · "+count+" deliveries" : "No active sample received the pushes");
    }
  };
}

export type Station=ReturnType<typeof station>;
