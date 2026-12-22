import {threeDevice} from "@promptctl/motion/three";
import {measureDevice} from "./motion-device";
import {inspect} from "./motion-light";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { StationPanel } from "../../examples/crosswind/panel";
import { station as createStation } from "../../examples/crosswind/station";
import { fitStrip, richStrip } from "@promptctl/motion/rich";
import { RichText } from "@promptctl/rich-js";
import { mixture } from "../../examples/crosswind/tracers";
import { events, particles, type Launch, medium, flow, airDrag, pin, action, control, draggable, flexSlots, follow, liquid, surface, mount, value, type LayoutHost, type Output } from "@promptctl/motion";
import { aimAt, click, handClock, key, land, mouse, nextFrame, press, until, type Point } from "./runner";

const down=(p:Point)=>mouse({type:"mousePressed",...p,button:"left",buttons:1,clickCount:1});
const up=(p:Point)=>mouse({type:"mouseReleased",...p,button:"left",buttons:0,clickCount:1});
const move=(p:Point)=>mouse({type:"mouseMoved",...p,button:"left",buttons:1});

function check(ok:boolean,message:string) {
  if(!ok) throw Error(message);
}

function hiddenHold(){
  const hidden=control({label:"hold",action:action(()=>{})});
  const empty=new RichText("",{end:""});
  const fit=fitStrip([{control:hidden,content:{
    edgeStyle:(side,options)=>empty.edgeStyle(side,options),
    render(options) {
      options.onValidity?.({validFrom:1,validUntil:1.25});
      return [];
    }
  }}],{},1,{x:8,y:16},200,()=>48);
  check(fit.slots.has(hidden) && !fit.slots.get(hidden) && fit.validUntil===1.25,"lost a hidden key or its deadline");
}

