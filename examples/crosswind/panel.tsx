import { useState, useSyncExternalStore } from "react";
import { flexSlots, type Launch, type LayoutHost, type Output, type Source } from "@promptctl/motion";
import { richStrip } from "@promptctl/motion/rich";
import type { Station, StationView } from "./station.js";
import {mixture,pairsPerRelease} from "./tracers.js";

function useReading<T>(source:Source<T>) {
  return useSyncExternalStore(source.subscribe,source.get);
}

function DamperButton({setting}:{setting:Station["dampers"][number]}){
  return <button aria-pressed={useReading(setting.enabled)} onClick={setting.toggle}>{setting.label}</button>;
}

function Status({app,view}:{app:Station;view:StationView}) {
  const travel=useReading(app.travel),support=useReading(app.receiver);
  const baseline=useReading(view.baseline);
  const contact=useSyncExternalStore(view.frame.subscribe,()=>{
    const frame=view.frame.get(),pose=frame.pose(app.shuttle),receiver=frame.pose(app.stop);
    if(pose?.presence!=="visible"||receiver?.presence!=="visible")return undefined;
    return pose.lastContact!==undefined && pose.lastContact>baseline && pose.lastContact===receiver.lastContact;
  });
  const displacement=useSyncExternalStore(view.frame.subscribe,()=>{
    const carriage=view.frame.get().pose(app.stop);
    if(carriage?.presence!=="visible")return undefined;
    return Math.round(1000*(carriage.center.x-carriage.support.x));
  });
  const vane=useReading(app.fin);
  const outside=useSyncExternalStore(view.frame.subscribe,()=>view.frame.get().air(app.air)?.outsideSources);
  const airborne=useSyncExternalStore(view.frame.subscribe,()=>view.frame.get().air(app.air)?.particles.count??0);
  const missed=useSyncExternalStore(view.frame.subscribe,()=>view.frame.get().air(app.air)?.particles.lastOutside??0);
  const load=useSyncExternalStore(view.frame.subscribe,()=>{
    const pose=view.frame.get().pose(app.vane);
    if(pose?.presence!=="visible")return;
    const {x,y}=pose.airLoad.force;
    return (Math.hypot(x,y)*1000).toFixed(1);
  });
  const status=useReading(view.status);
  const moving=useSyncExternalStore(view.frame.subscribe,()=>view.frame.get().awake);
  if(status.state==="stale"||status.state==="failed") return <span role="alert">{String(status.cause)}</span>;
  const text=status.state==="current" ? (moving?"In motion":"At rest") : status.state;
  return <div className="reading">
    {status.state==="current" && status.rejected.length>0 && <span role="alert">
      {status.rejected.map(issue=>"Rejected "+issue.kind+" setting · "+String(issue.cause)).join(" · ")}
    </span>}
    {airborne>0 && <output className="airborne">{airborne} airborne</output>}
    {missed>0 && <output className="missed">{missed} launched offscreen</output>}
    {!!outside && <output className="outlet">{outside} fan{outside>1?"s":""} out of range</output>}
    {displacement!==undefined && <output className="position">Stop {displacement} mm</output>}
    {vane!=="bypass" && load!==undefined && <output className="wind">Vane {load} mN</output>}
    {(travel==="linked"||travel==="released") && <output data-contact={contact}>{support==="removed"?"Stop removed":contact===undefined?"Out of view":contact?"Contact":"No contact"}</output>}
    <span className="activity" data-awake={status.state==="current"?moving:undefined}>{text}</span>
  </div>;
}

function Layout({app, name, layout, id,replay,output}:{app:Station;name:string;layout:(root:HTMLElement, output?:Output)=>LayoutHost;output?:Output;id:string;replay?:readonly Launch[]}) {
  const [view,setView] = useState<StationView>();
  const [attach]=useState(()=> (node:HTMLDivElement|null)=>{
    if(!node) return;
    const mounted=app.open(layout(node,output),replay);
    setView(mounted);
    return ()=>mounted.dispose();
  });
  return <section className="instrument" id={id}>
    <header><h2>{name}</h2>{view && <Status app={app} view={view}/>}</header>
    <div className="track"><div className="mount" ref={attach}/></div>
  </section>;
}

