import {control, action, value, type Control} from "../../src/motion/inputs";
import {mount} from "../../src/motion/view";
import {slot, type Box} from "../../src/motion/geometry";
import type {Interaction, LayoutHost, Picture} from "../../src/motion/host";
import {stepSeconds} from "../../src/motion/time";

export const item = (label:string)=>control({label,action:action(()=>{})},{mass:0.2});
export const box=(x:number,y=0):Box=>({x,y,width:140,height:38});
export const h=1000*stepSeconds;

// [LAW:effects-at-boundaries] The host commits real boxes and confirms
// presentation independently. The clock only moves on a dated input or turn.
export function rig(initial:readonly Control[]){
  const order=value(initial);
  const positions=new Map<Control,Box|undefined>();
  let time=0,id=0,accepted:Picture|undefined,failed=false,draws=0;
  const jobs=new Map<number,()=>void>();
  const document=Object.assign(new EventTarget(),{visibilityState:"visible" as "visible"|"hidden"});
  let validUntil=Infinity;
  let extent={x:1.2,y:.36};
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
          const slots=new Map(entries.map(({control:c,content},i)=>{
            const target=positions.has(c)?positions.get(c):box(i*155);
            return [c,target?slot([{...target,text:content.label}]):undefined] as const;
          }));
          return {slots,validUntil,extent,owns:()=>false};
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
  function advance(steps:number){
    while(steps>0){
      const n=Math.min(steps,4);
      turn(h*n);
      steps-=n;
    }
  }
  function settle(limit=2){
    // Bound one physical run in simulation time.
    for(let i=0;i<60*limit && jobs.size;i++)turn(1000/60);
    expect(jobs.size).toBe(0);
  }
  return {view,order,positions,turn,settle,advance,
    pose:(c:Control)=>view.frame.get().pose(c)!,
    get accepted(){return accepted;},
    get pending(){return jobs.size;},
    get nextTimer(){return [...timers.values()][0];},
    document,
    resize(size:{x:number;y:number}){extent=size;ui.invalidate();},
    deadline(seconds:number){validUntil=seconds;},
    get draws(){return draws;},
    get host(){return ui;},
    elapse(ms:number){time+=ms;},
    fail(value:boolean){failed=value;}
  };
}