// Record JS work by display timestamp so two views count as one frame.
// The host clock still makes every scheduling decision in the real browser.
async function station(){
  const app=createStation();
  let elapsed=0;
  // [LAW:no-ambient-temporal-coupling] Only the untimed waits for
  // mechanical rest advance the host clock. Each turn still takes the
  // same solver steps and both hosts observe the same advance.
  const finish=(what:string,done:()=>boolean)=>until(what,()=>{
    if(done())return true;
    elapsed+=60;
    return false;
  });
  const costs=new Map<number,number>();
  const updates=new Map<number,number>();
  let writing=0;
  const root=createRoot(document.getElementById("app")!);
  const open:typeof app.open=(host,replay)=>app.open({
    connect(input){
      const presenter=host.connect(input);
      return {...presenter,present(picture){
        const start=performance.now();
        presenter.present(picture);
        writing+=performance.now()-start;
      }};
    },
    clock:{
    document, performance:{now:()=>performance.now()+elapsed},
    setTimeout:(f,ms)=>window.setTimeout(f,ms),clearTimeout:id=>window.clearTimeout(id),
    cancelAnimationFrame:id=>cancelAnimationFrame(id),
    requestAnimationFrame:tick=>requestAnimationFrame(time=>{
      const start=performance.now();
      writing=0;
      tick();
      updates.set(time,(updates.get(time)??0)+writing);
      costs.set(time,(costs.get(time)??0)+performance.now()-start);
    })
  }},replay);
  root.render(createElement(StationPanel,{app:{...app,open}}));
  const get=(selector:string)=>document.querySelector<HTMLElement>(selector)!;
  const settled=()=>document.querySelectorAll('.activity[data-awake=false]').length===2;
  await until("both layouts at rest",()=>{
    const failure=document.querySelector('[role="alert"]');
    if(failure)throw Error(failure.textContent??"Station display unavailable");
    return settled();
  });
  costs.clear();
  updates.clear();
  await nextFrame();
  await nextFrame();
  const idleFrames=costs.size;
  check(idleFrames===0,"rest scheduled extra work");
  const strip=()=>get("#strip .sample span");
  const panel=()=>get("#panel .sample span");
  // Integrate the displayed polygon. Each view's wake may tilt its own surface.
  function profile(sample:HTMLElement){
    const fill=getComputedStyle(sample.querySelector("[data-motion-liquid]")!).clipPath;
    const points=Array.from(fill.matchAll(/([\d.]+)% ([\d.]+)%/g),m=>({x:+m[1]!,y:100-Number(m[2])})).slice(1,-1);
    let amount=0;
    for(let i=1;i<points.length;i++){
      const a=points[i-1]!,b=points[i]!;
      amount+=(b.x-a.x)*(b.y+a.y)/200;
    }
    const depths=points.map(p=>p.y);
    return {amount,spread:Math.max(...depths)-Math.min(...depths)};
  }
  check([strip(),panel()].every(s=>Math.abs(profile(s).amount-42)<.1),"wrong initial amount");
  await press(strip());
  await until("the liquid moves behind the label",()=>[strip(),panel()].every(s=>profile(s).spread>3));
  app.moveStop(-30);
  await until("Inspect in both hosts",()=>settled() && panel().innerText.includes("Inspect") && strip().innerText.includes("Inspect"));
  const p95=(samples:Map<number,number>)=>Array.from(samples.values()).sort((a,b)=>a-b)[Math.ceil(samples.size*.95)-1]!;
  check(costs.size>0,"no transfer measured");
  const reading={idleFrames,movingFrames:costs.size,p95Ms:p95(costs),presentP95Ms:p95(updates)};
  check(get("#panel button").classList.contains("vane"),"tab order did not follow the row");
  const count=(selector:string)=>document.querySelectorAll(selector).length;
  const links=()=>count('[data-motion-guide="link"]');
  check(count('[data-contact=true]')===2 && links()===2,"the loaded tow did not reach both physical stops");
  const fill=document.querySelector<HTMLInputElement>("input.fill")!;
  fill.valueAsNumber=67;
  fill.dispatchEvent(new Event("input",{bubbles:true}));
  await until("shared live reading",()=>strip().innerText.includes("67%") && panel().innerText.includes("67%"));
  get("#panel .sample").focus();
  await key("Enter");
  await finish("new operation in both hosts",()=>settled() && strip().innerText.includes("Send"));
  check(get(".message").innerText.includes("A17 reading · 67%"),"keyboard selected the wrong reading");
  const bay=()=>get("#panel .bay span");
  await press(get(".receiver .raised"));
  await finish("both stops clear the path",()=>settled() && bay().getBoundingClientRect().bottom<panel().getBoundingClientRect().top);
  const receiver=aimAt(bay());
  const origin=panel().getBoundingClientRect().left;
  await down(receiver);
  const drift={...receiver,x:receiver.x+5};
  await move(drift);
  await up(drift);
  check(panel().innerText.includes("Inspect"),"a non-draggable press lost its action after trackpad drift");
  await until("both tows pull",()=>links()===2 && panel().getBoundingClientRect().left>origin+7);
  await press(get(".cut"));
  await finish("the released shuttle settles",()=>!links() && settled());
  check(count('[data-contact=false]')===2,"raised stop still registered contact");
  await press(bay());
  check(!links() && get(".message").innerText.includes("Stop · raised"),"the stop reconnected a cut tow");
  await press(get(".reset"));
  await finish("fresh pinned trial",()=>!!panel() && settled() && panel().innerText.includes("Send") && panel().innerText.includes("42%"));
  const position=bay().getBoundingClientRect().left;
  await press(get(".receiver .free"));
  await press(get(".send"));
  await until("free stop recoils",()=>count('[data-contact=true]')===2 && bay().getBoundingClientRect().left>position+2);
  await press(get(".receiver .removed"));
  await until("both carriers withdraw",()=>!bay() && [...document.querySelectorAll(".reading")].every(e=>e.textContent!.includes("Stop removed")));
  await press(get(".toggle"));
  await until("a removed sample retires",()=>!panel() && !strip());
  check(!links() && !count("[data-contact]") && get(".cut").hasAttribute("disabled"),"a removed shuttle still reports a tow or a reading");
  await press(get(".toggle"));
  await until("restored sample starts at intake",()=>!!panel() && panel().innerText.includes("Send") && !links());
  await press(get(".reset"));
  await finish("return to intake",()=>!!panel() && settled() && panel().innerText.includes("Send"));

  const support=strip().getBoundingClientRect();
  const width=document.querySelector<HTMLInputElement>("input.width")!;
  width.valueAsNumber=25;
  width.dispatchEvent(new Event("input",{bubbles:true}));
  await finish("wrap only the flex panel",()=>settled() && panel().getBoundingClientRect().top>get("#panel .inlet").getBoundingClientRect().bottom);
  check(Math.abs(strip().getBoundingClientRect().left-support.left)<.05,"a panel wrap disturbed the strip");
  const start=aimAt(panel());
  const before=panel().getBoundingClientRect();
  await down(start);
  const pulled={x:start.x+25,y:start.y-41};
  await move(pulled);
  await until("a diagonal pull moves along the rail",()=>panel().getBoundingClientRect().left>before.left+5);
  check(Math.abs(panel().getBoundingClientRect().top-before.top)<1,"the grip pulled the shuttle off its rail");
  await until("the payload responds while held",()=>profile(panel()).spread>3);
  app.fill(54);
  await until("a new amount under the grip",()=>[panel(),strip()].every(n=>n.innerText.includes("54%")&&Math.abs(profile(n).amount-54)<.1));
  await up(pulled);
  await finish("the panel has returned",settled);
  check(panel().innerText.includes("Send"),"drag activated the control");
  const end=get("#panel .vane span");
  const grip=aimAt(end);
  const prior=end.getBoundingClientRect().height;
  await down(grip);
  const turn={x:grip.x+6,y:grip.y-33};
  await move(turn);
  await until("an off-axis grip turns the vane",()=>Math.abs(end.getBoundingClientRect().height-prior)>1);
  check(Math.abs(strip().getBoundingClientRect().left-support.left)<.05,"drag leaked into the second view");
  await up(turn);
  await finish("the vane rests",settled);
  await press(get(".reset"));
  await finish("wide panel",()=>!!panel() && settled() && width.valueAsNumber===100);
  const fan=get(".fan") as HTMLInputElement;
  function thrust(percent:number){
    fan.valueAsNumber=percent;
    fan.dispatchEvent(new Event("input",{bubbles:true}));
  }
  const plot=()=>get("#panel canvas[data-motion-air]") as HTMLCanvasElement;
  const area=()=>plot().width*plot().height;
  async function measure(){
    costs.clear();
    updates.clear();
    await until("32 display frames in airflow",()=>costs.size>=32);
    return {panelPixels:area(),p95Ms:p95(costs),presentP95Ms:p95(updates)};
  }
  thrust(96);
  await until("air loads both vanes",()=>count(".wind")===2 && Array.from(document.querySelectorAll(".wind")).every(node=>!node.textContent!.includes(" 0.0 ")));
  await press(get("button.side"));
  const full=await measure();
  await press(get(".send"));
  await press(get(".burst"));
  await until("the two views receive tracers",()=>count(".airborne")===2);
  const normal=await measure();
  check(panel().innerText.includes("Inspect")&&links()===2,"the release interrupted transfer");
  await press(get(".swap"));
  await press(get(".send"));
  app.release(180,true);
  const busy=await measure();
  check(get(".legend span").innerText==="Grains","the next burst retained the first composition");
  await until("return journey",()=>panel().innerText.includes("Send")&&!links());
  const previous=strip();
  await press(get(".replay"));
  await until("replay from rest",()=>!previous.isConnected&&count(".airborne")===2);
  check(fan.valueAsNumber===96&&get(".side").getAttribute("aria-pressed")==="true","replay lost a fan setting");
  width.valueAsNumber=61;
  width.dispatchEvent(new Event("input",{bubbles:true}));
  await until("wind plot follows flex reflow",()=>area()!==full.panelPixels);
  const resized=await measure();
  await press(get(".fin button:nth-of-type(2)"));
  await press(get(".send"));
  await until("live actions under wind",()=>panel().innerText.includes("Inspect")&&links()===2);
  await press(get(".fin button:last-child"));
  await until("withdrawing the vane ends its load",()=>count(".bypass")===2 && !count(".wind"));
  await press(get(".cut"));
  await press(get("button.side"));
  thrust(0);
  await finish("air and transfer settle",settled);
  costs.clear();
  await nextFrame();
  await nextFrame();
  check(!costs.size,"air kept a display loop alive");
  root.unmount();
  return {...reading,air:{full,resized},tracers:{normal,busy}};
}