export function StationPanel({app,home,output}:{app:Station;home?:string;output?:Output}){
  const lamp=useReading(app.lamp),second=useReading(app.second);
  const carried=useReading(app.carried);
  const fill=useReading(app.filled);
  const fan=useReading(app.mainFan),side=useReading(app.sideFan),vane=useReading(app.fin);
  const row=useReading(app.row);
  const [width,setWidth]=useState(100);
  const [trial,setTrial]=useState<{id:number;replay?:readonly Launch[]}>({id:0});
  const [swap,setSwap]=useState(false);
  function reset(){
    app.reset();
    setWidth(100);
    setTrial(t=>({id:t.id+1}));
  }
  function replay(){
    const release=app.replay(swap);
    setTrial(t=>({id:t.id+1,replay:release}));
  }
  const present=row.includes(app.shuttle);
  const travel=useReading(app.travel),stop=useReading(app.receiver),position=useReading(app.position);
  return <main>
    <div className="brand"><span>{home?<a href={home}>← CC-CANDYBAR</a>:<b>CC-CANDYBAR</b>} &nbsp;/&nbsp; MOTION LAB</span><span>F09 &nbsp;·&nbsp; 0.7.0</span></div>
    <div className="title">
      <div><p className="eyebrow">Sample transfer station</p><h1>Crosswind</h1></div>
      <p>Choose Free and mount the lamp on the stop. Send A17 and watch the impact move the light across the water. Pin the stop to bring it back.</p>
    </div>
    <div className="bench">
      <div className="views" key={trial.id}>
        <div className="scale" aria-hidden="true"><span>00</span><span>25</span><span>50</span><span>75</span><span>100</span></div>
        <Layout app={app} output={output} name="RichJS strip" id="strip" layout={richStrip} replay={trial.replay}/>
        <div style={{width:width+"%"}} className="panel-size">
          <Layout app={app} output={output} name="React panel" id="panel" layout={flexSlots} replay={trial.replay}/>
        </div>
        <div className="message"><span>Latest</span><output>{useReading(app.last)}</output></div>
      </div>
      <aside>
        <h2>Interventions</h2>
        <label>Sample fill <output>{fill}%</output>
          <input className="fill" type="range" min="0" max="100" value={fill} onChange={event=>app.fill(event.currentTarget.valueAsNumber)}/>
        </label>
        <button className="send" disabled={!present} onClick={app.transfer}>{travel==="home"?"Send A17":"Return to intake"} <span>⇄</span></button>
        <button className="cut" disabled={travel!=="linked"} onClick={app.cut}>Cut tow <span>✂</span></button>
        <fieldset className="receiver"><legend>Stop</legend>
          {app.supports.map(kind=><button key={kind} className={kind} aria-pressed={kind===stop}
             onClick={()=>app.setStop(kind)}>{kind}</button>)}
        </fieldset>
        <fieldset className="mounting"><legend>Inspection lamp</legend>
          <button aria-pressed={!carried} onClick={()=>app.mountLamp(false)}>Fixed</button>
          <button className="carried" aria-pressed={carried} onClick={()=>app.mountLamp(true)}>On stop</button>
        </fieldset>
        <label>{carried?"From stop":"From left"} <output>{lamp} mm</output>
          <input className="lamp" type="range" min={carried?-650:0} max={carried?200:1800} step="5" value={lamp} onChange={event=>app.moveLamp(event.currentTarget.valueAsNumber)}/>
        </label>
        <label>Stop offset <output>{position} mm</output>
          <input type="range" disabled={stop==="free"||stop==="removed"} min="-130" max="90" value={position} onChange={event=>app.moveStop(event.currentTarget.valueAsNumber)}/>
        </label>
        <fieldset className="dampers"><legend>Vane dampers</legend>
          {app.dampers.map(setting=><DamperButton key={setting.label} setting={setting}/>)}
        </fieldset>
        <button className="second" aria-pressed={second} onClick={app.toggleSecond}>Side light <span>{second?"On":"Off"}</span></button>
        <label>Lift fan <output>{fan}%</output>
          <input className="fan" type="range" min="0" max="100" value={fan} onChange={event=>app.setFan(event.currentTarget.valueAsNumber)}/>
        </label>
        <button className="side" aria-pressed={side} onClick={app.crossflow}>Side fan <span>{side?"On":"Off"}</span></button>
        <fieldset className="fin"><legend>Vane</legend>
          {(["pivot","held","bypass"] as const).map(kind=><button key={kind} aria-pressed={kind===vane}
             onClick={()=>app.setVane(kind)}>{kind}</button>)}
        </fieldset>
        <button className="burst" onClick={()=>app.release(pairsPerRelease,swap)}>Release tracers <span>↗</span></button>
        <button className="replay" onClick={replay}>Replay from rest <span>↻</span></button>
        <button className="swap" aria-pressed={swap} onClick={()=>setSwap(!swap)}>Swap materials <span>{swap?"On":"Off"}</span></button>
        <div className="legend">Next{mixture(swap).map(({ink,label})=><span key={ink.hue}><i style={{background:"oklch(87% .15 "+ink.hue+")"}}/>{label}</span>)}</div>
        <label>Panel width <output>{width}%</output>
          <input className="width" type="range" min="25" max="100" value={width} onChange={event=>setWidth(event.currentTarget.valueAsNumber)}/>
        </label>
        <button disabled={!present} onClick={app.strike}>Double push <span>×2</span></button>
        <button onClick={app.insert}>{row.includes(app.tag)?"Remove":"Insert"} QC tag <span>↕</span></button>
        <button className="toggle" onClick={app.toggle}>{present?"Remove":"Restore"} sample <span>{present?"−":"+"}</span></button>
        <button className="reset" onClick={reset}>New trial <span>↺</span></button>
      </aside>
    </div>
    <footer>Dragging affects only the view you touch. Replay from rest starts both fans at your settings as the tracers launch. Swap materials and replay to exchange physical properties while keeping the marks.</footer>
  </main>;
}