// [LAW:behavior-not-structure] The offset mounts have to reach their
// supports first. Repeat from physical rest after a different human delay.
async function replay(make:(root:HTMLElement)=>LayoutHost,delay:number) {
  const root=document.body.appendChild(document.createElement("div"));
  root.style.cssText="width:720px;height:248px;font:14px/30px monospace";
  const display=handClock(0), app=createStation();
  app.setFan(96);
  const prior=app.open({...make(root),clock:display.clock});
  await until("fan is active",()=>prior.status.get().state==="current");
  for(let t=0;t<delay;t+=50)display.turn(50);
  prior.dispose();
  app.setStop("free");
  const view=app.open({...make(root),clock:display.clock},app.replay(false));
  await until("fitted station",()=>view.status.get().state==="current");
  for(let i=0;i<180 && view.frame.get().awake;i++)display.turn(1000/60);
  check(!view.frame.get().awake&&display.pending()===1,"release did not start at rest");
  const stop=view.frame.get().pose(app.stop)!;
  check(Math.abs(stop.center.x-stop.support.x-app.position.get()/1000)<.001,"replay skipped pinning");
  display.turn(100);
  const fields=view.frame.get().air(app.air)!;
  check(Math.abs(fields.input.y+.0096)<1e-8,"fan and burst did not share their start");
  const points:number[]=[];
  fields.particles.visit((x,y)=>points.push(x,y));
  check(fields.particles.launched.count===72 && points.length>72,"lost or replayed the initial burst");
  view.dispose();
  check(!display.pending(),"live population kept a disposed view awake");
  root.remove();
  return points;
}

// [LAW:behavior-not-structure] Real trusted presses straddle refits.
// Freeze display time only, so we can release on the exact retiring image.
async function gestures(make:(root:HTMLElement,output?:Output)=>LayoutHost,output?:Output){
  const root=document.body.appendChild(document.createElement("div"));
  root.style.cssText="width:420px;height:140px;font:16px/30px monospace;position:fixed;top:0;left:0;background:black";
  const display=handClock();
  let oldCalls=0,newCalls=0,fail=false;
  const send=action(()=>{oldCalls++;}),inspect=action(()=>{newCalls++;});
  const reading=value({label:"A17 · 42%",action:send});
  const c=control(reading), order=value([c]);
  const adapter=make(root,output);
  const view=mount({
    clock:display.clock,
    connect(input){
      const host=adapter.connect(input);
      return {...host,present(picture){
        if(fail) throw Error("Output unavailable");
        host.present(picture);
      }};
    }
  },order);
  view.attach(follow(c));
  view.attach(draggable(c));
  view.attach(liquid(c,{fill:.7}));
  await until("action is visible",()=>view.status.get().state==="current");
  const button=()=>root.querySelector<HTMLButtonElement>("button")!;
  const point=()=>aimAt(button().querySelector("span")!);
  let at=point();
  await down(at);
  reading.set({label:"A17 · 62%",action:send});
  await up(at);
  check(oldCalls===1,"a fill-only change lost or duplicated the press");
  await down(at);
  reading.set({label:"A17 · 62%",action:inspect});
  reading.set({label:"A17 · 62%",action:send});
  await up(at);
  check(oldCalls===1 && newCalls===0,"a revoked action resumed on return");

  at=point();
  await down(at);
  fail=true;
  reading.set({label:"A17 · 62%",action:inspect});
  check(view.status.get().state==="stale","failure was hidden");
  await up(at);
  button().focus();
  await key("Enter");
  check(oldCalls===1 && newCalls===0,"stale output acted");
  fail=false;
  display.turn(17);
  await click(point());
  check(newCalls===1 && oldCalls===1,"recovery failed to deliver the current action exactly once");

  at=point();
  await down(at);
  order.set([]);
  display.turn(25);
  await up(at);
  await click(at);
  check(newCalls===1 && button().disabled,"exit was still interactive");
  order.set([c]);
  await click(point());
  check(newCalls===2,"a fresh membership could not act");

  if(make===richStrip){
    reading.set({label:"A\nLonger second line",action:inspect});
    const spans=button().querySelectorAll("span");
    check(spans.length===2,"lost a fitted span");
    await press(spans[1]!);
    const top=spans[0]!.getBoundingClientRect();
    const bottom=spans[1]!.getBoundingClientRect();
    const gap={x:bottom.left+5,y:top.top+10};
    if(output){
      const target=root.querySelector<HTMLCanvasElement>("[data-motion-scene]")!;
      const bounds=target.getBoundingClientRect();
      const pixel=target.getContext("2d")!.getImageData(gap.x-bounds.x,gap.y-bounds.y,1,1);
      check(!pixel.data[3],"light or liquid bridged disjoint spans");
    }
    await click(gap);
    check(newCalls===3,"gap or second span went to the wrong action");
    root.style.height="auto";
    root.style.minHeight="30px";
    reading.set({label:"One\nTwo\nThree",action:inspect});
    reading.set({label:"A17",action:inspect});
    const center=view.frame.get().pose(c)!.support.y*480;
    check(Math.abs(center-15)<.01,"the previous drawing changed the new support");
  }
  root.style.width="0";
  await until("clipped placement",()=>!root.querySelector("button"));
  check(view.frame.get().pose(c)?.presence==="hidden","clip retired an existing body");
  root.style.width="420px";
  await until("restored placement",()=>!!root.querySelector("button"));
  view.dispose();
  check(display.pending()===0 && !root.childElementCount,"disposal leaked a frame or controls");
  root.remove();
  await nextFrame();
}

// [LAW:verifiable-goals] Keep layout, input dates and the local point
// gripped fixed while only the ancestor's display scale changes.
async function scaled(make:(root:HTMLElement)=>LayoutHost,zoom:number){
  const root=document.body.appendChild(document.createElement("div"));
  root.style.cssText="position:fixed;top:0;left:0;transform-origin:0 0;width:400.5px;height:160.25px;font:16px/32px monospace;transform:scale("+zoom+")";
  const display=handClock(0),c=control({label:"Blade",action:action(()=>{})});
  const view=mount({...make(root),clock:display.clock},[c]),air=medium();
  const support=view.attach(pin(c));
  view.attach(flow(air,{x:.4,y:.24},{force:{x:.025,y:-.08}}));
  view.attach(airDrag(c,air));
  view.attach(draggable(c));
  await until("scaled sample",()=>view.status.get().state==="current");
  display.turn(75);
  const initial=view.frame.get(), load=initial.pose(c)!.airLoad!.force;
  const probe=initial.air(air)!.at({x:.42,y:.16})!.velocity;
  // [LAW:behavior-not-structure] Removing the entire layout box while
  // blowing is a pause. Cropping the view to zero is exercised separately.
  root.style.display="none";
  await until("layout suspended",()=>view.status.get().state==="suspended");
  check(display.pending()===0,"a collapsed layout still requests frames");
  display.turn(500);
  root.style.display="";
  await until("reopened layout",()=>view.status.get().state==="current");
  const restored=view.frame.get(), field=restored.air(air)!;
  const after=field.at({x:.42,y:.16})!.velocity;
  check(after.x===probe.x && after.y===probe.y && field.exportedMass===initial.air(air)!.exportedMass,
    "collapsing an ancestor cropped the live wake");
  check(restored.seconds===initial.seconds && restored.suspendedSeconds===.5 && display.pending()===1,
    "reopening lost the wake or caught up hidden time");
  // A second load displaces the same gripped site on a free body.
  support.detach();
  const node=root.querySelector("button span")!;
  const center=aimAt(node);
  const at={x:center.x+12*zoom,y:center.y};
  await down(at);
  await move({x:at.x,y:at.y-5*zoom});
  display.turn(12.5);
  const target={x:at.x+6*zoom,y:at.y-18*zoom};
  await move(target);
  display.turn(25);
  await up(target);
  const final=view.frame.get().pose(c)!;
  view.dispose();
  root.remove();
  return [initial.pose(c)!.support.x,initial.pose(c)!.inertia,load.x,load.y,probe.x,probe.y,final.spin,final.velocity.y];
}

// [LAW:verifiable-goals] Geometry and the stationary pointer agree
// while the nearer control changes, independent of keyboard order.
async function overlap(){
  const root=document.body.appendChild(document.createElement("div"));
  root.style.cssText="width:420px;height:128px;font:16px monospace;position:fixed;inset:0";
  let last="";
  const track=(label:string)=>control({label,action:action(()=>{last=label})});
  const a=track("near"),b=track("back");
  const device=threeDevice(),display=handClock();
  const v=mount({...flexSlots(root,device),clock:display.clock},[a,b]);
  const height=value({depth:.05,albedo:0xe04627});
  v.attach(surface(a,height));
  v.attach(surface(b,{depth:.02,albedo:0x317ace}));
  await until("surfaces are attached",()=>v.status.get().state==="current");
  const x=(c:typeof a)=>v.frame.get().pose(c)!.center.x;
  v.attach(pin(a,{offset:{x:x(b)-x(a),y:0}}));
  v.attach(pin(b));
  for(let i=0;i<8&&display.pending();i++)display.turn(90);
  const [first,second]=root.querySelectorAll("button");
  const point=aimAt(first!.querySelector("span")!);
  await click(point);
  const target=root.querySelector<HTMLCanvasElement>("[data-motion-scene]")!;
  const pixel=()=>target.getContext("2d")!.getImageData(point.x-16,point.y-10,1,1).data;
  check(last==="near"&&pixel()[0]!>pixel()[2]!,"depth did not select the visible face");
  height.set({depth:0,albedo:0xe04627});
  display.turn(17);
  check(second!.hasAttribute("data-hover")&&pixel()[0]!<pixel()[2]!,"hover stayed on a covered face");
  await click(point);
  check(last==="back","press missed the new face");
  check(root.querySelector("button")===first,"depth changed tab order");
  v.dispose();root.remove();
}

// [LAW:verifiable-goals] Sample both real outputs at the same simulation
// times. CPU-only drivers need only draw the frames we inspect. The full
// interaction run above checks every settling turn on the plain DOM output.
async function litStation(){
  const app=createStation(),display=handClock(0);
  app.setVane("held");
  const root=createRoot(document.getElementById("app")!);
  const open:typeof app.open=(host,replay)=>app.open({...host,clock:display.clock},replay);
  root.render(createElement(StationPanel,{app:{...app,open},output:threeDevice()}));
  const get=(selector:string)=>document.querySelector<HTMLElement>(selector)!;
  await until("both illuminated layouts",()=>{
    const failure=document.querySelector('[role="alert"]');
    if(failure)throw Error(failure.textContent??"Station display unavailable");
    return document.querySelectorAll(".sample span").length===2;
  });
  display.turn(90);
  display.turn(90);
  const strip=()=>get("#strip .sample span");
  const panel=()=>get("#panel .sample span");
  // [LAW:behavior-not-structure] Read the composited cyan and gold
  // faces. A difference cancels the projection of the upper rim.
  function profile(sample:HTMLElement){
    const scene=sample.closest(".mount")!.querySelector<HTMLCanvasElement>("[data-motion-scene]")!;
    const rect=sample.getBoundingClientRect(),stage=scene.getBoundingClientRect();
    const scale=scene.width/stage.width;
    const height=Math.round(rect.height*scale),w=Math.round(rect.width*scale);
    const rows=scene.getContext("2d")!.getImageData(Math.round((rect.x-stage.x)*scale),Math.round((rect.y-stage.y)*scale),w,height);
    const depths:number[]=[];
    for(let x=3;x<w-3;x+=2){
      let surface=height;
      for(let i=0;i<height;i++){
        const offset=4*(i*w+x);
        if(rows.data[offset+2]!-rows.data[offset]!>32){surface=i;break;}
      }
      depths.push(height-surface);
    }
    depths.sort((a,b)=>a-b);
    return {height,depth:depths[Math.floor(depths.length/2)]!,
      spread:depths[Math.floor(depths.length*.9)]!-depths[Math.floor(depths.length*.1)]!};
  }
  const initial=[strip(),panel()].map(profile);
  app.fill(64);
  display.turn(17);
  check([strip(),panel()].every((s,i)=>Math.abs(profile(s).depth-initial[i]!.depth-.22*initial[i]!.height)<=1),
    "illuminated gauge rose by the wrong number of pixels");
  app.fill(42);
  display.turn(17);
  const baseline=strip().getBoundingClientRect();
  const first=()=>{const canvas=get("#strip canvas[data-motion-scene]") as HTMLCanvasElement;
    const b=canvas.getBoundingClientRect();
    return canvas.getContext("2d")!.getImageData(baseline.x-b.x+8,baseline.y-b.y+4,1,1).data[0]!;
  };
  const beforeLamp=first();
  app.moveLamp(540);
  display.turn(17);
  check(first()>beforeLamp+15 && baseline.x===strip().getBoundingClientRect().x,"lamp did not relight the stationary vessel");
  app.moveLamp(960);
  await press(strip());
  // Each layout has a different stroke. Observe the first 200 ms of
  // the pull so the surfaces needn't crest on the same simulation step.
  const excursion=[0,0];
  for(let step=0;step<4;step++){
    display.turn(50);
    [strip(),panel()].forEach((s,i)=>{excursion[i]=Math.max(excursion[i]!,profile(s).spread);});
  }
  check(excursion.every(px=>px>2),"the illuminated liquid did not respond to transfer "+excursion);
  app.fill(64);
  app.cut();
  display.turn(42);
  check([strip(),panel()].every((s,i)=>s.innerText.includes("64%") && profile(s).depth>initial[i]!.depth),
    "the lit faces lost their reading or liquid during release");
  const beforeRefit=strip().getBoundingClientRect();
  const panelFace=()=>get("#panel [data-motion-scene]") as HTMLCanvasElement;
  const beforeWidth=panelFace().width;
  get(".panel-size").style.width="61%";
  await until("only the lit panel refits",()=>panelFace().width<beforeWidth);
  check(strip().getBoundingClientRect().x===beforeRefit.x,"refitting one lit view displaced the other");
  get("#panel .sample").focus();
  await key("Enter");
  check(app.last.get().includes("A17 reading · 64%"),"illuminated surface lost the current action");
  root.unmount();
  check(!display.pending(),"unmounted scenes kept a display callback");
}

async function brakeResponse(engage:(app:ReturnType<typeof createStation>)=>void){
  const app=createStation(),display=handClock(0);
  const host=document.body.appendChild(document.createElement("div"));
  host.style.cssText="width:720px;height:248px;font:14px/30px monospace";
  const view=app.open({...flexSlots(host),clock:display.clock});
  await until("station ready to damp",()=>view.status.get().state==="current");
  for(let i=0;i<60&&display.pending();i++)display.turn(80);
  check(!display.pending(),"unsettled damping trial");
  app.setStop("removed");
  engage(app);
  app.transfer();
  display.turn(100);
  app.cut();
  display.turn(100);
  const result=view.frame.get().pose(app.vane)!.spin;
  view.dispose();
  host.remove();
  return result;
}

// [LAW:verifiable-goals] Keep the layout, release and launch fixed.
// Measure contact and the wake before making any other intervention.
async function carriage(make:typeof flexSlots,free:boolean){
  const app=createStation(),display=handClock(0),output=threeDevice();
  const host=document.body.appendChild(document.createElement("div"));
  host.id=make===flexSlots?"panel":"strip";
  const root=host.appendChild(document.createElement("div"));
  root.className="mount";
  root.style.width="704px";
  let beam:number|undefined;
  const layout=make(root,{
    connect(stage,invalidate){
      const screen=output.connect(stage,invalidate);
      return {...screen,present(picture){
        beam=picture.lights[0]?.at.x;
        screen.present(picture);
      }};
    }
  });
  app.mountLamp(true);
  const view=app.open({...layout,clock:display.clock});
  const read=()=>view.frame.get();
  const stop=()=>read().pose(app.stop)!;
  const sample=()=>read().pose(app.shuttle)!;
  const seed=events<readonly Launch[]>();
  view.attach(particles({x:0,y:0},{air:app.air,bursts:seed}));
  await until("fitted carrier",()=>view.status.get().state==="current");
  const settle=()=>{
    for(let t=0;t<110&&display.pending();t++)display.turn(80);
    check(!display.pending()&&!read().awake,"carrier did not settle");
  };
  settle();
  app.transfer();
  // In the proportional layout "Inspect" moves the pin a few pixels.
  // Release after that refit, while both faces are still clear.
  display.turn(100);
  const start=stop(),lamp=beam!;
  check(start.normalTotal===0&&Math.abs(start.center.x-start.support.x-app.position.get()/1000)<.001,"incorrect carriage placement");
  if(free)app.setStop("free");
  let drift=0;
  for(let i=0;i<40&&stop().normalTotal===start.normalTotal;i++){
    drift=Math.max(drift,Math.abs(stop().center.x-start.center.x));
    display.turn(25);
  }
  // A pinned face may keep receiving impulses for the rest of this paint.
  // Compare the first sampled interval with contact in each trial.
  const impact=stop(),hit=read().seconds-view.baseline.get();
  check(impact.lastContact!==undefined&&impact.lastContact>view.baseline.get()
    &&impact.normalImpulse.x>0&&Math.abs(impact.normalImpulse.x+sample().normalImpulse.x)<1e-5,
    "missing paired contact");
  // Same unsupported fiber above the contact patch. A moving nozzle
  // would also change the launch velocity, obscuring the air response.
  const at={x:start.center.x-.055,y:start.center.y-.086};
  const {material,ink}=mixture(false)[0]!;
  seed.emit([{material,ink,offset:at,velocity:{x:.12,y:-.13}}]);
  display.turn(75);
  const air=read().air(app.air)!;
  check(air.particles.count===1&&air.particles.collected===0,"lost wake tracer");
  const wind=air.at(at)!.velocity;
  let tracer=0;
  air.particles.visit(x=>{tracer=x;});
  display.turn(100);
  const travel=stop().center.x-start.center.x;
  const depths=sample().liquid!.depths;
  check(Math.abs(beam!-lamp-travel)<.0001,"lamp slipped on its mount");
  if(free){
    // Move only the bulb back to its starting x. Hold the water and
    // every surface at the current simulation instant for both pictures.
    const pixels=()=>{
      const canvas=root.querySelector<HTMLCanvasElement>("[data-motion-scene]")!;
      const box=root.querySelector(".sample span")!.getBoundingClientRect(),rect=canvas.getBoundingClientRect();
      const scale=canvas.width/rect.width;
      return canvas.getContext("2d")!.getImageData((box.x-rect.x)*scale,(box.y-rect.y)*scale,
        box.width*scale,box.height*scale).data;
    };
    const before=pixels(),time=read().seconds;
    app.moveLamp(app.lamp.get()-travel*1000);
    display.turn(0);
    const after=pixels();
    let changed=0;
    for(let i=0;i<after.length;i+=4){
      const delta=Math.max(...[0,1,2].map(k=>Math.abs(before[i+k]!-after[i+k]!)));
      if(delta>6)changed++;
    }
    check(read().seconds===time&&changed>before.length/80,"carried lamp missed the neighboring sample "+changed);
    app.setStop("pinned");
    settle();
    check(Math.abs(stop().center.x-stop().support.x-app.position.get()/1000)<.002,"pin missed its offset");
    app.setStop("removed");
    display.turn(17);
    check(beam===undefined&&stop().presence==="exiting","retiring carrier kept its light");
    settle();
    check(!stop(),"carrier remained in the row");
    app.setStop("pinned");
    settle();
    check(beam!==undefined&&stop().presence==="visible","carrier did not recover");
  }
  view.dispose();
  host.remove();
  check(!display.pending(),"retained carriage callback");
  return {travel,drift,depths,wind,tracer,hit};
}

async function compareCarriage(make:typeof flexSlots){
  const fixed=await carriage(make,false),free=await carriage(make,true);
  const wave=Math.max(...free.depths.map((depth,i)=>Math.abs(depth-fixed.depths[i]!)));
  const wake=Math.hypot(free.wind.x-fixed.wind.x,free.wind.y-fixed.wind.y);
  const path=Math.abs(free.tracer-fixed.tracer);
  const result={hit:[fixed.hit,free.hit],drift:free.drift,fixed:fixed.travel,free:free.travel,wave,wake,path};
  check(Math.abs(free.hit-fixed.hit)<1e-5&&free.drift<.002&&free.travel>.01&&Math.abs(fixed.travel)<.002,
    "the collision did not distinguish the two supports "+JSON.stringify(result));
  check(wave>.00001&&wake>1e-6&&path>1e-8,"missing liquid or air interaction "+JSON.stringify(result));
  return result;
}

async function visit(){
  if(location.search==="?light"){
    await litStation();
    const receivers=[await compareCarriage(richStrip),await compareCarriage(flexSlots)];
    await gestures(richStrip,threeDevice());
    await gestures(flexSlots,threeDevice());
    await overlap();
    return JSON.stringify({...inspect(document),receivers,usage:await measureDevice()});
  }
  hiddenHold();
  const measurement=await station();
  const bare=await brakeResponse(()=>{});
  const drive=await brakeResponse(app=>app.dampers[0].toggle());
  const wet=await brakeResponse(app=>app.dampers[1].toggle());
  check(Math.abs(bare-drive)>.01&&Math.abs(bare-wet)>.01&&Math.abs(drive-wet)>.01,
    "the two brakes did not change the turn independently "+[bare,drive,wet]);
  for(const make of [richStrip,flexSlots]){
    await gestures(make);
    const early=await replay(make,0),late=await replay(make,2700);
    check(early.length===late.length && early.every((v,i)=>Math.abs(v-late[i]!)<1e-8),"operator delay changed the launch");
    const normal=await scaled(make,1),half=await scaled(make,.5);
    check(Math.abs(normal[3]!)>.0001 && Math.abs(normal[6]!)>.01,"missing air load or off-axis grip");
    check(normal.every((n,i)=>Math.abs(n-half[i]!)<.0001),"display scale altered exchange or grip "+normal+" / "+half);
  }
  return JSON.stringify(measurement);
}

land(visit());
